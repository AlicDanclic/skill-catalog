/**
 * skill-catalog core: a registry of downloadable skills.
 *
 * The catalog is a plain index. Each entry says where a skill comes from and
 * what it does; nothing else. No scope, no size, no statistics.
 *
 *   {
 *     "ppt-master": {
 *       "src": "https://example.com/skills/ppt-master",
 *       "description": "PPT 生成与模板填充。"
 *     }
 *   }
 *
 * Installing means fetching that skill and placing it where Pi will find it:
 * the current project's .pi/skills/ by default, or the global skills dir when
 * asked. The catalog itself is never read by Pi, so it costs no tokens.
 */

import {
	cpSync,
	existsSync,
	lstatSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	realpathSync,
	readlinkSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";

export const SKILL_FILE = "SKILL.md";
export const PROJECT_SKILLS_DIR = ".pi/skills";
/** Sibling of the skills dir: skills moved here stop loading but stay on disk. */
export const PROJECT_DISABLED_DIR = ".pi/skills-disabled";

// ---------------------------------------------------------------------------
// catalog shape
// ---------------------------------------------------------------------------

export interface CatalogEntry {
	/** Where to download this skill from. */
	src: string;
	/** One-line description shown in listings and search. */
	description: string;
	/**
	 * Other catalog names this skill expects to be installed, such as a
	 * Remotion template skill. Names only: dependencies are resolved against
	 * the same catalog.
	 */
	requires?: string[];
}

/** The catalog is exactly a name -> entry map. No wrapper object. */
export type Catalog = Record<string, CatalogEntry>;

export function agentDir(): string {
	const fromEnv = process.env.PI_CODING_AGENT_DIR;
	if (fromEnv) return resolve(fromEnv.replace(/^~/, homedir()));
	return join(homedir(), ".pi", "agent");
}

export function catalogPath(): string {
	return join(agentDir(), "skills.json");
}

export function globalSkillsDir(): string {
	return join(agentDir(), "skills");
}

export function projectSkillsDir(cwd: string): string {
	return join(resolve(cwd), PROJECT_SKILLS_DIR);
}

export function disabledSkillsDir(cwd: string, scope: InstallScope): string {
	return scope === "project"
		? join(resolve(cwd), PROJECT_DISABLED_DIR)
		: join(agentDir(), "skills-disabled");
}

// ---------------------------------------------------------------------------
// catalog io
// ---------------------------------------------------------------------------

/**
 * True when a src is a deliberate source rather than free text.
 *
 * Network addresses are what the catalog normally records. A manual import may
 * also record a local path, which is replayable only while that path exists.
 */
export function isCatalogSource(src: string): boolean {
	const trimmed = src.trim();
	if (isNetworkSource(trimmed)) return true;
	return (
		trimmed.startsWith("/") ||
		trimmed.startsWith("./") ||
		trimmed.startsWith("../") ||
		trimmed.startsWith("~/") ||
		trimmed.startsWith("file:")
	);
}

/** True when src can be fetched over the network, i.e. is worth recording. */
export function isNetworkSource(src: string): boolean {
	const trimmed = src.trim();
	if (trimmed.startsWith("git:")) return /[a-zA-Z0-9]/.test(trimmed.slice(4));
	return /^(https?|ssh|ftp|git\+https?|git\+ssh):/i.test(trimmed);
}

export function readCatalog(): Catalog {
	const path = catalogPath();
	if (!existsSync(path)) return {};
	try {
		const raw = readFileSync(path, "utf-8");
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		const out: Catalog = {};
		for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
			if (!value || typeof value !== "object") continue;
			const entry = value as Partial<CatalogEntry>;
			if (typeof entry.src !== "string" || entry.src.trim() === "") continue;
			// Network sources, plus explicit local paths recorded by a manual
			// import. Bare names and other free text stay out: a catalog entry has
			// to name something that can be fetched again.
			if (!isCatalogSource(entry.src)) continue;
			const requires = Array.isArray((entry as { requires?: unknown }).requires)
				? ((entry as { requires: unknown[] }).requires
						.filter((dep): dep is string => typeof dep === "string" && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(dep))
						.filter((dep, index, list) => list.indexOf(dep) === index))
				: undefined;
			out[name] = {
				src: entry.src.trim(),
				description: typeof entry.description === "string" ? entry.description : "",
				...(requires && requires.length > 0 ? { requires } : {}),
			};
		}
		return out;
	} catch {
		// A broken catalog must not take down the extension; callers surface the
		// empty result as "nothing registered".
		return {};
	}
}

