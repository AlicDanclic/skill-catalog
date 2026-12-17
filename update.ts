/**
 * /skills update: compare an installed copy with its source, then replace it.
 *
 * Three identities are used:
 *   git   -> HEAD commit from `git ls-remote` (no download for --check)
 *   http  -> ETag / Last-Modified from a HEAD request
 *   local -> sha256 of SKILL.md (or of the archive file)
 *
 * The marker also stores a sha256 of the installed SKILL.md, so a locally
 * edited copy is reported as modified instead of being silently overwritten.
 */

import { basename, join } from "node:path";
import {
	fileDigest,
	makeWorkDir,
	placeSkill,
	readInstallMarker,
	type Catalog,
	type InstalledSkill,
	type InstallScope,
	type SkillVersion,
} from "./lib.ts";
import { disposeWorkDir, fetchSkill, probeVersion, type VersionProbe } from "./fetch.ts";
import { ProgressView } from "./progress.ts";
import { SCOPE_LABEL, type ChangeTracker, type Ctx } from "./types.ts";

export interface UpdateArgs {
	names: string[];
	all: boolean;
	checkOnly: boolean;
	force: boolean;
	scope?: InstallScope;
	json?: boolean;
}

const USAGE = "Usage: /skills update <name...> | --all | --check [--force] [--global]";

function shortRev(value: string | undefined): string {
	if (!value) return "-";
	return value.length > 12 ? value.slice(0, 12) : value;
}

function versionLabel(version: SkillVersion | undefined): string {
	if (!version) return "无记录";
	return `${version.kind}:${shortRev(version.value)}`;
}

function sameVersion(a: SkillVersion | undefined, b: SkillVersion | undefined): boolean {
	return Boolean(a && b && a.kind === b.kind && a.value === b.value);
}

type Status = "up-to-date" | "outdated" | "modified" | "unknown" | "error";

interface CheckRow {
	name: string;
	scope: InstallScope;
	status: Status;
	local: string;
	remote: string;
	reason?: string;
}

/** The src to update from: the catalog is authoritative, the marker is fallback. */
function sourceFor(catalog: Catalog, copy: InstalledSkill | undefined): string | undefined {
	if (!copy) return undefined;
	return catalog[copy.name]?.src ?? readInstallMarker(copy.path)?.src;
}

async function checkName(
	ctx: Ctx,
	catalog: Catalog,
	copies: InstalledSkill[],
): Promise<CheckRow[]> {
	const src = sourceFor(catalog, copies[0]);
	const rows: CheckRow[] = [];
	if (!src) {
		return copies.map((copy) => ({
			name: copy.name,
			scope: copy.scope,
			status: "error",
			local: "-",
			remote: "-",
			reason: "没有来源地址（marker 与 catalog 都没有 src）",
		}));
	}

	const probe: VersionProbe = await probeVersion(src, copies[0].name, ctx.signal);

	for (const copy of copies) {
		const marker = readInstallMarker(copy.path);
		const currentDigest = fileDigest(join(copy.path, "SKILL.md"));
		const modified = Boolean(marker?.digest && currentDigest && marker.digest !== currentDigest);
		const local = versionLabel(marker?.version);
		if (modified) {
			rows.push({
				name: copy.name,
				scope: copy.scope,
				status: "modified",
				local: `${local} · 本地已修改`,
				remote: versionLabel(probe.value ? { kind: probe.kind ?? marker?.version?.kind ?? "local", value: probe.value } : undefined),
			});
			continue;
		}
		if (!probe.ok) {
			rows.push({
				name: copy.name,
				scope: copy.scope,
				status: "error",
				local,
				remote: "-",
				reason: probe.reason,
			});
			continue;
		}
		if (!probe.value) {
			rows.push({
				name: copy.name,
				scope: copy.scope,
				status: "unknown",
				local,
				remote: "-",
				reason: probe.reason ?? "来源没有可比较的版本标识",
			});
			continue;
		}
		const remote: SkillVersion = { kind: probe.kind ?? "local", value: probe.value };
		if (!marker?.version) {
			rows.push({
				name: copy.name,
				scope: copy.scope,
				status: "unknown",
				local,
				remote: versionLabel(remote),
				reason: "安装时未记录版本；用 --force 更新并补录",
			});
			continue;
		}
		const upToDate = sameVersion(marker.version, remote);
		rows.push({
			name: copy.name,
			scope: copy.scope,
			status: upToDate ? "up-to-date" : "outdated",
			local,
			remote: versionLabel(remote),
		});
	}
	return rows;
}

