/**
 * Interactive multi-select browser.
 *
 * Asks every question before touching disk, then runs removals, enables and
 * installs in one batch so the command reloads exactly once at the end.
 */

import { shortText, type Catalog, type InstalledSkill, type InstallScope } from "./lib.ts";
import { createCatalogList, type BrowseResult, type BrowseRow } from "./select.ts";
import { ProgressView } from "./progress.ts";
import { buildRows, cmdList, disabledCopies, liveCopies, mismatchedName } from "./views.ts";
import { installMany, planDependencies } from "./install.ts";
import { applyDisable, applyEnable, applyRemoval, planRemoval } from "./manage.ts";
import { type ChangeTracker, type Ctx } from "./types.ts";

export async function browse(
	ctx: Ctx,
	catalog: Catalog,
	installed: InstalledSkill[],
	changes: ChangeTracker,
): Promise<string | undefined> {
	const rows = buildRows(catalog, installed);
	if (rows.length === 0) return cmdList(catalog, installed);
	// Custom components are a TUI feature; everywhere else the table plus the
	// batch `add` command remains the way in.
	if (!ctx.hasUI) return cmdList(catalog, installed);
	if (ctx.mode !== "tui") {
		return `${cmdList(catalog, installed)}\n\n多选列表只在 TUI 可用；用 /skills add|rm|disable|enable <name...> 批量操作。`;
	}

	const listRows: BrowseRow[] = rows.map((row) => {
		const live = liveCopies(row);
		const off = disabledCopies(row);
		const scopes = live.map((copy) => (copy.scope === "project" ? "proj" : "glob"));
		const declared = mismatchedName(row);
		const state =
			live.length > 0
				? `${scopes.length > 1 ? `${scopes[0]}+${scopes[1]}!` : scopes[0]}${off.length > 0 ? "+off" : ""}${declared ? " *" : ""}`
				: off.length > 0
					? "停用"
					: row.copies.length > 0
						? "断链"
						: "未安装";
		return {
			name: row.name,
			description: shortText(row.description, 64),
			installed: live.length > 0,
			disabled: live.length === 0 && off.length > 0,
			brokenOnly: live.length === 0 && off.length === 0 && row.copies.length > 0,
			state,
			mismatch: declared,
			installable: row.src !== "-",
		};
	});

	const choice = await ctx.ui.custom<BrowseResult>((tui, theme, _keybindings, done) =>
		createCatalogList(listRows, theme, tui, done),
	);

	if (!choice || choice.cancelled) return undefined;
	const install = choice.install ?? [];
	const remove = choice.remove ?? [];
	const enable = choice.enable ?? [];
	const disable = choice.disable ?? [];
	if (install.length === 0 && remove.length === 0 && enable.length === 0 && disable.length === 0)
		return undefined;

	// Ask every question before touching disk, so a cancelled dialog never
	// leaves half the batch applied.
	let target: InstallScope | undefined;
	if (install.length > 0) {
		const scope = await ctx.ui.select(`安装选中的 ${install.length} 个技能到哪？`, [
			"This project (.pi/skills/)",
			"Global, all projects (~/.pi/agent/skills/)",
		]);
		if (scope === undefined) return undefined;
		target = scope.startsWith("Global") ? "global" : "project";
	}
	const removal = remove.length > 0 ? await planRemoval(ctx, installed, remove) : undefined;
	if (remove.length > 0 && removal === undefined) return undefined;

 // Dependencies are resolved for installs only; enabling is a local move.
	const notes: string[] = [];
	let installNames = install;
	if (install.length > 0) {
		// A dependency selected for deletion in the same batch does not satisfy
		// the requirement: it will be re-checked as missing and offered again.
		const remaining = installed.filter((copy) => !remove.includes(copy.name));
		const deps = planDependencies(catalog, install, remaining);
		if (deps.install.length > 0) {
			const confirmed = await ctx.ui.confirm(
				`缺少依赖：${deps.install.join(", ")}`,
				`安装 ${install.join(", ")} 需要 ${deps.install.join(", ")}。一并安装？`,
			);
			if (confirmed) {
				installNames = [...deps.install, ...install];
				notes.push(`  note: 依赖一并安装：${deps.install.join(", ")}`);
			} else {
				notes.push(`  note: 缺少依赖：${deps.install.join(", ")}`);
			}
		}
		if (deps.unknown.length > 0) notes.push(`  note: 依赖不在目录中：${deps.unknown.join(", ")}`);
		if (deps.disabled.length > 0) {
			notes.push(`  note: 依赖已停用：${deps.disabled.join(", ")}（用 /skills enable 恢复）`);
		}
	}

	// Deletions and enables are quick, downloads are not: run the quick halves
	// first so the progress widget belongs to the installs. All report together.
	const lines: string[] = notes.length > 0 ? [...notes, ""] : [];
	if (removal) {
		lines.push(...applyRemoval(ctx, removal, changes));
	}
	if (disable.length > 0) {
		if (lines.length > notes.length) lines.push("");
		lines.push(...applyDisable(ctx.cwd, installed, disable, changes));
	}
	if (enable.length > 0) {
		if (lines.length > notes.length) lines.push("");
		lines.push(...applyEnable(ctx.cwd, installed, enable, changes));
	}
	if (install.length > 0 && target) {
		if (lines.length > notes.length) lines.push("");
		const progress = new ProgressView(ctx.ui, ctx.hasUI);
		lines.push(...(await installMany(ctx, catalog, installNames, target, false, changes, progress)));
		lines.push("");
		lines.push(`安装到 ${target === "project" ? "本项目 .pi/skills/" : "全局 ~/.pi/agent/skills/"}。`);
	}
	return lines.join("\n");
}
