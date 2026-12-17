/**
 * Fetching a skill from its `src`.
 *
 * Downloads and clones are run here with streamed output so the caller can draw
 * a live progress bar: http(s) bodies are read with `fetch` and a
 * Content-Length, git is spawned with `--progress` and its stderr is parsed,
 * and archives are extracted with tar/unzip. Every failure returns a reason
 * instead of throwing.
 *
 * `pi.exec` is not used because it buffers output until the command exits,
 * which is exactly the information a progress bar needs before the wait ends.
 */

import { spawn } from "node:child_process";
import { constants as osConstants } from "node:os";
import {
	cpSync,
	createWriteStream,
	existsSync,
	mkdirSync,
	readdirSync,
	rmSync,
	statSync,
} from "node:fs";
import { basename, extname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
	findAllSkills,
	findSkillRoot,
	fileDigest,
	formatBytes,
	readSkillFront,
	resolveSource,
	type ResolvedSource,
	type SkillVersion,
	type SourceKind,
} from "./lib.ts";

/** One progress tick. Everything is optional except the phase. */
export interface FetchProgress {
	/** Human phase, e.g. 克隆仓库 / 接收对象 / 下载 / 解压. */
	phase: string;
	/** 0..100 when the total size or object count is known. */
	percent?: number;
	/** Right-hand detail such as "6.4MB / 11.1MB" or "2.3 MiB/s". */
	detail?: string;
}

export type ProgressFn = (progress: FetchProgress) => void;

export interface ExecResult {
	stdout: string;
	stderr: string;
	code: number;
	killed: boolean;
}

export interface FetchOutcome {
	ok: boolean;
	/**
	 * Every skill the src provides, each a directory containing SKILL.md.
	 *
	 * A src can be a bundle: one repository with several skill directories side
	 * by side. Installed skills are derived from this list, so a bundle installs
	 * as a bundle instead of silently keeping only the first match.
	 */
	skills?: Array<{ dir: string; declaredName?: string; description?: string; version?: SkillVersion }>;
	kind?: SourceKind;
	/** Source revision when one identity covers the whole src (git, http). */
	version?: SkillVersion;
	reason?: string;
	/** Non-fatal notes for the caller to show. */
	warnings: string[];
}

const GIT_TIMEOUT_MS = 120_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
const EXTRACT_TIMEOUT_MS = 120_000;
const OUTPUT_LIMIT = 8 * 1024 * 1024;

function tail(text: string, limit = 400): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length <= limit ? flat : `…${flat.slice(-limit)}`;
}

/** Directory entries, so a git checkout can be cleaned before use. */
function entriesOf(dir: string): string[] {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}

// ---------------------------------------------------------------------------
// process + progress plumbing
// ---------------------------------------------------------------------------

interface RunOptions {
	timeoutMs: number;
	signal?: AbortSignal;
	onStderr?: (chunk: string) => void;
	env?: NodeJS.ProcessEnv;
	cwd?: string;
}

/**
 * Run a command and stream its stderr while it works.
 *
 * Deliberately not `pi.exec`: that waits for exit and returns buffered output,
 * so a progress bar could only be drawn after the download was already over.
 * Timeout and abort are handled here instead, with the same kill behaviour.
 */