function summarize(rows: CheckRow[]): {
	upToDate: number;
	outdated: number;
	modified: number;
	unknown: number;
	error: number;
} {
	return {
		upToDate: rows.filter((row) => row.status === "up-to-date").length,
		outdated: rows.filter((row) => row.status === "outdated").length,
		modified: rows.filter((row) => row.status === "modified").length,
		unknown: rows.filter((row) => row.status === "unknown").length,
		error: rows.filter((row) => row.status === "error").length,
	};
}

/** Run `fn` over items with a fixed concurrency limit, preserving order. */
async function mapLimit<T, R>(
	items: T[],
	limit: number,
	fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
	const results = new Array<R>(items.length);
	let next = 0;
	const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, async () => {
		while (true) {
			const index = next++;
			if (index >= items.length) return;
			results[index] = await fn(items[index], index);
		}
	});
	await Promise.all(workers);
	return results;
}

function formatCheck(rows: CheckRow[]): string {
	if (rows.length === 0) return "没有已安装的技能。" + "\n";
	const nameW = Math.max(6, ...rows.map((row) => row.name.length));
	const scopeW = Math.max(5, ...rows.map((row) => SCOPE_LABEL[row.scope].length));
	const statusText: Record<Status, string> = {
		"up-to-date": "✓ 最新",
		outdated: "↑ 可更新",
		modified: "⚠ 本地已修改",
		unknown: "? 无法判断",
		error: "✗ 检查失败",
	};
	const lines = [
		`${"name".padEnd(nameW)}  ${"scope".padEnd(scopeW)}  ${"state".padEnd(10)}  installed → remote`,
		`${"-".repeat(nameW)}  ${"-".repeat(scopeW)}  ${"-".repeat(10)}  -----------------`,
		...rows.map(
			(row) =>
				`${row.name.padEnd(nameW)}  ${SCOPE_LABEL[row.scope].padEnd(scopeW)}  ${statusText[row.status].padEnd(10)}  ${row.local} → ${row.remote}${row.reason ? `  (${row.reason})` : ""}`,
		),
	];
	const counts = summarize(rows);
	lines.push("");
	lines.push(
		`最新 ${counts.upToDate} · 可更新 ${counts.outdated} · 本地修改 ${counts.modified} · 无法判断 ${counts.unknown} · 失败 ${counts.error}`,
	);
	lines.push("更新：/skills update <name...>；加 --force 可覆盖本地修改与缺失的版本记录。");
	return lines.join("\n");
}

/** Pick the fetched skill that matches the installed name. */
function selectSkill(
	skills: Array<{ dir: string; declaredName?: string; version?: SkillVersion }>,
	name: string,
): { skill: (typeof skills)[number]; version?: SkillVersion } | undefined {
	const matching = skills.filter(
		(skill) => (skill.declaredName ?? basename(skill.dir)) === name || basename(skill.dir) === name,
	);
	if (matching.length === 1) return { skill: matching[0] };
	if (skills.length === 1) return { skill: skills[0] };
	if (matching.length > 1) return { skill: matching[0] };
	return undefined;
}

