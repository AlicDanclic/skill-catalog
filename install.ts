/**
 * Installing, importing and previewing skills.
 *
 * Every path here fetches into a temp workspace, then either places a real copy
 * with a marker or reports the preview. Nothing in this module touches the
 * browser or the command dispatcher.
 */

import { existsSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, join, relative, resolve } from "node:path";
import {
	dirSize,
	formatBytes,
	makeWorkDir,
	placeSkill,
	readCatalog,
	resolveSource,
	shortText,
	targetDir,
	upsertEntries,
	type Catalog,
	type CatalogEntry,
	type InstallScope,
	type InstalledSkill,
} from "./lib.ts";
import { disposeWorkDir, fetchSkill } from "./fetch.ts";
import { ProgressView } from "./progress.ts";
import { type ChangeTracker, type Ctx, type InstallOptions } from "./types.ts";

const SKILL_NAME_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** A plausible name for a src, used only to prefer the matching skill in a bundle. */
function sourceHintName(src: string): string {
	const clean = src.split("?")[0].replace(/\/+$/, "").replace(/\.git$/i, "");
	let base = basename(clean) || "skill";
	// A single-file source is named SKILL.md; the directory that holds it is the
	// better guess at the skill name.
	if (base.toLowerCase() === "skill.md") {
		const parent = clean.slice(0, clean.length - base.length).replace(/\/+$/, "");
		base = basename(parent) || "skill";
	}
	return base.replace(/\.(tar\.gz|tgz|tar\.bz2|tar\.xz|zip|md)$/i, "");
}

/** The name to install a fetched skill under, or undefined when it cannot be derived. */
function importedSkillName(
	skill: { dir: string; declaredName?: string },
	requested: string | undefined,
	src: string,
): string | undefined {
	if (requested) return requested;
	if (skill.declaredName) return skill.declaredName;
	const dirName = basename(skill.dir);
	if (dirName !== "single") return dirName;
	return sourceHintName(src);
}

interface ImportOptions extends InstallOptions {
	/** Also write a catalog entry for each installed skill. */
	register?: boolean;
}


/** First `limit` relative file paths under a directory, plus the total count. */
function collectTree(dir: string, limit = 12): { files: string[]; total: number } {
	const files: string[] = [];
	const walk = (current: string) => {
		let entries: string[] = [];
		try {
			entries = readdirSync(current).sort();
		} catch {
			return;
		}
		for (const entry of entries) {
			const full = join(current, entry);
			let isDir = false;
			try {
				isDir = statSync(full).isDirectory();
			} catch {
				continue;
			}
			if (isDir) walk(full);
			else files.push(relative(dir, full));
		}
	};
	walk(dir);
	return { files: files.slice(0, limit), total: files.length };
}

/** Read-only summary of what an install would place, used by --dry-run. */
function previewLines(
	cwd: string,
	skillName: string,
	skill: { dir: string; declaredName?: string; description?: string },
	scope: InstallScope,
	entry: CatalogEntry,
	prefix = "",
): string[] {
	const target = targetDir(cwd, skillName, scope);
	const occupied = existsSync(target);
	const tree = collectTree(skill.dir);
	const declared =
		skill.declaredName && skill.declaredName !== skillName
			? `${skill.declaredName}（与目录名不同，Pi 会用这个名字）`
			: skill.declaredName ?? "(none)";
	const lines = [
		`${prefix}▸ ${skillName}: 预检（不写入磁盘）`,
		`${prefix}  target: ${target}${occupied ? "（已存在，实际安装需要 --force）" : "（新建）"}`,
		`${prefix}  size: ${formatBytes(dirSize(skill.dir))} · files: ${tree.total}`,
		`${prefix}  declared: ${declared}`,
		`${prefix}  requires: ${entry.requires && entry.requires.length > 0 ? entry.requires.join(", ") : "(none)"}`,
		`${prefix}  description: ${shortText(skill.description || entry.description || "(none)", 120)}`,
		`${prefix}  tree:`,
		...tree.files.map((file) => `${prefix}    ${file}`),
	];
	if (tree.total > tree.files.length) lines.push(`${prefix}    … +${tree.total - tree.files.length} files`);
	return lines;
}