function runStream(command: string, args: string[], options: RunOptions): Promise<ExecResult> {
	return new Promise((resolve) => {
		let child: ReturnType<typeof spawn>;
		let stdout = "";
		let stderr = "";
		let killed = false;
		let settled = false;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let hardTimer: ReturnType<typeof setTimeout> | undefined;

		const finish = (code: number) => {
			if (settled) return;
			settled = true;
			if (timer) clearTimeout(timer);
			if (hardTimer) clearTimeout(hardTimer);
			options.signal?.removeEventListener("abort", onAbort);
			resolve({ stdout, stderr, code, killed });
		};

		const terminate = () => {
			killed = true;
			try {
				child.kill("SIGTERM");
			} catch {
				/* already gone */
			}
			// A command that ignores SIGTERM gives way after five seconds.
			hardTimer = setTimeout(() => {
				try {
					child.kill("SIGKILL");
				} catch {
					/* already gone */
				}
			}, 5000);
		};

		const onAbort = () => terminate();

		try {
			child = spawn(command, args, {
				cwd: options.cwd,
				stdio: ["ignore", "pipe", "pipe"],
				env: options.env ?? process.env,
			});
		} catch (error) {
			stderr = String(error);
			finish(127);
			return;
		}

		timer = setTimeout(terminate, options.timeoutMs);
		if (options.signal) {
			if (options.signal.aborted) terminate();
			else options.signal.addEventListener("abort", onAbort, { once: true });
		}

		child.stdout?.on("data", (chunk: Buffer) => {
			if (stdout.length + chunk.length > OUTPUT_LIMIT) {
				terminate();
				return;
			}
			stdout += chunk.toString();
		});
		child.stderr?.on("data", (chunk: Buffer) => {
			const text = chunk.toString();
			if (stderr.length + text.length > OUTPUT_LIMIT) {
				terminate();
				return;
			}
			stderr += text;
			options.onStderr?.(text);
		});
		child.on("error", (error) => {
			stderr += `\n${error.message}`;
			finish(127);
		});
		child.on("close", (code, signal) => {
			if (code !== null) return finish(code);
			// Report a signal the way a shell would: 128 + the signal number.
			const signo = signal ? (osConstants.signals as Record<string, number | undefined>)[signal] : undefined;
			finish(signo ? 128 + signo : 1);
		});
	});
}

/** The git progress phase that a stderr line belongs to. */
function gitPhase(line: string): string | undefined {
	if (/Enumerating objects/i.test(line)) return "枚举对象";
	if (/Counting objects/i.test(line)) return "统计对象";
	if (/Compressing objects/i.test(line)) return "压缩对象";
	if (/Receiving objects/i.test(line)) return "接收对象";
	if (/Resolving deltas/i.test(line)) return "解析增量";
	if (/Updating files/i.test(line)) return "检出文件";
	if (/Cloning into/i.test(line)) return "克隆仓库";
	if (/remote: Total/i.test(line)) return "接收对象";
	return undefined;
}

/**
 * Parse `git clone --progress` output.
 *
 * Git repaints a single line with `\r`, so chunks are split on both `\r` and
 * `\n`; the tail is kept because a chunk can end mid-line.
 */
function gitProgressParser(onProgress?: ProgressFn): (chunk: string) => void {
	let pending = "";
	return (chunk) => {
		pending += chunk;
		const parts = pending.split(/[\r\n]/);
		pending = parts.pop() ?? "";
		for (const raw of parts) {
			const line = raw.trim();
			if (!line) continue;
			const phase = gitPhase(line);
			const percent = /(\d+)%/.exec(line);
			if (!phase && !percent) continue;
			const detail = /([0-9.]+ [KMGTP]?i?B(?:\s*\|\s*[0-9.]+ [KMGTP]?i?B\/s)?)/.exec(line)?.[1];
			onProgress?.({
				phase: phase ?? "克隆仓库",
				percent: percent ? Number(percent[1]) : undefined,
				detail: detail,
			});
		}
	};
}

// ---------------------------------------------------------------------------
// source handling
// ---------------------------------------------------------------------------

/**
 * A downloaded git repo may have its skill at the root or under any one of
 * several candidate directories. This picks the skill and reports extras.
 */
/**
 * Collect every skill under a fetched root. Order prefers a directory whose name
 * matches the catalog entry, so a bundle named after one of its members still
 * leads with that member.
 */
function collectSkills(
	root: string,
	name: string,
	warnings: string[],
): Array<{ dir: string; declaredName?: string; description?: string }> {
	const dirs = findAllSkills(root);
	if (dirs.length === 0) return [];
	const frontOf = (dir: string) => readSkillFront(dir);
	const described = dirs.map((dir) => {
		const front = frontOf(dir);
		return { dir, declaredName: front?.name, description: front?.description };
	});
	const exact = described.filter((s) => basename(s.dir) === name);
	if (exact.length === 1) {
		return [...exact, ...described.filter((s) => s !== exact[0])];
	}
	if (described.length > 1) {
		warnings.push(
			`src provides ${described.length} skills: ${described.map((s) => basename(s.dir)).join(", ")}`,
		);
	}
	return described;
}

