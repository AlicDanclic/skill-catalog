/**
 * Read-only views over the catalog and installed state.
 *
 * Kept separate from the action modules so listing, searching and info never
 * need the installer, the browser or the UI.
 */

import {
	catalogPath,
	dirSize,
	formatBytes,
	readInstallMarker,
	readSkillFront,
	shortText,
	type Catalog,
	type InstalledSkill,
} from "./lib.ts";
import { sourceLabel } from "./fetch.ts";

interface Row {
	name: string;
	description: string;
	src: string;
	kind: string;
	/** Both scopes are kept: a name can be installed in each one. */
	copies: InstalledSkill[];
}

export function buildRows(catalog: Catalog, installed: InstalledSkill[]): Row[] {
	const byName = new Map<string, InstalledSkill[]>();
	for (const skill of installed) {
		const list = byName.get(skill.name) ?? [];
		list.push(skill);
		byName.set(skill.name, list);
	}

	const rows: Row[] = [];
	for (const [name, entry] of Object.entries(catalog)) {
		rows.push({
			name,
			description: entry.description,
			src: entry.src,
			kind: sourceLabel(entry.src),
			copies: byName.get(name) ?? [],
		});
		byName.delete(name);
	}
	// Installed but not in the catalog: still show them, so nothing is invisible.
	for (const [name, copies] of byName) {
		rows.push({ name, description: "(not in catalog)", src: "-", kind: "-", copies });
	}
	return rows.sort((a, b) => a.name.localeCompare(b.name));
}

export function liveCopies(row: Row): InstalledSkill[] {
	return row.copies.filter((copy) => !copy.broken && !copy.disabled);
}

export function disabledCopies(row: Row): InstalledSkill[] {
	return row.copies.filter((copy) => !copy.broken && copy.disabled);
}

/** Compact scope label: one entry per scope, "x" marks a name collision. */
export function stateCell(row: Row): string {
	const live = liveCopies(row);
	const off = disabledCopies(row);
	if (live.length === 0) {
		if (off.length > 0) return "off";
		return row.copies.length > 0 ? "broken" : "  -";
	}
	const parts: string[] = live.map((copy) => (copy.scope === "project" ? "proj" : "glob"));
	if (off.length > 0) parts.push("off");
	const label = parts.length > 1 ? `${parts.join("+")}!` : parts[0];
	return mismatchedName(row) ? `${label}*` : label;
}

/**
 * The name Pi actually uses, when it differs from the catalog name.
 * Pi keys skills by SKILL.md frontmatter, so this is what `/skill:` will offer.
 */
export function mismatchedName(row: Row): string | undefined {
	for (const copy of row.copies) {
		if (copy.broken || copy.disabled) continue;
		if (copy.declaredName && copy.declaredName !== row.name) return copy.declaredName;
	}
	return undefined;
}

export function cmdList(catalog: Catalog, installed: InstalledSkill[]): string {
	const rows = buildRows(catalog, installed);
	if (rows.length === 0) {
		return [
			`Catalog is empty: ${catalogPath()}`,
			"",
			"Add entries with either of these:",
			"  /skills catalog add my-skill https://github.com/user/skill-repo \"what it does\"",
			"  edit skills.json directly",
		].join("\n");
	}

	const nameW = Math.max(4, ...rows.map((r) => r.name.length));
	const stateW = Math.max(5, ...rows.map((r) => stateCell(r).length));
	const kindW = Math.max(4, ...rows.map((r) => r.kind.length));

	const lines = [
		`${"name".padEnd(nameW)}  ${"state".padEnd(stateW)}  ${"src type".padEnd(kindW)}  description`,
		`${"-".repeat(nameW)}  ${"-".repeat(stateW)}  ${"-".repeat(kindW)}  -----------`,
		...rows.map(
			(r) =>
				`${r.name.padEnd(nameW)}  ${stateCell(r).padEnd(stateW)}  ${r.kind.padEnd(kindW)}  ${shortText(r.description, 62)}`,
		),
	];

	const inCatalog = Object.keys(catalog).length;
	const live = installed.filter((copy) => !copy.broken && !copy.disabled);
	const projectCount = live.filter((copy) => copy.scope === "project").length;
	const globalCount = live.filter((copy) => copy.scope === "global").length;
	const offCount = installed.filter((copy) => copy.disabled && !copy.broken).length;
	lines.push("");
	lines.push(
		`catalog: ${inCatalog} entr${inCatalog === 1 ? "y" : "ies"}  ·  installed: ${projectCount} project / ${globalCount} global${offCount > 0 ? `  ·  disabled: ${offCount}` : ""}`,
	);
	lines.push(`catalog file: ${catalogPath()}`);

	// A "*" means the skill's SKILL.md declares a different name, which is what
	// Pi will actually use for /skill:<name>.
	const mismatched = rows
		.map((r) => ({ row: r, actual: mismatchedName(r) }))
		.filter((m): m is { row: Row; actual: string } => Boolean(m.actual));
	if (mismatched.length > 0) {
		lines.push("");
		lines.push("* SKILL.md declares a different name; Pi will use that for /skill:<name>:");
		for (const { row, actual } of mismatched) {
			lines.push(`  ${row.name} -> ${actual}`);
		}
	}
	return lines.join("\n");
}