interface DependencyPlan {
	/** Catalog dependencies not installed and not requested. */
	install: string[];
	/** Dependencies with no catalog entry, so they cannot be fetched. */
	unknown: string[];
	/** Dependencies that are downloaded but currently disabled. */
	disabled: string[];
}

/**
 * Transitive missing dependencies for a batch.
 *
 * A dependency counts as satisfied when a live copy exists in either scope.
 * One that is disabled is reported separately: enabling it is the fix, not
 * downloading a second copy.
 */
export function planDependencies(
	catalog: Catalog,
	requested: string[],
	installed: InstalledSkill[],
): DependencyPlan {
	const satisfied = new Set(
		installed.filter((copy) => !copy.broken && !copy.disabled).map((copy) => copy.name),
	);
	const inBatch = new Set(requested);
	const plan: DependencyPlan = { install: [], unknown: [], disabled: [] };
	const visited = new Set<string>();

	const visit = (name: string) => {
		const entry = catalog[name];
		if (!entry?.requires) return;
		for (const dep of entry.requires) {
			if (inBatch.has(dep) || plan.install.includes(dep) || satisfied.has(dep)) continue;
			if (!catalog[dep]) {
				if (!plan.unknown.includes(dep)) plan.unknown.push(dep);
				continue;
			}
			if (installed.some((copy) => copy.name === dep && copy.disabled && !copy.broken)) {
				if (!plan.disabled.includes(dep)) plan.disabled.push(dep);
				continue;
			}
			if (visited.has(dep)) continue;
			visited.add(dep);
			plan.install.push(dep);
			visit(dep);
		}
	};

	for (const name of requested) visit(name);
	return plan;
}

async function installOne(
	ctx: Ctx,
	catalog: Catalog,
	name: string,
	scope: InstallScope,
	force: boolean,
	changes: ChangeTracker,
	progress?: ProgressView,
	options: InstallOptions = {},
): Promise<string[]> {
	const entry = catalog[name];
	if (!entry) {
		return [`✗ ${name}: not in catalog. Add it with /skills catalog add ${name} <src> "<description>"`];
	}

	const workDir = makeWorkDir();
	try {
		const fetched = await fetchSkill(entry.src, name, workDir, ctx.signal, (event) =>
			progress?.update(event),
		);
		const skills = fetched.skills ?? [];
		if (!fetched.ok || skills.length === 0) {
			return [`✗ ${name}: ${fetched.reason ?? "fetch failed"}`];
		}

		progress?.update({ phase: "安装", percent: 100 });
		const lines: string[] = [];
		// Both layers can notice the same naming problem; show each note once.
		const seen = new Set<string>();
		const note = (w: string) => {
			if (seen.has(w)) return;
			seen.add(w);
			lines.push(`  note: ${w}`);
		};

		// A src can bundle several skills. Install each under its own name: the
		// catalog entry names the bundle, not the individual skill inside it.
		const isBundle = skills.length > 1;
		if (isBundle) {
			lines.push(`▸ ${name}: bundle of ${skills.length} skills`);
		}

		for (const skill of skills) {
			const skillName = isBundle ? (skill.declaredName ?? basename(skill.dir)) : name;
			if (options.preview) {
				lines.push(...previewLines(ctx.cwd, skillName, skill, scope, entry, isBundle ? "  " : ""));
				continue;
			}
			const placed = placeSkill(
				skill.dir,
				ctx.cwd,
				skillName,
				scope,
				force,
				entry.src,
				skill.version ?? fetched.version,
			);
			if (!placed.ok) {
				lines.push(`✗ ${skillName}: ${placed.reason}`);
				continue;
			}
			changes.count += 1;
			const prefix = isBundle ? "  " : "";
			lines.push(`${prefix}✓ ${skillName}: installed to ${placed.path}`);
			if (!isBundle && skill.declaredName && skill.declaredName !== name) {
				note(`src skill is named "${skill.declaredName}" but the catalog entry is "${name}"`);
			}
			for (const w of placed.warnings) note(w);
		}

		for (const w of fetched.warnings) {
			if (isBundle && w.startsWith("src provides")) continue; // already summarised above
			note(w);
		}
		return lines;
	} finally {
		disposeWorkDir(workDir);
	}
}