export function writeCatalog(catalog: Catalog): void {
	const path = catalogPath();
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, `${JSON.stringify(catalog, null, 2)}\n`, "utf-8");
}

/** Merge entries into the catalog, preserving anything already there. */
export function upsertEntries(entries: Catalog): Catalog {
	const catalog = readCatalog();
	for (const [name, entry] of Object.entries(entries)) {
		catalog[name] = entry;
	}
	writeCatalog(catalog);
	return catalog;
}

// ---------------------------------------------------------------------------
// source resolution
// ---------------------------------------------------------------------------

export type SourceKind = "git" | "archive" | "local" | "file";

export interface ResolvedSource {
	kind: SourceKind;
	/** What to hand to git/curl/copy. */
	location: string;
}

/**
 * Classify a src string. Deliberately conservative: anything not clearly a git
 * repo, an archive, an absolute/relative path, or a single SKILL.md is treated
 * as a git URL, because that is the most common way skills are shared.
 */
export function resolveSource(src: string): ResolvedSource {
	const trimmed = expandHome(src.trim());

	if (trimmed.startsWith("git:")) {
		return { kind: "git", location: trimmed.slice(4) };
	}
	if (trimmed.startsWith("file:")) {
		// file: may still name an archive; let the extension decide below.
		return classifyByExtension(trimmed.slice(5), "local");
	}

	if (/^(https?|ssh|git\+https?|git\+ssh):/.test(trimmed) || trimmed.startsWith("//")) {
		return classifyByExtension(trimmed, "git");
	}

	// Everything else is a path on disk (absolute, relative, or bare). An archive
	// or a bare SKILL.md on disk is still an archive/file, not a plain directory:
	// checking isAbsolute first would classify "/tmp/x.tar.gz" as a directory to
	// copy, and the tarball bytes would land in the store as SKILL.md.
	const resolved = existsSync(trimmed) ? resolve(trimmed) : trimmed;
	return classifyByExtension(resolved, "local");
}

/**
 * Pick a kind from the file extension, falling back to the supplied default.
 * Extensions win over location form because a .tar.gz is a tarball whether it
 * sits on a disk or behind a URL.
 */
function classifyByExtension(location: string, fallback: SourceKind): ResolvedSource {
	if (/\.(tar\.gz|tgz|tar\.bz2|tar\.xz|zip)$/i.test(location)) {
		return { kind: "archive", location };
	}
	if (/\.md$/i.test(location)) {
		return { kind: "file", location };
	}
	return { kind: fallback, location: fallback === "local" ? resolveLocalish(location) : location };
}

