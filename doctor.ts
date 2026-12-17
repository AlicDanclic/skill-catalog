/**
 * /skills doctor: one pass over installed copies and the catalog.
 *
 * Findings are classified by how much they hurt:
 *   error   breaks loading, conflicts with Pi, or points at missing data
 *   warning managed state is unclear, name/marker disagree, or local edits exist
 *   info    version not recorded, stale description, optional dependency absent
 *
 * `--fix` only removes broken symlinks; everything else needs a human choice.
 */

import { existsSync, lstatSync, rmSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import {
	fileDigest,
	isNetworkSource,
	readInstallMarker,
	readSkillFront,
	resolveSource,
	shadowedNames,
	type Catalog,
	type InstalledSkill,
} from "./lib.ts";
import { type ChangeTracker } from "./types.ts";

export interface DoctorArgs {
	fix: boolean;
	json: boolean;
}

type Severity = "error" | "warning" | "info";

interface Finding {
	severity: Severity;
	code: string;
	name?: string;
	scope?: string;
	path?: string;
	detail: string;
	fixed?: boolean;
}

function finding(
	severity: Severity,
	code: string,
	detail: string,
	extra: Partial<Finding> = {},
): Finding {
	return { severity, code, detail, ...extra };
}

/** Collect issues; when `fix` is set, remove broken symlinks as they are found. */
export function runDoctor(
	cwd: string,
	catalog: Catalog,
	installed: InstalledSkill[],
	args: DoctorArgs,
	changes: ChangeTracker,
): string {
	const findings: Finding[] = [];
	const fixed: Finding[] = [];

	for (const copy of installed) {
		if (copy.broken) {
			let isLink = false;
			try {
				isLink = lstatSync(copy.path).isSymbolicLink();
			} catch {
				/* vanished */
			}
			const item = finding(
				"error",
				"broken-link",
				"符号链接指向的目标不存在，Pi 无法加载",
				{ name: copy.name, scope: copy.scope, path: copy.path },
			);
			if (args.fix && isLink) {
				try {
					rmSync(copy.path, { force: true });
					changes.count += 1;
					item.fixed = true;
					fixed.push(item);
					continue;
				} catch (error) {
					item.detail += `（修复失败：${String(error)}）`;
				}
			}
			findings.push(item);
			continue;
		}

		const marker = readInstallMarker(copy.path);
		if (!copy.managed) {
			findings.push(
				finding(
					"warning",
					copy.linked ? "legacy-link" : "unmanaged",
					copy.linked
						? "旧版软链；rm 可以删除，update/disable 不支持，建议重装为真实副本"
						: "目录没有 .skill-catalog.json，/skills 不会管理它（rm/update 都会拒绝）",
					{ name: copy.name, scope: copy.scope, path: copy.path },
				),
			);
		}
		if (copy.declaredName && copy.declaredName !== copy.name) {
			findings.push(
				finding(
					"warning",
					"name-mismatch",
					`SKILL.md 声明名为 "${copy.declaredName}"，Pi 会用这个名字加载`,
					{ name: copy.name, scope: copy.scope, path: copy.path },
				),
			);
		}
		if (marker && marker.name !== copy.name) {
			findings.push(
				finding(
					"error",
					"marker-name",
					`marker 记录名为 "${marker.name}"，与目录名不一致`,
					{ name: copy.name, scope: copy.scope, path: copy.path },
				),
			);
		}
		if (marker && !marker.src) {
			findings.push(
				finding("warning", "missing-src", "marker 没有记录来源，无法 update 或重新安装", {
					name: copy.name,
					scope: copy.scope,
					path: copy.path,
				}),
			);
		}
		if (marker?.digest) {
			const current = fileDigest(join(copy.path, "SKILL.md"));
			if (current && current !== marker.digest) {
				findings.push(
					finding("warning", "local-modification", "SKILL.md 与安装时不同；update 需要 --force", {
						name: copy.name,
						scope: copy.scope,
						path: copy.path,
					}),
				);
			}
		}
		if (marker && !marker.version) {
			findings.push(
				finding("info", "unversioned", "安装时未记录版本；update --force 一次即可补录", {
					name: copy.name,
					scope: copy.scope,
					path: copy.path,
				}),
			);
		}
	}

	for (const name of shadowedNames(installed, cwd)) {
		findings.push(
			finding("warning", "scope-collision", "项目与全局都有同一个名字，Pi 会报告重名", { name }),
		);
	}

	// Two live directories declaring the same skill name in one scope.
	const declared = new Map<string, InstalledSkill[]>();
	for (const copy of installed) {
		if (copy.broken || copy.disabled) continue;
		const key = `${copy.scope}:${copy.declaredName ?? copy.name}`;
		const list = declared.get(key) ?? [];
		list.push(copy);
		declared.set(key, list);
	}
	for (const list of declared.values()) {
		if (list.length <= 1) continue;
		findings.push(
			finding(
				"error",
				"duplicate-name",
				`${list.length} 个目录声明同一个名字，Pi 只会加载其中一个`,
				{ name: list[0].declaredName ?? list[0].name, scope: list[0].scope },
			),
		);
	}

	// Catalog health.
	const srcOwner = new Map<string, string[]>();
	for (const [name, entry] of Object.entries(catalog)) {
		const owners = srcOwner.get(entry.src) ?? [];
		owners.push(name);
		srcOwner.set(entry.src, owners);

		if (!isNetworkSource(entry.src)) {
			const source = resolveSource(entry.src);
			const location = isAbsolute(source.location) ? source.location : resolve(cwd, source.location);
			if (!existsSync(location)) {
				findings.push(
					finding("error", "missing-source", `本地来源不存在：${location}`, {
						name,
						path: location,
					}),
				);
			}
		}

		for (const dep of entry.requires ?? []) {
			if (!catalog[dep]) {
				findings.push(
					finding("warning", "unknown-dependency", `requires ${dep}，但 catalog 没有这个条目`, {
						name,
					}),
				);
			}
		}

		const copies = installed.filter((copy) => copy.name === name);
		const live = copies.filter((copy) => !copy.broken && !copy.disabled);
		if (live.length === 0) continue;

		for (const dep of entry.requires ?? []) {
			const liveDep = installed.some((copy) => copy.name === dep && !copy.broken && !copy.disabled);
			if (!liveDep && catalog[dep]) {
				const disabledDep = installed.some((copy) => copy.name === dep && copy.disabled && !copy.broken);
				findings.push(
					finding(
						disabledDep ? "info" : "warning",
						"missing-dependency",
						disabledDep
							? `依赖 ${dep} 已停用，启用后才能生效`
							: `依赖 ${dep} 未安装`,
						{ name },
					),
				);
			}
		}

		const front = readSkillFront(live[0].path);
		if (front?.description && entry.description && front.description !== entry.description) {
			findings.push(
				finding("info", "stale-description", "catalog 描述与已安装 SKILL.md 不一致", { name }),
			);
		}
	}

	for (const [src, names] of srcOwner) {
		if (names.length > 1) {
			findings.push(
				finding("info", "duplicate-src", `${names.length} 个条目共用同一个来源：${names.join(", ")}`, {
					path: src,
				}),
			);
		}
	}

	const counts = {
		error: findings.filter((item) => item.severity === "error").length,
		warning: findings.filter((item) => item.severity === "warning").length,
		info: findings.filter((item) => item.severity === "info").length,
	};

	if (args.json) {
		return JSON.stringify(
			{
				command: "doctor",
				ok: counts.error === 0,
				summary: counts,
				errors: findings.filter((item) => item.severity === "error"),
				warnings: findings.filter((item) => item.severity === "warning"),
				info: findings.filter((item) => item.severity === "info"),
				fixed,
			},
			null,
			2,
		);
	}

	const lines: string[] = [];
	lines.push(
		`doctor: ${counts.error} error · ${counts.warning} warning · ${counts.info} info`,
	);
	for (const item of findings) {
		lines.push(
			`${item.severity.padEnd(7)} ${item.code.padEnd(18)} ${[item.name, item.scope, item.path].filter(Boolean).join("  ")}`,
		);
		lines.push(`        ${item.detail}`);
	}
	for (const item of fixed) {
		lines.push(`fixed   ${item.code.padEnd(18)} ${[item.name, item.path].filter(Boolean).join("  ")}`);
	}
	if (findings.length === 0 && fixed.length === 0) lines.push("✓ 没有发现问题");
	if (args.fix && fixed.length === 0) lines.push("--fix 没有可自动修复的问题");
	return lines.join("\n");
}
