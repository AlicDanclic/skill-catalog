/**
 * Removing, disabling and enabling installed copies.
 *
 * All filesystem mutation lives behind the managed-marker checks in lib.ts;
 * this module decides which scopes a command should touch and reports it.
 */

import {
	disableSkill,
	enableSkill,
	removeDisabledSkill,
	removeSkill,
	type InstallScope,
	type InstalledSkill,
} from "./lib.ts";
import { SCOPE_LABEL, type ChangeTracker, type Ctx } from "./types.ts";

export function cmdRemove(
	cwd: string,
	names: string[],
	scope: InstallScope | undefined,
	force: boolean,
	changes: ChangeTracker,
	installed: InstalledSkill[],
	includeDisabled = false,
): string {
	if (names.length === 0) {
		return "Usage: /skills rm <name> [name...] [--global] [--force] [--disabled]";
	}
	const lines: string[] = [];
	for (const name of names) {
		if (includeDisabled) {
			const off = installed.filter(
				(copy) => copy.name === name && copy.disabled && !copy.broken,
			);
			const offScopes = (scope ? [scope] : (["project", "global"] as InstallScope[])).filter((candidate) =>
				off.some((copy) => copy.scope === candidate),
			);
			if (offScopes.length === 0) {
				lines.push(`✗ ${name}: 没有停用副本`);
				continue;
			}
			for (const candidate of offScopes) {
				const result = removeDisabledSkill(cwd, name, candidate, force);
				if (result.ok) changes.count += 1;
				lines.push(
					result.ok
						? `✓ ${name}: removed disabled (${SCOPE_LABEL[candidate]})`
						: `✗ ${name}（${SCOPE_LABEL[candidate]}）: ${result.reason}`,
				);
			}
			continue;
		}
		const present = installed.filter((copy) => copy.name === name && !copy.disabled);
		const scopes = (scope ? [scope] : (["project", "global"] as InstallScope[])).filter((candidate) =>
			present.some((copy) => copy.scope === candidate),
		);
		if (scopes.length === 0) {
			const onlyDisabled = installed.some(
				(copy) => copy.name === name && copy.disabled && !copy.broken,
			);
			lines.push(
				onlyDisabled
					? `✗ ${name}: 只有停用副本，先 /skills enable ${name}`
					: `✗ ${name}: 未安装${scope ? `（${SCOPE_LABEL[scope]}没有副本）` : ""}`,
			);
			continue;
		}
		for (const candidate of scopes) {
			const result = removeSkill(cwd, name, candidate, force);
			if (result.ok) changes.count += 1;
			lines.push(
				result.ok
					? `✓ ${name}: removed ${result.path}`
					: `✗ ${name}（${SCOPE_LABEL[candidate]}）: ${result.reason}`,
			);
		}
	}
	return lines.join("\n");
}

/** Move copies between the scope's skills dir and its disabled dir. */
export function cmdDisabled(
	cwd: string,
	names: string[],
	action: "disable" | "enable",
	scope: InstallScope | undefined,
	force: boolean,
	changes: ChangeTracker,
	installed: InstalledSkill[],
): string {
	if (names.length === 0) {
		return `Usage: /skills ${action} <name> [name...] [--global]${action === "disable" ? " [--force]" : ""}`;
	}
	const lines: string[] = [];
	for (const name of names) {
		const candidates = installed.filter(
			(copy) =>
				copy.name === name &&
				!copy.broken &&
				(action === "disable" ? !copy.disabled : copy.disabled),
		);
		const scopes = (scope ? [scope] : (["project", "global"] as InstallScope[])).filter((candidate) =>
			candidates.some((copy) => copy.scope === candidate),
		);
		if (scopes.length === 0) {
			lines.push(`✗ ${name}: ${action === "disable" ? "未安装" : "未停用"}`);
			continue;
		}
		for (const candidate of scopes) {
			const result =
				action === "disable"
					? disableSkill(cwd, name, candidate, force)
					: enableSkill(cwd, name, candidate);
			if (result.ok) changes.count += 1;
			lines.push(
				result.ok
					? `✓ ${name}: ${action === "disable" ? "已停用" : "已启用"}（${SCOPE_LABEL[candidate]}）`
					: `✗ ${name}: ${result.reason}`,
			);
		}
	}
	return lines.join("\n");
}

interface RemovalPlan {
	live: InstalledSkill[];
	targets: InstallScope[];
	names: string[];
}