/**
 * Stream an http(s) URL to a file, reporting bytes against Content-Length.
 * Returns a reason instead of throwing so the caller can keep one error shape.
 */
async function downloadUrl(
	url: string,
	target: string,
	signal: AbortSignal | undefined,
	onProgress: ProgressFn | undefined,
): Promise<{ ok: boolean; reason?: string; etag?: string; lastModified?: string }> {
	const controller = new AbortController();
	let timedOut = false;
	let lastEmit = 0;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, DOWNLOAD_TIMEOUT_MS);
	const onAbort = () => controller.abort();
	signal?.addEventListener("abort", onAbort, { once: true });

	try {
		const response = await fetch(url, { signal: controller.signal, redirect: "follow" });
		if (!response.ok || !response.body) {
			return { ok: false, reason: `HTTP ${response.status} ${response.statusText}` };
		}
		const total = Number(response.headers.get("content-length")) || 0;
		let received = 0;
		const meter = new Transform({
			transform(chunk: Buffer, _encoding, callback) {
				received += chunk.length;
				const now = Date.now();
				if (now - lastEmit >= 100) {
					lastEmit = now;
					onProgress?.({
						phase: "下载",
						percent: total > 0 ? Math.min(99.9, (received / total) * 100) : undefined,
						detail: `${formatBytes(received)}${total > 0 ? ` / ${formatBytes(total)}` : ""}`,
					});
				}
				callback(null, chunk);
			},
		});
		await pipeline(Readable.fromWeb(response.body as never), meter, createWriteStream(target));
		onProgress?.({ phase: "下载", percent: 100, detail: formatBytes(received) });
		const etag = response.headers.get("etag") ?? undefined;
		const lastModified = response.headers.get("last-modified") ?? undefined;
		return { ok: true, etag, lastModified };
	} catch (error) {
		rmSync(target, { force: true });
		if (timedOut) return { ok: false, reason: `download timed out after ${DOWNLOAD_TIMEOUT_MS / 1000}s` };
		if (signal?.aborted) return { ok: false, reason: "download aborted" };
		return { ok: false, reason: `download failed: ${error instanceof Error ? error.message : String(error)}` };
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}

async function fetchGit(
	source: ResolvedSource,
	workDir: string,
	name: string,
	signal?: AbortSignal,
	onProgress?: ProgressFn,
): Promise<FetchOutcome> {
	const checkout = join(workDir, "checkout");
	mkdirSync(checkout, { recursive: true });

	onProgress?.({ phase: "克隆仓库" });
	const clone = await runStream("git", ["clone", "--depth", "1", "--progress", source.location, checkout], {
		timeoutMs: GIT_TIMEOUT_MS,
		signal,
		onStderr: gitProgressParser(onProgress),
		// A credential prompt would hang a background install with no tty.
		env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
	});
	if (clone.code !== 0 || (!existsSync(join(checkout, ".git")) && entriesOf(checkout).length === 0)) {
		return {
			ok: false,
			kind: "git",
			reason: `git clone failed (${clone.code}): ${tail(clone.stderr || clone.stdout)}`,
			warnings: [],
		};
	}

	// Record the exact commit while .git is still present; update --check
	// compares `git ls-remote HEAD` against it without downloading.
	const head = await runStream("git", ["rev-parse", "HEAD"], {
		cwd: checkout,
		timeoutMs: 10_000,
		signal,
	});
	const commit = head.code === 0 ? head.stdout.trim() : undefined;

	const warnings: string[] = [];
	const skills = collectSkills(checkout, name, warnings);
	if (skills.length === 0) {
		return {
			ok: false,
			skills: [],
			kind: "git",
			reason: `no SKILL.md found in ${source.location}`,
			warnings,
		};
	}

	// Ship the skills without git metadata so the installed trees stay clean.
	rmSync(join(checkout, ".git"), { recursive: true, force: true });
	for (const skill of skills) rmSync(join(skill.dir, ".git"), { recursive: true, force: true });
	return {
		ok: true,
		skills,
		kind: "git",
		version: commit ? { kind: "git", value: commit } : undefined,
		warnings,
	};
}