export function cmdInfo(catalog: Catalog, installed: InstalledSkill[], name: string): string {
	const entry = catalog[name];
	const copies = installed.filter((copy) => copy.name === name);
	if (!entry && copies.length === 0) {
		return `Not in catalog or installed: ${name}`;
	}

	const marker = copies.length > 0 ? readInstallMarker(copies.find((copy) => !copy.broken)?.path ?? copies[0].path) : null;
	const src = entry?.src ?? marker?.src;
	const version = marker?.version
		? `${marker.version.kind}:${marker.version.value.slice(0, 12)}`
		: "未记录";
	const lines = [
		`${name}${entry ? "" : "  (import only, not in catalog)"}`,
		"",
		`  src         ${src ?? "(unknown)"}`,
		`  source type ${src ? sourceLabel(src) : "-"}`,
		`  description ${entry?.description || "(none)"}`,
		`  requires    ${entry?.requires && entry.requires.length > 0 ? entry.requires.join(", ") : "(none)"}`,
		`  version     ${version}${marker?.digest ? `  ·  digest ${marker.digest.slice(0, 12)}` : ""}`,
		`  installed   ${
			copies.length > 0
				? copies
						.map(
							(copy) =>
								`${copy.scope}: ${copy.path}${copy.broken ? "  (broken link)" : copy.disabled ? "  (disabled)" : ""}`,
						)
						.join("\n              ")
				: "no"
		}`,
	];
	if (marker?.installedAt) lines.push(`  installed at ${marker.installedAt}`);

	// Read the real frontmatter when the body is on disk, to compare with the
	// catalog description. A mismatch means the catalog is stale.
	const live = copies.find((copy) => !copy.broken);
	if (live) {
		const front = readSkillFront(live.path);
		if (front) {
			lines.push("");
			lines.push(`  on-disk description  ${shortText(front.description || "(none)", 200)}`);
			if (entry?.description && front.description && front.description !== entry.description) {
				lines.push("  the catalog description differs from the installed SKILL.md");
			}
			if (front.name && front.name !== name) {
				lines.push(`  declared name        ${front.name}  <- Pi will register /skill:${front.name}`);
			}
			lines.push(`  size                 ${formatBytes(dirSize(live.path))}`);
		}
	}
	return lines.join("\n");
}

export function cmdInstalled(installed: InstalledSkill[]): string {
	if (installed.length === 0) return "Nothing installed.";
	const rows = installed.map((i) => ({
		name: i.name,
		scope: i.broken ? "broken" : i.disabled ? `${i.scope}/off` : i.scope,
		links: i.broken ? "-" : i.linked ? "link" : i.managed ? "copy" : "dir",
		size: i.broken ? "-" : formatBytes(dirSize(i.path)),
		path: i.path,
	}));
	const nameW = Math.max(4, ...rows.map((r) => r.name.length));
	const scopeW = Math.max(5, ...rows.map((r) => r.scope.length));
	const lines = [
		`${"name".padEnd(nameW)}  ${"scope".padEnd(scopeW)}  kind  size`,
		`${"-".repeat(nameW)}  ${"-".repeat(scopeW)}  ----  ----`,
		...rows.map((r) => `${r.name.padEnd(nameW)}  ${r.scope.padEnd(scopeW)}  ${r.links}  ${r.size}`),
		"",
		`project dir: ${rows.length > 0 ? "(see paths below)" : "-"}`,
		...rows.map((r) => `  ${r.path}`),
	];
	return lines.join("\n");
}