export async function cmdUpdate(
	ctx: Ctx,
	catalog: Catalog,
	installed: InstalledSkill[],
	args: UpdateArgs,
	changes: ChangeTracker,
): Promise<string> {
	if (!args.all && !args.checkOnly && args.names.length === 0) return USAGE;

	const live = installed.filter(
		(copy) =>
			!copy.broken &&
			!copy.disabled &&
			(args.scope ? copy.scope === args.scope : true),
	);
	const names =
		args.names.length > 0
			? args.names
			: [...new Set(live.map((copy) => copy.name))].sort();
	if (names.length === 0) return "没有已安装的技能。" + "\n";

	if (args.checkOnly) {
		// Probes are independent and mostly network-bound; run a few at once.
		const results = await mapLimit(names, 4, async (name) => {
			const copies = live.filter((copy) => copy.name === name);
			if (copies.length === 0) {
				return [
					{
						name,
						scope: args.scope ?? "project",
						status: "error" as Status,
						local: "-",
						remote: "-",
						reason: "未安装（或指定 scope 下没有副本）",
					},
				];
			}
			return await checkName(ctx, catalog, copies);
		});
		const rows = results.flat();
		if (args.json) {
			const summary = summarize(rows);
			return JSON.stringify(
				{
					command: "update",
					check: true,
					rows,
					summary,
					hasUpdates: summary.outdated + summary.modified + summary.unknown > 0,
				},
				null,
				2,
			);
		}
		return formatCheck(rows);
	}

	const lines: string[] = [];
	const progress = new ProgressView(ctx.ui, ctx.hasUI);
	try {
		for (const [index, name] of names.entries()) {
			const copies = live.filter((copy) => copy.name === name);
			if (copies.length === 0) {
				lines.push(`✗ ${name}: 未安装（或指定 scope 下没有副本）`);
				continue;
			}
			const src = sourceFor(catalog, copies[0]);
			if (!src) {
				lines.push(`✗ ${name}: 没有来源地址（marker 与 catalog 都没有 src）`);
				continue;
			}

			// Guard locally edited and unversioned copies before downloading.
			const eligible: InstalledSkill[] = [];
			for (const copy of copies) {
				const marker = readInstallMarker(copy.path);
				const currentDigest = fileDigest(join(copy.path, "SKILL.md"));
				const modified = Boolean(marker?.digest && currentDigest && marker.digest !== currentDigest);
				if (!args.force && modified) {
					lines.push(`⚠ ${name}（${SCOPE_LABEL[copy.scope]}）：本地已修改，未覆盖；用 --force`);
					continue;
				}
				if (!args.force && !marker?.version) {
					lines.push(`⚠ ${name}（${SCOPE_LABEL[copy.scope]}）：未记录版本，未更新；用 --force 更新并补录`);
					continue;
				}
				eligible.push(copy);
			}
			if (eligible.length === 0) continue;

			progress.begin(`(${index + 1}/${names.length})`, name);
			const workDir = makeWorkDir();
			try {
				const fetched = await fetchSkill(src, name, workDir, ctx.signal, (event) =>
					progress.update(event),
				);
				const fetchedSkills = fetched.skills ?? [];
				if (!fetched.ok || fetchedSkills.length === 0) {
					lines.push(`✗ ${name}: ${fetched.reason ?? "fetch failed"}`);
					continue;
				}
				const picked = selectSkill(fetchedSkills, name);
				if (!picked) {
					lines.push(`✗ ${name}: 来源中没有同名技能（${fetchedSkills.map((skill) => skill.declaredName ?? basename(skill.dir)).join(", ")}）`);
					continue;
				}
				const version = picked.skill.version ?? fetched.version;
				for (const copy of eligible) {
					const marker = readInstallMarker(copy.path);
					if (!args.force && sameVersion(marker?.version, version)) {
						lines.push(`✓ ${name}（${SCOPE_LABEL[copy.scope]}）：已是最新`);
						continue;
					}
					const placed = placeSkill(picked.skill.dir, ctx.cwd, name, copy.scope, true, src, version);
					if (!placed.ok) {
						lines.push(`✗ ${name}（${SCOPE_LABEL[copy.scope]}）：${placed.reason}`);
						continue;
					}
					changes.count += 1;
					const same = sameVersion(marker?.version, version);
					lines.push(
						same
							? `↻ ${name}（${SCOPE_LABEL[copy.scope]}）：已强制覆盖（版本未变 ${versionLabel(version)}）`
							: `↑ ${name}（${SCOPE_LABEL[copy.scope]}）：${versionLabel(marker?.version)} → ${versionLabel(version)}`,
					);
				}
			} finally {
				disposeWorkDir(workDir);
			}
		}
	} finally {
		progress.stop();
	}
	if (lines.length === 0) lines.push("没有可更新的技能。");
	return lines.join("\n");
}