/** Expand a leading `~` so imports and catalog paths behave like a shell. */
function expandHome(path: string): string {
	return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

/** Resolve a local-looking path to an absolute one when it exists. */
function resolveLocalish(location: string): string {
	if (isAbsolute(location) || location.startsWith("./") || location.startsWith("../")) {
		return resolve(location);
	}
	try {
		if (existsSync(location)) return resolve(location);
	} catch {
		/* ignore */
	}
	return location;
}

// ---------------------------------------------------------------------------
// inspection
// ---------------------------------------------------------------------------

/** Recursive byte size; symlinks are counted by their target. */
export function dirSize(path: string): number {
	let total = 0;
	const walk = (p: string) => {
		let stats;
		try {
			stats = statSync(p);
		} catch {
			return;
		}
		if (stats.isDirectory()) {
			let entries: string[] = [];
			try {
				entries = readdirSync(p);
			} catch {
				return;
			}
			for (const entry of entries) walk(join(p, entry));
			return;
		}
		total += stats.size;
	};
	walk(path);
	return total;
}

export interface SkillFront {
	name?: string;
	description: string;
	zeroToken: boolean;
	/** False when the file has no `---` frontmatter block at all. */
	hasFrontmatter: boolean;
}

/** Parse only the frontmatter fields the catalog cares about. */
export function parseSkillFrontmatter(content: string): SkillFront {
	const normalized = content.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
	const empty: SkillFront = { description: "", zeroToken: false, hasFrontmatter: false };
	if (!normalized.startsWith("---")) return empty;
	const end = normalized.indexOf("\n---", 3);
	if (end === -1) return empty;

	const lines = normalized.slice(4, end).split("\n");
	let description = "";
	let name: string | undefined;
	let zeroToken = false;

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i];

		const nameMatch = line.match(/^name:\s*(.*)$/);
		if (nameMatch) {
			name = nameMatch[1].trim().replace(/^["']|["']$/g, "");
			continue;
		}
		if (/^disable-model-invocation:\s*true$/i.test(line.trim())) {
			zeroToken = true;
			continue;
		}

		const descMatch = line.match(/^description:\s*(.*)$/);
		if (!descMatch) continue;

		const inline = descMatch[1].trim();
		if (inline === "" || /^[>|][-+]?$/.test(inline)) {
			const parts: string[] = [];
			while (i + 1 < lines.length) {
				const next = lines[i + 1];
				if (next.trim() === "") {
					if (parts.length === 0) {
						i++;
						continue;
					}
					break;
				}
				if (!/^\s/.test(next)) break;
				parts.push(next.trim());
				i++;
			}
			description = parts.join(" ");
		} else {
			description = inline.replace(/^["']|["']$/g, "");
		}
	}

	return { name, description, zeroToken, hasFrontmatter: true };
}

/** Read a SKILL.md's frontmatter, or null when the file is missing. */
export function readSkillFront(skillDir: string): SkillFront | null {
	const file = join(skillDir, SKILL_FILE);
	if (!existsSync(file)) return null;
	try {
		return parseSkillFrontmatter(readFileSync(file, "utf-8"));
	} catch {
		return null;
	}
}

/** True when the directory itself is a skill (has SKILL.md at its root). */
export function isSkillDir(dir: string): boolean {
	return existsSync(join(dir, SKILL_FILE));
}

/**
 * Find the skill root inside a freshly downloaded tree.
 *
 * A download may land the SKILL.md at its root (the common case), or wrap it in
 * one directory (git clone of a repo whose skill sits in a subdir). Search is
 * bounded to avoid treating a monorepo of many skills as ambiguous without
 * saying so.
 */
export interface FoundSkill {
	dir: string;
	/** Skill dirs discovered at other paths, so callers can report ambiguity. */
	others: string[];
}

/**
 * Every skill directory under `root`, at any depth, without descending into a
 * skill once found. Used when one src is a bundle of several skills.
 */
export function findAllSkills(root: string, maxDepth = 4): string[] {
	if (isSkillDir(root)) return [root];
	const found: string[] = [];
	const walk = (dir: string, depth: number) => {
		if (depth > maxDepth || found.length > 64) return;
		let entries: string[] = [];
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.startsWith(".") || entry === "node_modules") continue;
			const full = join(dir, entry);
			let isDir = false;
			try {
				isDir = statSync(full).isDirectory();
			} catch {
				continue;
			}
			if (!isDir) continue;
			if (isSkillDir(full)) {
				found.push(full);
				continue;
			}
			walk(full, depth + 1);
		}
	};
	walk(root, 0);
	return found;
}

export function findSkillRoot(root: string, expectedName?: string): FoundSkill | null {
	if (isSkillDir(root)) return { dir: root, others: [] };

	const found: string[] = [];
	const walk = (dir: string, depth: number) => {
		if (depth > 4 || found.length > 32) return;
		let entries: string[] = [];
		try {
			entries = readdirSync(dir);
		} catch {
			return;
		}
		for (const entry of entries) {
			if (entry.startsWith(".") || entry === "node_modules") continue;
			const full = join(dir, entry);
			let isDir = false;
			try {
				isDir = statSync(full).isDirectory();
			} catch {
				continue;
			}
			if (!isDir) continue;
			if (isSkillDir(full)) {
				found.push(full);
				continue; // do not descend into a skill
			}
			walk(full, depth + 1);
		}
	};
	walk(root, 0);

	if (found.length === 0) return null;
	if (expectedName) {
		const named = found.find((d) => basename(d) === expectedName);
		if (named) return { dir: named, others: found.filter((d) => d !== named) };
	}
	return { dir: found[0], others: found.slice(1) };
}

// ---------------------------------------------------------------------------
// installed state
// ---------------------------------------------------------------------------

export interface InstalledSkill {
	/** Directory name, i.e. what the catalog and the user call it. */
	name: string;
	path: string;
	scope: "project" | "global";
	/** True when the entry is a symlink rather than a real directory. */
	linked: boolean;
	broken: boolean;
	/** True when the copy sits in the disabled dir and is not loaded by Pi. */
	disabled: boolean;
	target?: string;
	/**
	 * True when this copy carries the install marker, i.e. this extension put
	 * it there. Only managed copies may be replaced or deleted by /skills.
	 */
	managed: boolean;
	/**
	 * Name declared inside SKILL.md.
	 *
	 * Pi keys skills by the frontmatter name, not the directory name, so a
	 * mismatch means `/skill:<name>` uses this instead of the catalog name.
	 */
	declaredName?: string;
}

function scanSkillContainer(
	root: string,
	scope: "project" | "global",
	disabled = false,
): InstalledSkill[] {
	if (!existsSync(root)) return [];
	const out: InstalledSkill[] = [];
	let entries: string[] = [];
	try {
		entries = readdirSync(root);
	} catch {
		return [];
	}
	for (const entry of entries) {
		if (entry.startsWith(".") || entry === "node_modules") continue;
		const full = join(root, entry);
		let isLink = false;
		let isDir = false;
		try {
			isLink = lstatSync(full).isSymbolicLink();
			isDir = statSync(full).isDirectory();
		} catch {
			// Broken symlink: statSync throws while lstatSync succeeded.
			isLink = true;
			isDir = false;
		}
		if (!isDir && !isLink) continue;

		const broken = !isDir && isLink;
		const managed = broken ? false : isManagedSkill(full);
		let target: string | undefined;
		if (isLink) {
			try {
				target = realpathSync(full);
			} catch {
				try {
					target = readlinkSync(full);
				} catch {
					/* ignore */
				}
			}
		}
		if (!broken && !isSkillDir(full)) continue;

		// Pi loads skills under their frontmatter name; surface it so a mismatch
		// with the directory name is visible in listings, not just at install.
		const front = broken ? null : readSkillFront(full);
		out.push({
			name: entry,
			path: full,
			scope,
			linked: isLink,
			broken,
			disabled,
			target,
			managed,
			declaredName: front?.name,
		});
	}
	return out;
}

/** A skill is installed if either the project or the global dir has it. */
/**
 * Every installed skill, keeping project and global entries separate.
 *
 * Both scopes can hold the same name, and that is worth showing: Pi then loads
 * only the project copy and reports a name collision, so the global copy is
 * invisible overhead. Collapsing them into one row hides that.
 */
export function scanInstalled(cwd: string): InstalledSkill[] {
	const project = scanSkillContainer(projectSkillsDir(cwd), "project");
	const global = scanSkillContainer(globalSkillsDir(), "global");
	// Disabled copies are scanned too, so listings can show them and enable can
	// find them. They are never treated as installed by callers that filter.
	const projectOff = scanSkillContainer(disabledSkillsDir(cwd, "project"), "project", true);
	const globalOff = scanSkillContainer(disabledSkillsDir(cwd, "global"), "global", true);
	return [...project, ...global, ...projectOff, ...globalOff].sort(
		(a, b) =>
			a.name.localeCompare(b.name) ||
			(a.disabled === b.disabled ? 0 : a.disabled ? 1 : -1) ||
			(a.scope === "project" ? -1 : 1),
	);
}

/** Names that exist in both scopes, where Pi will report a collision. */
export function shadowedNames(installed: InstalledSkill[], cwd: string): string[] {
	const project = new Set(
		installed.filter((i) => i.scope === "project" && !i.broken && !i.disabled).map((i) => i.name),
	);
	const global = new Set(
		installed.filter((i) => i.scope === "global" && !i.broken && !i.disabled).map((i) => i.name),
	);
	return [...project].filter((n) => global.has(n)).sort();
}

// ---------------------------------------------------------------------------
// install / uninstall
// ---------------------------------------------------------------------------

export type InstallScope = "project" | "global";

export interface InstallResult {
	ok: boolean;
	name: string;
	path?: string;
	reason?: string;
	/** Non-fatal notes, such as an unexpected skill name in the frontmatter. */
	warnings: string[];
}

export function targetDir(cwd: string, name: string, scope: InstallScope): string {
	return scope === "project" ? join(projectSkillsDir(cwd), name) : join(globalSkillsDir(), name);
}

/** True when nothing skill-like occupies the path. */
function isVacant(path: string): boolean {
	if (!existsSync(path) && !isDanglingLink(path)) return true;
	return isDanglingLink(path);
}

function isDanglingLink(path: string): boolean {
	try {
		const st = lstatSync(path);
		if (!st.isSymbolicLink()) return false;
		try {
			statSync(path);
			return false;
		} catch {
			return true;
		}
	} catch {
		return false;
	}
}

// ---------------------------------------------------------------------------
// install marker
// ---------------------------------------------------------------------------

/**
 * Hidden marker written into every directory this extension installs.
 *
 * Installs are real copies now, so "did /skills put this here?" can no longer
 * be answered from the inode. The marker restores that signal: it is per-copy
 * provenance, not an inventory, and it is what lets `rm` and `--force` be
 * decisive without risking a skill the user wrote by hand.
 */
export const MARKER_FILE = ".skill-catalog.json";

/** Where the installed body came from, in a form that can be compared later. */
export interface SkillVersion {
	kind: "git" | "http" | "local";
	/** commit for git, ETag/last-modified for http, source digest for local. */
	value: string;
}

export interface InstallMarker {
	name: string;
	/** The src this copy was fetched from, when known. */
	src?: string;
	scope: InstallScope;
	installedAt: string;
	/** sha256 of SKILL.md at install time, used to detect local edits. */
	digest?: string;
	/** Source revision at install time, used by update --check. */
	version?: SkillVersion;
}

/** sha256 of a file, empty when it cannot be read. */
export function fileDigest(path: string): string {
	try {
		return createHash("sha256").update(readFileSync(path)).digest("hex");
	} catch {
		return "";
	}
}

/** The install marker of a copied skill, or null when this copy has none. */
export function readInstallMarker(dir: string): InstallMarker | null {
	return readMarker(dir);
}

function writeMarker(dir: string, marker: InstallMarker): void {
	try {
		writeFileSync(join(dir, MARKER_FILE), `${JSON.stringify(marker, null, 2)}\n`, "utf-8");
	} catch {
		// A read-only filesystem cannot hold the marker; the copy itself stands.
	}
}

function readMarker(dir: string): InstallMarker | null {
	try {
		const parsed: unknown = JSON.parse(readFileSync(join(dir, MARKER_FILE), "utf-8"));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
		const marker = parsed as Partial<InstallMarker>;
		if (typeof marker.name !== "string") return null;
		const version = marker.version;
		const validVersion =
			version &&
			(version.kind === "git" || version.kind === "http" || version.kind === "local") &&
			typeof version.value === "string" &&
			version.value.length > 0
				? { kind: version.kind, value: version.value }
				: undefined;
		return {
			name: marker.name,
			src: typeof marker.src === "string" ? marker.src : undefined,
			scope: marker.scope === "global" ? "global" : "project",
			installedAt: typeof marker.installedAt === "string" ? marker.installedAt : "",
			digest: typeof marker.digest === "string" && marker.digest.length > 0 ? marker.digest : undefined,
			version: validVersion,
		};
	} catch {
		return null;
	}
}

/** True when this extension installed the directory at `dir`. */
export function isManagedSkill(dir: string): boolean {
	return readMarker(dir) !== null;
}

/** What a managed copy was installed from, when recorded. */
export function installedSource(dir: string): string | undefined {
	return readMarker(dir)?.src;
}

// ---------------------------------------------------------------------------
// place / remove
// ---------------------------------------------------------------------------

/**
 * Copy a prepared skill dir straight into the target directory.
 *
 * No shared store and no symlink: every install is a self-contained real copy.
 * A skill deleted in one project cannot break another, the destination survives
 * cleanup of the download workspace, and nothing depends on a second directory
 * staying in place for Pi to see the skill.
 */
export function placeSkill(
	sourceDir: string,
	cwd: string,
	name: string,
	scope: InstallScope,
	force = false,
	src?: string,
	version?: SkillVersion,
): InstallResult {
	const warnings: string[] = [];
	const dest = targetDir(cwd, name, scope);

	if (!isSkillDir(sourceDir)) {
		return { ok: false, name, reason: `no ${SKILL_FILE} in ${sourceDir}`, warnings };
	}

	// The fetch layer already reports a frontmatter/catalog name mismatch, so it
	// is not repeated here.

	if (!isVacant(dest)) {
		if (!force) {
			return { ok: false, name, reason: `${dest} already exists; pass --force to replace it`, warnings };
		}
		let isLink = false;
		try {
			isLink = lstatSync(dest).isSymbolicLink();
		} catch {
			/* vanished between the check and the inspection */
		}
		if (!isLink && !isManagedSkill(dest)) {
			// Only copies this extension placed may be replaced. --force is not
			// consent to overwrite a skill someone wrote by hand.
			return {
				ok: false,
				name,
				reason: `${dest} was not installed by /skills; delete it yourself to replace`,
				warnings,
			};
		}
	}

	const parent = dirname(dest);
	const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
	const staging = join(parent, `.skill-catalog-tmp-${token}`);
	const backup = join(parent, `.skill-catalog-old-${token}`);

	try {
		mkdirSync(parent, { recursive: true });
		// Copy into a hidden sibling first: a killed process leaves a temp dir,
		// never a half-written skill at the real name.
		cpSync(sourceDir, staging, { recursive: true, verbatimSymlinks: true });
	} catch (error) {
		rmSync(staging, { recursive: true, force: true });
		return { ok: false, name, reason: `install failed: ${String(error)}`, warnings };
	}

	// Finish the marker inside the staged copy, so the live directory is always
	// complete: body + marker arrive together.
	const digest = fileDigest(join(staging, SKILL_FILE));
	// A local source has no remote revision; the installed digest is the identity.
	const resolvedVersion = version
		? { kind: version.kind, value: version.value || digest }
		: undefined;
	writeMarker(staging, { name, src, scope, installedAt: new Date().toISOString(), digest, version: resolvedVersion });

	if (!isSkillDir(staging)) {
		rmSync(staging, { recursive: true, force: true });
		return { ok: false, name, reason: `install produced no readable skill at ${staging}`, warnings };
	}

	let movedOld = false;
	if (pathExists(dest)) {
		try {
			renameSync(dest, backup);
			movedOld = true;
		} catch (error) {
			rmSync(staging, { recursive: true, force: true });
			return { ok: false, name, reason: `could not move ${dest} aside: ${String(error)}`, warnings };
		}
	}

	try {
		renameSync(staging, dest);
	} catch (error) {
		if (movedOld) {
			try {
				renameSync(backup, dest);
			} catch {
				/* the backup path is reported below */
			}
		}
		rmSync(staging, { recursive: true, force: true });
		return {
			ok: false,
			name,
			reason: `could not put ${dest} in place: ${String(error)}${movedOld ? `（上一份在 ${backup}）` : ""}`,
			warnings,
		};
	}

	if (!isSkillDir(dest)) {
		rmSync(dest, { recursive: true, force: true });
		if (movedOld) {
			try {
				renameSync(backup, dest);
			} catch {
				/* the backup path is reported below */
			}
		}
		return {
			ok: false,
			name,
			reason: `install produced no readable skill at ${dest}${movedOld ? `（上一份在 ${backup}）` : ""}`,
			warnings,
		};
	}
	if (movedOld) rmSync(backup, { recursive: true, force: true });
	return { ok: true, name, path: dest, warnings };
}

export interface RemoveResult {
	ok: boolean;
	name: string;
	path?: string;
	reason?: string;
}

/**
 * Remove an installed skill.
 *
 * A copy placed by this extension is deleted outright. A legacy symlink is
 * unlinked. A real directory that this extension did not install is only
 * deleted when `force` is set, so a hand-written skill cannot be lost to a
 * stray `/skills rm`.
 */
export function removeSkill(
	cwd: string,
	name: string,
	scope?: InstallScope,
	force = false,
): RemoveResult {
	const candidates = scope
		? [targetDir(cwd, name, scope)]
		: [targetDir(cwd, name, "project"), targetDir(cwd, name, "global")];

	let lastReason = `not installed: ${name}`;
	for (const path of candidates) {
		if (!existsSync(path) && !isDanglingLink(path)) continue;

		let isLink = false;
		try {
			isLink = lstatSync(path).isSymbolicLink();
		} catch (error) {
			lastReason = String(error);
			continue;
		}

		if (!isLink && !isManagedSkill(path) && !force) {
			lastReason = `${path} was not installed by /skills; pass --force to delete it`;
			continue;
		}

		try {
			// A link is unlinked; a managed directory is removed with its contents.
			if (isLink) rmSync(path, { force: true });
			else rmSync(path, { recursive: true, force: true });
			return { ok: true, name, path };
		} catch (error) {
			lastReason = `remove failed: ${String(error)}`;
		}
	}
	return { ok: false, name, reason: lastReason };
}

export interface MoveResult {
	ok: boolean;
	name: string;
	from?: string;
	to?: string;
	reason?: string;
}

/** True when a path exists as a directory, file, or even a dangling link. */
function pathExists(path: string): boolean {
	if (existsSync(path)) return true;
	return isDanglingLink(path);
}

/** Rename, falling back to copy+delete across filesystems. */
function movePath(from: string, to: string): { ok: boolean; reason?: string } {
	try {
		mkdirSync(dirname(to), { recursive: true });
		renameSync(from, to);
		return { ok: true };
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "EXDEV") {
			return { ok: false, reason: `move failed: ${String(error)}` };
		}
	}
	try {
		if (lstatSync(from).isSymbolicLink()) {
			return { ok: false, reason: `cannot move a symlink across filesystems: ${from}` };
		}
		cpSync(from, to, { recursive: true, verbatimSymlinks: true });
		rmSync(from, { recursive: true, force: true });
		return { ok: true };
	} catch (error) {
		return { ok: false, reason: `move failed: ${String(error)}` };
	}
}