async function fetchArchive(
	source: ResolvedSource,
	workDir: string,
	name: string,
	signal?: AbortSignal,
	onProgress?: ProgressFn,
): Promise<FetchOutcome> {
	const fileName = basename(source.location.split("?")[0]) || "download";
	const archive = join(workDir, fileName);
	mkdirSync(workDir, { recursive: true });

	// A tarball on local disk is read in place; only a URL needs a download.
	const isRemote = /^(https?|ftp|ssh|git\+https?|git\+ssh):/.test(source.location);
	let validators: { etag?: string; lastModified?: string } = {};
	if (isRemote) {
		const isHttp = /^https?/.test(source.location);
		if (isHttp) {
			const download = await downloadUrl(source.location, archive, signal, onProgress);
			validators = { etag: download.etag, lastModified: download.lastModified };
			if (!download.ok) {
				return {
					ok: false,
					kind: "archive",
					reason: `download failed: ${download.reason ?? "unknown error"}`,
					warnings: [],
				};
			}
		} else {
			// ftp/ssh: curl handles the transport, but its bar is not machine
			// readable outside a tty, so this phase stays indeterminate.
			onProgress?.({ phase: "下载" });
			const curl = await runStream(
				"curl",
				["-fL", "--progress-bar", "--max-time", "160", "-o", archive, source.location],
				{ timeoutMs: DOWNLOAD_TIMEOUT_MS, signal },
			);
			if (curl.code !== 0 || !existsSync(archive)) {
				return {
					ok: false,
					kind: "archive",
					reason: `download failed (${curl.code}): ${tail(curl.stderr || curl.stdout)}`,
					warnings: [],
				};
			}
		}
	} else if (!existsSync(source.location)) {
		return {
			ok: false,
			kind: "archive",
			reason: `archive does not exist: ${source.location}`,
			warnings: [],
		};
	}

	const extractDir = join(workDir, "extract");
	mkdirSync(extractDir, { recursive: true });

	// For a local archive, read the original file rather than the (never-written)
	// work-dir copy.
	const archivePath = isRemote ? archive : source.location;

	onProgress?.({ phase: "解压" });
	const isZip = /\.zip$/i.test(fileName);
	const extract = isZip
		? await runStream("unzip", ["-q", archivePath, "-d", extractDir], {
				timeoutMs: EXTRACT_TIMEOUT_MS,
				signal,
			})
		: await runStream("tar", ["-xf", archivePath, "-C", extractDir], {
				timeoutMs: EXTRACT_TIMEOUT_MS,
				signal,
			});

	if (extract.code !== 0) {
		return {
			ok: false,
			kind: "archive",
			reason: `extract failed (${extract.code}): ${tail(extract.stderr || extract.stdout)}`,
			warnings: [],
		};
	}

	const warnings: string[] = [];
	const skills = collectSkills(extractDir, name, warnings);
	if (skills.length === 0) {
		return { ok: false, skills: [], kind: "archive", reason: `no SKILL.md found in ${fileName}`, warnings };
	}
	// A remote archive is identified by its validators; a local one by the
	// archive bytes themselves.
	const revision = validators.etag ?? validators.lastModified;
	const version: SkillVersion | undefined =
		isRemote && revision
			? { kind: "http", value: revision }
			: !isRemote
				? { kind: "local", value: fileDigest(archivePath) }
				: undefined;
	return { ok: true, skills, kind: "archive", version, warnings };
}