/**
 * Ask the scope question and confirm a multi-selected deletion.
 *
 * Nothing is deleted here: the questions run first so a cancelled dialog never
 * leaves half a batch behind, and the caller executes the plan together with
 * any installs from the same selection.
 */
export async function planRemoval(
	ctx: Ctx,
	installed: InstalledSkill[],
	names: string[],
): Promise<RemovalPlan | undefined> {
	const live = installed.filter(
		(item) => !item.broken && !item.disabled && names.includes(item.name),
	);
	const present = (["project", "global"] as InstallScope[]).filter((scope) =>
		live.some((item) => item.scope === scope),
	);

	let targets: InstallScope[] = present;
	if (present.length > 1) {
		const options = present.map(
			(scope) => `只删${SCOPE_LABEL[scope]}（${live.filter((item) => item.scope === scope).length} 个）`,
		);
		options.push(`两份都删（${live.length} 个）`);
		const picked = await ctx.ui.select("选中的技能在两个 scope 都有副本，删哪一份？", options);
		if (picked === undefined) return undefined;
		if (picked.startsWith("两份都删")) {
			targets = present;
		} else {
			const scope = present[present.map((s) => `只删${SCOPE_LABEL[s]}`).indexOf(picked)];
			if (scope === undefined) return undefined;
			targets = [scope];
		}
	}
	if (targets.length === 0) return undefined;

	const targetCount = targets.reduce(
		(sum, scope) => sum + live.filter((item) => item.scope === scope).length,
		0,
	);
	if (targetCount === 0) return undefined;
	const details = targets.map((scope) => {
		const list = live.filter((item) => item.scope === scope).map((item) => item.name);
		return `${SCOPE_LABEL[scope]} ${list.length} 个：${list.join("、")}`;
	});
	const confirmed = await ctx.ui.confirm(
		`删除 ${targetCount} 个已安装技能？`,
		`${details.join("\n")}\n\n只删除 /skills 装过的副本，手写目录会被拒绝。`,
	);
	if (!confirmed) return undefined;

	return { live, targets, names };
}

/** Execute a confirmed removal plan and report each outcome. */
export function applyRemoval(ctx: Ctx, plan: RemovalPlan, changes: ChangeTracker): string[] {
	const lines: string[] = [];
	for (const scope of plan.targets) {
		for (const item of plan.live.filter((entry) => entry.scope === scope)) {
			const result = removeSkill(ctx.cwd, item.name, scope);
			if (result.ok) changes.count += 1;
			lines.push(
				result.ok
					? `✓ ${item.name}: 已删除（${SCOPE_LABEL[scope]}）`
					: `✗ ${item.name}: ${result.reason}`,
			);
		}
	}
	for (const name of plan.names) {
		if (!plan.live.some((item) => item.name === name)) lines.push(`· ${name}: 没有可删除的副本`);
	}
	return lines;
}

/** Disable the live copies the selection names, in whichever scopes they have. */
export function applyDisable(
	cwd: string,
	installed: InstalledSkill[],
	names: string[],
	changes: ChangeTracker,
): string[] {
	const lines: string[] = [];
	for (const name of names) {
		const copies = installed.filter(
			(copy) => copy.name === name && !copy.disabled && !copy.broken,
		);
		if (copies.length === 0) {
			lines.push(`✗ ${name}: 没有可停用的副本`);
			continue;
		}
		for (const copy of copies) {
			const result = disableSkill(cwd, name, copy.scope);
			if (result.ok) changes.count += 1;
			lines.push(
				result.ok
					? `✓ ${name}: 已停用（${SCOPE_LABEL[copy.scope]}）`
					: `✗ ${name}: ${result.reason}`,
			);
		}
	}
	return lines;
}

/** Re-enable whatever disabled copies the selection names, in either scope. */
export function applyEnable(
	cwd: string,
	installed: InstalledSkill[],
	names: string[],
	changes: ChangeTracker,
): string[] {
	const lines: string[] = [];
	for (const name of names) {
		const copies = installed.filter(
			(copy) => copy.name === name && copy.disabled && !copy.broken,
		);
		if (copies.length === 0) {
			lines.push(`✗ ${name}: 没有停用副本`);
			continue;
		}
		for (const copy of copies) {
			const result = enableSkill(cwd, name, copy.scope);
			if (result.ok) changes.count += 1;
			lines.push(
				result.ok
					? `✓ ${name}: 已启用（${SCOPE_LABEL[copy.scope]}）`
					: `✗ ${name}: ${result.reason}`,
			);
		}
	}
	return lines;
}