/**
 * Move an installed copy into the disabled dir.
 *
 * Disabling keeps the body and its marker on disk but removes it from Pi's
 * skills dir, so it stops being loaded and stops costing prompt tokens.
 * Hand-written real directories are refused unless `force` is set, matching
 * delete: `--force` is explicit consent.
 */
export function disableSkill(
	cwd: string,
	name: string,
	scope: InstallScope,
	force = false,
): MoveResult {
	const from = targetDir(cwd, name, scope);
	const to = join(disabledSkillsDir(cwd, scope), name);

	if (!pathExists(from)) {
		return { ok: false, name, reason: `not installed in the ${scope} scope: ${from}` };
	}
	if (pathExists(to)) {
		if (!force || !isManagedSkill(to)) {
			return { ok: false, name, reason: `${to} already exists; pass --force to replace the disabled copy` };
		}
		rmSync(to, { recursive: true, force: true });
	}

	let isLink = false;
	try {
		isLink = lstatSync(from).isSymbolicLink();
	} catch {
		/* ignore */
	}
	if (!isLink && !isManagedSkill(from) && !force) {
		return { ok: false, name, reason: `${from} was not installed by /skills; pass --force to disable it` };
	}

	const moved = movePath(from, to);
	if (!moved.ok) return { ok: false, name, reason: moved.reason };
	return { ok: true, name, from, to };
}