async function fetchFile(
	source: ResolvedSource,
	workDir: string,
	name: string,
	signal?: AbortSignal,
	onProgress?: ProgressFn,
): Promise<FetchOutcome> {
	const dir = join(workDir, "single");
	mkdirSync(dir, { recursive: true });
	const target = join(dir, "SKILL.md");

	let version: SkillVersion | undefined;
	if (source.location.startsWith("/") || source.location.startsWith(".")) {
		try {
			cpSync(source.location, target);
			version = { kind: "local", value: fileDigest(target) };
		} catch (error) {
			return { ok: false, kind: "file", reason: `copy failed: ${String(error)}`, warnings: [] };
		}
	} else {
		const isHttp = /^https?/.test(source.location);
		if (isHttp) {
			const download = await downloadUrl(source.location, target, signal, onProgress);
			if (!download.ok) {
				return {
					ok: false,
					kind: "file",
					reason: `download failed: ${download.reason ?? "unknown error"}`,
					warnings: [],
				};
			}
			const revision = download.etag ?? download.lastModified;
			if (revision) version = { kind: "http", value: revision };
		} else {
			onProgress?.({ phase: "下载" });
			const curl = await runStream(
				"curl",
				["-fL", "--progress-bar", "--max-time", "160", "-o", target, source.location],
				{ timeoutMs: DOWNLOAD_TIMEOUT_MS, signal },
			);
			if (curl.code !== 0) {
				return {
					ok: false,
					kind: "file",
					reason: `download failed (${curl.code}): ${tail(curl.stderr || curl.stdout)}`,
					warnings: [],
				};
			}
		}
	}

	const front = readSkillFront(dir);
	return {
		ok: true,
		skills: [{ dir, declaredName: front?.name, description: front?.description, version }],
		kind: "file",
		warnings: front && !front.hasFrontmatter ? ["SKILL.md has no frontmatter"] : [],
		version,
	};
}

async function copyLocal(
	source: ResolvedSource,
	workDir: string,
	name: string,
	onProgress?: ProgressFn,
): Promise<FetchOutcome> {
	const path = source.location;
	if (!existsSync(path)) {
		return { ok: false, kind: "local", reason: `path does not exist: ${path}`, warnings: [] };
	}

	let stats;
	try {
		stats = statSync(path);
	} catch (error) {
		return { ok: false, kind: "local", reason: String(error), warnings: [] };
	}

	// A single SKILL.md path is a one-file skill.
	if (stats.isFile()) {
		const dir = join(workDir, "single");
		mkdirSync(dir, { recursive: true });
		try {
			cpSync(path, join(dir, "SKILL.md"));
		} catch (error) {
			return { ok: false, kind: "local", reason: String(error), warnings: [] };
		}
		const front = readSkillFront(dir);
		const version: SkillVersion = { kind: "local", value: fileDigest(join(dir, "SKILL.md")) };
		return {
			ok: true,
			skills: [{ dir, declaredName: front?.name, description: front?.description, version }],
			kind: "local",
			version,
			warnings: front && !front.hasFrontmatter ? ["SKILL.md has no frontmatter"] : [],
		};
	}

	onProgress?.({ phase: "复制本地技能" });
	const warnings: string[] = [];
	const found = collectSkills(path, name, warnings);
	if (found.length === 0) {
		return { ok: false, skills: [], kind: "local", reason: `no SKILL.md under ${path}`, warnings };
	}

	// Stage each skill under its own directory so the caller sees the same shape
	// for a local bundle as for a downloaded one.
	const skills: Array<{ dir: string; declaredName?: string; description?: string; version?: SkillVersion }> = [];
	for (const [index, skill] of found.entries()) {
		const staging = join(workDir, `local-copy-${index}`);
		try {
			cpSync(skill.dir, staging, { recursive: true, verbatimSymlinks: true });
		} catch (error) {
			return { ok: false, skills: [], kind: "local", reason: `copy failed: ${String(error)}`, warnings };
		}
		skills.push({
			dir: staging,
			declaredName: skill.declaredName,
			description: skill.description,
			version: { kind: "local", value: fileDigest(join(skill.dir, "SKILL.md")) },
		});
	}
	return { ok: true, skills, kind: "local", warnings };
}

/**
 * Fetch a skill's body into `workDir`. The returned `skillDir` lives inside
 * `workDir`, so the caller owns cleanup.
 */
export async function fetchSkill(
	src: string,
	name: string,
	workDir: string,
	signal?: AbortSignal,
	onProgress?: ProgressFn,
): Promise<FetchOutcome> {
	const source = resolveSource(src);
	mkdirSync(workDir, { recursive: true });

	try {
		switch (source.kind) {
			case "git":
				return await fetchGit(source, workDir, name, signal, onProgress);
			case "archive":
				return await fetchArchive(source, workDir, name, signal, onProgress);
			case "file":
				return await fetchFile(source, workDir, name, signal, onProgress);
			case "local":
				return await copyLocal(source, workDir, name, onProgress);
		}
	} catch (error) {
		return {
			ok: false,
			reason: `unexpected failure: ${error instanceof Error ? error.message : String(error)}`,
			warnings: [],
		};
	}
}