/** Install one name after another, moving a single progress bar between them. */
export async function installMany(
	ctx: Ctx,
	catalog: Catalog,
	names: string[],
	scope: InstallScope,
	force: boolean,
	changes: ChangeTracker,
	progress?: ProgressView,
	options: InstallOptions = {},
): Promise<string[]> {
	const lines: string[] = [];
	try {
		for (const [index, name] of names.entries()) {
			progress?.begin(`(${index + 1}/${names.length})`, name);
			lines.push(...(await installOne(ctx, catalog, name, scope, force, changes, progress, options)));
		}
	} finally {
		progress?.stop();
	}
	return lines;
}

export async function cmdAdd(
	ctx: Ctx,
	catalog: Catalog,
	names: string[],
	scope: InstallScope,
	force: boolean,
	changes: ChangeTracker,
	installed: InstalledSkill[],
	options: InstallOptions = {},
): Promise<string> {
	if (names.length === 0) return "Usage: /skills add <name> [name...] [--global] [--force] [--dry-run] [--with-deps]";

	// Resolve dependencies before downloading: with --with-deps they join the
	// batch in front of the requested names, so they land first.
	const deps = planDependencies(catalog, names, installed);
	const toInstall = options.withDeps && deps.install.length > 0 ? [...deps.install, ...names] : names;

	const notes: string[] = [];
	if (deps.install.length > 0) {
		notes.push(
			options.withDeps
				? `  note: 依赖一并安装：${deps.install.join(", ")}`
				: `  note: 缺少依赖：${deps.install.join(", ")}（用 --with-deps 一并安装）`,
		);
	}
	if (deps.unknown.length > 0) notes.push(`  note: 依赖不在目录中：${deps.unknown.join(", ")}`);
	if (deps.disabled.length > 0) {
		notes.push(`  note: 依赖已停用：${deps.disabled.join(", ")}（用 /skills enable 恢复）`);
	}

	const progress = new ProgressView(ctx.ui, ctx.hasUI);
	const lines = await installMany(ctx, catalog, toInstall, scope, force, changes, progress, options);
	return [...(notes.length > 0 ? [...notes, ""] : []), ...lines].join("\n");
}

/**
 * Install a skill that is not in the catalog.
 *
 * The source can be anything `fetchSkill` understands: a local directory, a
 * local tarball, a git URL, a tarball/zip URL, or a single SKILL.md. Nothing
 * is written to skills.json: this is a one-off, and the marker records the
 * given src so `/skills info` still explains where the copy came from.
 */