/**
 * Move a disabled copy back into its scope's skills dir.
 *
 * The destination must be free: enabling over a live copy of the same name
 * would create the collision the disable was meant to avoid.
 */
export function enableSkill(cwd: string, name: string, scope: InstallScope): MoveResult {
	const from = join(disabledSkillsDir(cwd, scope), name);
	const to = targetDir(cwd, name, scope);

	if (!pathExists(from)) {
		return { ok: false, name, reason: `not disabled in the ${scope} scope: ${from}` };
	}
	if (pathExists(to)) {
		return { ok: false, name, reason: `${to} already exists; remove or disable it first` };
	}

	const moved = movePath(from, to);
	if (!moved.ok) return { ok: false, name, reason: moved.reason };
	return { ok: true, name, from, to };
}

/**
 * Remove a disabled copy.
 *
 * Same managed-directory rule as `removeSkill`, but the disabled dir has no
 * dangling-link history to preserve beyond unlinking a legacy link.
 */
export function removeDisabledSkill(
	cwd: string,
	name: string,
	scope: InstallScope,
	force = false,
): RemoveResult {
	const path = join(disabledSkillsDir(cwd, scope), name);
	if (!pathExists(path)) {
		return { ok: false, name, reason: `not disabled in the ${scope} scope: ${path}` };
	}
	let isLink = false;
	try {
		isLink = lstatSync(path).isSymbolicLink();
	} catch (error) {
		return { ok: false, name, reason: String(error) };
	}
	if (!isLink && !isManagedSkill(path) && !force) {
		return { ok: false, name, reason: `${path} was not installed by /skills; pass --force to delete it` };
	}
	try {
		if (isLink) rmSync(path, { force: true });
		else rmSync(path, { recursive: true, force: true });
		return { ok: true, name, path };
	} catch (error) {
		return { ok: false, name, reason: `remove failed: ${String(error)}` };
	}
}

/** Temp workspace for a download. Caller must clean it up. */
export function makeWorkDir(): string {
	return mkdtempSync(join(tmpdir(), "skill-catalog-"));
}

// ---------------------------------------------------------------------------
// formatting
// ---------------------------------------------------------------------------

export function formatBytes(bytes: number): string {
	if (bytes < 1024) return `${bytes}B`;
	const units = ["KB", "MB", "GB"];
	let value = bytes / 1024;
	let unit = 0;
	while (value >= 1024 && unit < units.length - 1) {
		value /= 1024;
		unit++;
	}
	return `${value < 10 ? value.toFixed(1) : Math.round(value)}${units[unit]}`;
}

export function shortText(text: string, max = 72): string {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
}