/** Best-effort cleanup; a failed temp removal must not fail the install. */
export function disposeWorkDir(dir: string): void {
	try {
		rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
	} catch {
		/* ignore */
	}
}

export interface VersionProbe {
	ok: boolean;
	kind?: SkillVersion["kind"];
	/** Remote revision, or a digest for local sources. Absent when unknowable. */
	value?: string;
	reason?: string;
}

/** HEAD a URL and return the strongest cache validator it offers. */
async function probeHttp(url: string, signal?: AbortSignal): Promise<VersionProbe> {
	const controller = new AbortController();
	let timedOut = false;
	const timer = setTimeout(() => {
		timedOut = true;
		controller.abort();
	}, 20_000);
	const onAbort = () => controller.abort();
	signal?.addEventListener("abort", onAbort, { once: true });
	try {
		const response = await fetch(url, { method: "HEAD", redirect: "follow", signal: controller.signal });
		if (!response.ok) return { ok: false, reason: `HTTP ${response.status}` };
		const etag = response.headers.get("etag");
		const lastModified = response.headers.get("last-modified");
		const value = etag ?? lastModified ?? undefined;
		if (!value) {
			return { ok: true, kind: "http", reason: "服务器未提供 ETag/Last-Modified" };
		}
		return { ok: true, kind: "http", value };
	} catch (error) {
		if (timedOut) return { ok: false, reason: "检查超时" };
		if (signal?.aborted) return { ok: false, reason: "检查已取消" };
		return { ok: false, reason: error instanceof Error ? error.message : String(error) };
	} finally {
		clearTimeout(timer);
		signal?.removeEventListener("abort", onAbort);
	}
}

/**
 * Cheaply identify the current version of a src, without downloading a skill.
 *
 * git uses `ls-remote HEAD`, http uses a HEAD request's ETag/Last-Modified, and
 * a local src hashes the file or the skill's SKILL.md. A value can still be
 * absent when the transport offers no identity; that is reported, not guessed.
 */
export async function probeVersion(
	src: string,
	name: string,
	signal?: AbortSignal,
): Promise<VersionProbe> {
	const source = resolveSource(src);
	try {
		switch (source.kind) {
			case "git": {
				const remote = await runStream("git", ["ls-remote", source.location, "HEAD"], {
					timeoutMs: 30_000,
					signal,
					env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
				});
				if (remote.code !== 0) {
					return { ok: false, reason: `git ls-remote failed (${remote.code}): ${tail(remote.stderr)}` };
				}
				const commit = /^([0-9a-f]{40})\s+HEAD$/m.exec(remote.stdout)?.[1];
				if (!commit) return { ok: false, reason: "git ls-remote returned no HEAD" };
				return { ok: true, kind: "git", value: commit };
			}
			case "archive": {
				if (/^(https?)/.test(source.location)) return await probeHttp(source.location, signal);
				if (!existsSync(source.location)) return { ok: false, reason: "源文件不存在" };
				return { ok: true, kind: "local", value: fileDigest(source.location) };
			}
			case "file": {
				if (/^(https?)/.test(source.location)) return await probeHttp(source.location, signal);
				if (!existsSync(source.location)) return { ok: false, reason: "源文件不存在" };
				return { ok: true, kind: "local", value: fileDigest(source.location) };
			}
			case "local": {
				const found = findSkillRoot(source.location, name);
				if (!found) return { ok: false, reason: `源目录中没有 SKILL.md: ${source.location}` };
				return { ok: true, kind: "local", value: fileDigest(join(found.dir, "SKILL.md")) };
			}
		}
	} catch (error) {
		return { ok: false, reason: error instanceof Error ? error.message : String(error) };
	}
}

/** Human label for where a skill came from. */
export function sourceLabel(src: string): string {
	const source = resolveSource(src);
	const ext = extname(source.location);
	if (source.kind === "git") return "git";
	if (source.kind === "archive") return ext.replace(/^\./, "") || "archive";
	if (source.kind === "file") return "file";
	return "local";
}