export async function cmdImport(
	ctx: Ctx,
	src: string | undefined,
	requested: string | undefined,
	scope: InstallScope,
	force: boolean,
	changes: ChangeTracker,
	options: ImportOptions = {},
): Promise<string> {
	const usage =
		"Usage: /skills import <path|url> [name] [--global] [--force] [--dry-run] [--catalog]";
	if (!src) return usage;
	if (requested && !SKILL_NAME_RE.test(requested)) {
		return `✗ ${requested}: skill names must be lowercase a-z, 0-9 and hyphens, with no leading, trailing or doubled hyphens`;
	}

	// A local source is recorded as an absolute path, so the entry keeps working
	// from any working directory on this machine.
	const source = resolveSource(src);
	const catalogSrc =
		source.kind === "local" || source.kind === "file" ? source.location : src;

	const workDir = makeWorkDir();
	const progress = new ProgressView(ctx.ui, ctx.hasUI);
	progress.begin("", requested ?? sourceHintName(src));

	try {
		const hint = requested ?? sourceHintName(src);
		const fetched = await fetchSkill(src, hint, workDir, ctx.signal, (event) =>
			progress.update(event),
		);
		const fetchedSkills = fetched.skills ?? [];
		if (!fetched.ok || fetchedSkills.length === 0) {
			return `✗ import ${src}: ${fetched.reason ?? "fetch failed"}`;
		}

		// An explicit name selects one skill out of a bundle; without one, every
		// skill the src provides is installed under its declared or directory name.
		let candidates = fetchedSkills;
		// With one skill, an explicit name is a destination rename; with several,
		// it selects which skill of the bundle to install.
		if (requested && candidates.length > 1) {
			const matching = candidates.filter(
				(skill) => (skill.declaredName ?? basename(skill.dir)) === requested || basename(skill.dir) === requested,
			);
			if (matching.length === 0) {
				const available = candidates
					.map((skill) => skill.declaredName ?? basename(skill.dir))
					.join(", ");
				return [
					`✗ ${requested}: not provided by ${src}`,
					`  available: ${available || "(none)"}`,
				].join("\n");
			}
			candidates = [matching[0]];
		}

		const notes: string[] = [];
		const registrations: Array<{ name: string; description: string }> = [];
		if (options.preview && options.register) notes.push("dry-run：catalog 不会写入");
		if (!requested && fetchedSkills.length > 1) {
			notes.push(`▸ ${src}: bundle of ${fetchedSkills.length} skills`);
		}
		for (const warning of fetched.warnings) {
			if (!requested && fetchedSkills.length > 1 && warning.startsWith("src provides")) continue;
			notes.push(warning);
		}

		const body: string[] = [];
		for (const skill of candidates) {
			const name = importedSkillName(skill, requested, src);
			if (!name || !SKILL_NAME_RE.test(name)) {
				body.push(`✗ ${name ?? basename(skill.dir)}: 无法推导合法技能名，请显式指定 name`);
				continue;
			}
			const target = targetDir(ctx.cwd, name, scope);

			// Importing the very directory that is the destination would delete the
			// source when --force replaces it, so that case is refused outright.
			if (existsSync(src)) {
				try {
					const samePath = resolve(src) === resolve(target);
					const sameReal = existsSync(target) && realpathSync(src) === realpathSync(target);
					if (samePath || sameReal) {
						body.push(`✗ ${name}: 源目录就是安装目标 ${target}，未做复制`);
						continue;
					}
				} catch {
					/* cannot resolve; placeSkill's own checks still apply */
				}
			}

			if (options.preview) {
				body.push(
					...previewLines(ctx.cwd, name, skill, scope, {
						src,
						description: skill.description ?? "",
					}),
				);
				continue;
			}

			const placed = placeSkill(
				skill.dir,
				ctx.cwd,
				name,
				scope,
				force,
				src,
				skill.version ?? fetched.version,
			);
			if (!placed.ok) {
				body.push(`✗ ${name}: ${placed.reason}`);
				continue;
			}
			changes.count += 1;
			body.push(`✓ ${name}: imported to ${placed.path}`);
			registrations.push({ name, description: skill.description ?? "" });
			if (skill.declaredName && skill.declaredName !== name) {
				notes.push(`src skill is named "${skill.declaredName}" but was installed as "${name}"`);
			}
			for (const warning of placed.warnings) notes.push(warning);
		}

		if (!options.preview && options.register && registrations.length > 0) {
			// Merged one entry at a time: a name already in the catalog is only
			// replaced with --force, which is the same consent that replaced the
			// installed copy.
			const existing = readCatalog();
			const fresh: Catalog = {};
			const written: string[] = [];
			const skipped: string[] = [];
			for (const { name, description } of registrations) {
				if (existing[name] && !force) {
					skipped.push(name);
					continue;
				}
				fresh[name] = { src: catalogSrc, description };
				written.push(name);
			}
			if (written.length > 0) {
				upsertEntries(fresh);
				body.push(`✓ catalog: 已写入 ${written.join(", ")}`);
			}
			if (skipped.length > 0) notes.push(`catalog 已有 ${skipped.join(", ")}，未覆盖（用 --force）`);
		}

		return [...(notes.length > 0 ? [...notes, ""] : []), ...body].join("\n");
	} finally {
		progress.stop();
		disposeWorkDir(workDir);
	}
}

/**
 * Remove copies by explicit scope.
 *
 * Without a scope flag every live copy is removed, project and global. The old
 * behaviour silently removed only the project copy while the global one kept
 * loading, which looked like a failed delete.
 */