export function cmdSearch(catalog: Catalog, installed: InstalledSkill[], query: string): string {
	const needle = query.trim().toLowerCase();
	if (!needle) return "Usage: /skills search <text>";
	const rows = buildRows(catalog, installed).filter(
		(r) => r.name.toLowerCase().includes(needle) || r.description.toLowerCase().includes(needle),
	);
	if (rows.length === 0) return `No catalog entry matches "${query}".`;
	const nameW = Math.max(4, ...rows.map((r) => r.name.length));
	return [
		`${rows.length} match(es) for "${query}"`,
		"",
		...rows.map(
			(r) => `${r.name.padEnd(nameW)}  ${stateCell(r).padEnd(8)}  ${shortText(r.description, 60)}`,
		),
	].join("\n");
}


// ---------------------------------------------------------------------------
// json views
// ---------------------------------------------------------------------------

/** Facts about one installed copy, including its marker. */
function copyJson(copy: InstalledSkill): Record<string, unknown> {
	const marker = readInstallMarker(copy.path);
	return {
		name: copy.name,
		scope: copy.scope,
		path: copy.path,
		disabled: copy.disabled,
		broken: copy.broken,
		managed: copy.managed,
		declaredName: copy.declaredName ?? null,
		version: marker?.version ?? null,
		digest: marker?.digest ?? null,
		installedAt: marker?.installedAt ?? null,
		missingMarker: !copy.broken && !marker,
	};
}

export function listJson(catalog: Catalog, installed: InstalledSkill[]): string {
	const rows = buildRows(catalog, installed);
	return JSON.stringify(
		{
			command: "list",
			catalogFile: catalogPath(),
			entries: rows.map((row) => ({
				name: row.name,
				inCatalog: row.src !== "-",
				src: row.src === "-" ? null : row.src,
				srcType: row.kind === "-" ? null : row.kind,
				description: row.description,
				requires: catalog[row.name]?.requires ?? [],
				state: stateCell(row),
				copies: row.copies.map(copyJson),
			})),
		},
		null,
		2,
	);
}

export function installedJson(installed: InstalledSkill[]): string {
	return JSON.stringify(
		{
			command: "installed",
			copies: installed.map(copyJson),
		},
		null,
		2,
	);
}

export function searchJson(catalog: Catalog, installed: InstalledSkill[], query: string): string {
	const needle = query.trim().toLowerCase();
	const rows = buildRows(catalog, installed).filter(
		(row) => row.name.toLowerCase().includes(needle) || row.description.toLowerCase().includes(needle),
	);
	return JSON.stringify(
		{
			command: "search",
			query,
			entries: rows.map((row) => ({
				name: row.name,
				src: row.src === "-" ? null : row.src,
				description: row.description,
				state: stateCell(row),
				copies: row.copies.map(copyJson),
			})),
		},
		null,
		2,
	);
}

export function infoJson(catalog: Catalog, installed: InstalledSkill[], name: string): string {
	const entry = catalog[name];
	const copies = installed.filter((copy) => copy.name === name);
	const live = copies.find((copy) => !copy.broken);
	const front = live ? readSkillFront(live.path) : null;
	const marker = copies.length > 0 ? readInstallMarker(live?.path ?? copies[0].path) : null;
	return JSON.stringify(
		{
			command: "info",
			name,
			inCatalog: Boolean(entry),
			entry: entry ?? null,
			copies: copies.map(copyJson),
			onDisk: front
				? {
						description: front.description,
						declaredName: front.name ?? null,
						hasFrontmatter: front.hasFrontmatter,
					}
				: null,
			marker,
		},
		null,
		2,
	);
}
