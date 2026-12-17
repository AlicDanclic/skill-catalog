/**
 * Multi-select list for the skill catalog.
 *
 * A plain `ui.select()` can only return one row per dialog, which forces one
 * install or one deletion per command. This component keeps a selection set
 * over the whole list and decides what the selection means from the rows:
 *
 *   not installed -> install as a batch
 *   installed     -> delete as a batch
 *   disabled      -> re-enable
 *   mixed         -> all of the above, in one command, with a single reload
 *
 * Row markers:
 *   ○  selected        ＋  not installed        √  installed        ‖  disabled
 *
 * The list can be filtered in place (`/`) and re-sorted (`s`), so the catalog
 * stays usable when it grows past one screen.
 */

import { Key, matchesKey, truncateToWidth } from "@earendil-works/pi-tui";

/** Minimal shapes so this module does not depend on the host's theme types. */
export interface ThemeLike {
	fg(color: string, text: string): string;
}

export interface TuiLike {
	requestRender(): void;
}

export interface BrowseRow {
	name: string;
	description: string;
	/** True when a usable copy is loaded from either scope. */
	installed: boolean;
	/** True when the only copy sits in a disabled dir. */
	disabled: boolean;
	/** True when the only copy is a broken link. */
	brokenOnly: boolean;
	/** "proj" / "glob" / "proj+glob!" / "proj+off!" / "停用" / "断链" / "未安装". */
	state: string;
	/** Frontmatter name when it differs from the catalog name. */
	mismatch?: string;
	/** False for installed-but-uncatalogued rows: nothing to download. */
	installable: boolean;
}

export interface BrowseResult {
	/** Catalog names selected for install, in list order. */
	install: string[];
	/** Names selected for deletion, in list order. */
	remove: string[];
	/** Names selected for re-enabling, in list order. */
	enable: string[];
	/** Names selected to disable (the `d` key), in list order. */
	disable: string[];
	cancelled: boolean;
}

const MAX_VISIBLE = 12;
const SORTS = ["名称", "未装优先", "已装优先"] as const;

/**
 * Build the interactive component. Kept separate from `ctx.ui.custom()` so the
 * render and key handling are unit-testable with a fake tui/theme.
 */
export function createCatalogList(
	rows: BrowseRow[],
	theme: ThemeLike,
	tui: TuiLike,
	done: (result: BrowseResult) => void,
) {
	let cursor = 0;
	let offset = 0;
	let message = "";
	let filter = "";
	let filterMode = false;
	let sortIndex = 0;
	const selected = new Set<string>();

	/** Rows that can be acted on at all: downloadable, installed, or disabled. */
	const actionable = (row: BrowseRow) => row.installable || row.installed || row.disabled;

	function rank(row: BrowseRow): number {
		if (row.installed) return 1;
		if (row.disabled) return 2;
		return 0;
	}

	function visibleRows(): BrowseRow[] {
		const needle = filter.trim().toLowerCase();
		const filtered = needle
			? rows.filter(
					(row) =>
						row.name.toLowerCase().includes(needle) ||
						row.description.toLowerCase().includes(needle),
				)
			: [...rows];
		const sort = SORTS[sortIndex];
		if (sort === "未装优先") filtered.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
		else if (sort === "已装优先")
			filtered.sort((a, b) => rank(b) - rank(a) || a.name.localeCompare(b.name));
		else filtered.sort((a, b) => a.name.localeCompare(b.name));
		return filtered;
	}

	function refresh() {
		tui.requestRender();
	}

	function clamp() {
		const list = visibleRows();
		cursor = Math.max(0, Math.min(list.length - 1, cursor));
		if (list.length <= MAX_VISIBLE) {
			offset = 0;
			return;
		}
		if (cursor < offset) offset = cursor;
		if (cursor >= offset + MAX_VISIBLE) offset = cursor - MAX_VISIBLE + 1;
		const maxOffset = list.length - MAX_VISIBLE;
		if (offset > maxOffset) offset = maxOffset;
		if (offset < 0) offset = 0;
	}

	function move(delta: number) {
		const list = visibleRows();
		cursor = Math.max(0, Math.min(list.length - 1, cursor + delta));
		message = "";
		clamp();
		refresh();
	}

	function toggle() {
		const row = visibleRows()[cursor];
		if (!row) return;
		if (!actionable(row)) {
			message = `${row.name} 不在目录中且未安装，没有可执行的动作`;
			refresh();
			return;
		}
		if (selected.has(row.name)) selected.delete(row.name);
		else selected.add(row.name);
		message = "";
		refresh();
	}

	function toggleAll() {
		const available = visibleRows().filter(actionable);
		const allSelected = available.length > 0 && available.every((row) => selected.has(row.name));
		if (allSelected) {
			selected.clear();
			message = "已取消全选";
		} else {
			selected.clear();
			for (const row of available) selected.add(row.name);
			message = `已选中 ${selected.size} 项`;
		}
		refresh();
	}

	function setFilter(value: string) {
		filter = value;
		cursor = 0;
		offset = 0;
		clamp();
		refresh();
	}

	/** `d` disables the installed subset of the selection; uninstalled rows are ignored. */
	function disableSelected() {
		const installed = rows.filter((row) => selected.has(row.name) && row.installed);
		if (installed.length === 0) {
			message = "选中的行里没有已安装的技能可停用";
			refresh();
			return;
		}
		done({
			install: [],
			remove: [],
			enable: [],
			disable: installed.map((row) => row.name),
			cancelled: false,
		});
	}

	function submit() {
		const picked = rows.filter((row) => selected.has(row.name));
		if (picked.length === 0) {
			message = "先用空格选择技能，或按 esc 退出";
			refresh();
			return;
		}
		// Uninstalled, installed and disabled rows all keep their meaning in one
		// combined batch; the caller asks its questions, then executes once.
		done({
			install: picked.filter((row) => !row.installed && !row.disabled).map((row) => row.name),
			remove: picked.filter((row) => row.installed).map((row) => row.name),
			enable: picked.filter((row) => row.disabled).map((row) => row.name),
			disable: [],
			cancelled: false,
		});
	}

	function handleFilterInput(data: string): void {
		if (matchesKey(data, Key.escape)) {
			filterMode = false;
			setFilter("");
			return;
		}
		if (matchesKey(data, Key.enter)) {
			filterMode = false;
			refresh();
			return;
		}
		if (matchesKey(data, Key.backspace)) {
			setFilter(filter.slice(0, -1));
			return;
		}
		// Everything printable, including space, belongs to the needle.
		if (data.length > 0 && !/[\x00-\x1f\x7f]/.test(data)) setFilter(filter + data);
	}

	function handleInput(data: string): void {
		if (filterMode) {
			handleFilterInput(data);
			return;
		}
		if (matchesKey(data, Key.escape)) {
			done({ install: [], remove: [], enable: [], disable: [], cancelled: true });
			return;
		}
		if (matchesKey(data, Key.up)) return move(-1);
		if (matchesKey(data, Key.down)) return move(1);
		if (matchesKey(data, Key.pageUp)) return move(-MAX_VISIBLE);
		if (matchesKey(data, Key.pageDown)) return move(MAX_VISIBLE);
		if (matchesKey(data, Key.home)) {
			cursor = 0;
			clamp();
			refresh();
			return;
		}
		if (matchesKey(data, Key.end)) {
			cursor = visibleRows().length - 1;
			clamp();
			refresh();
			return;
		}
		if (matchesKey(data, Key.space) || data === " ") {
			toggle();
			return;
		}
		if (matchesKey(data, Key.enter)) {
			submit();
			return;
		}
		const lower = data.toLowerCase();
		if (lower === "d") {
			disableSelected();
			return;
		}
		if (lower === "/") {
			filterMode = true;
			refresh();
			return;
		}
		if (lower === "s") {
			sortIndex = (sortIndex + 1) % SORTS.length;
			message = `排序：${SORTS[sortIndex]}`;
			cursor = 0;
			clamp();
			refresh();
			return;
		}
		if (lower === "a") toggleAll();
	}

	function render(width: number): string[] {
		const renderWidth = Math.max(24, width);
		const lines: string[] = [];
		const list = visibleRows();
		const installedCount = rows.filter((row) => row.installed).length;
		const picked = rows.filter((row) => selected.has(row.name));
		const counts = [
			picked.filter((row) => !row.installed && !row.disabled).length,
			picked.filter((row) => row.installed).length,
			picked.filter((row) => row.disabled).length,
		];
		const split = [
			counts[0] > 0 ? `装 ${counts[0]}` : "",
			counts[1] > 0 ? `删 ${counts[1]}` : "",
			counts[2] > 0 ? `启 ${counts[2]}` : "",
		].filter(Boolean);
		const header = [
			theme.fg("accent", "skill-catalog"),
			theme.fg("muted", `${installedCount}/${rows.length} 已装`),
			picked.length > 0 ? theme.fg("accent", `已选 ${picked.length}（${split.join(" · ")}）`) : "",
			theme.fg("dim", `排序：${SORTS[sortIndex]}`),
		].filter(Boolean);
		lines.push(truncateToWidth(header.join("  ·  "), renderWidth));

		if (filterMode || filter.length > 0) {
			const cursorMark = filterMode ? theme.fg("accent", "▏") : "";
			lines.push(theme.fg("muted", `筛选：${filter}${cursorMark}`));
		}
		lines.push(theme.fg("accent", "─".repeat(renderWidth)));

		const nameWidth = Math.max(
			12,
			Math.min(34, Math.max(...rows.map((row) => row.name.length), 12)),
		);
		if (list.length === 0) {
			lines.push(theme.fg("warning", "  没有匹配的技能"));
		}
		const visible = list.slice(offset, offset + MAX_VISIBLE);
		for (const [index, row] of visible.entries()) {
			const position = offset + index;
			const current = position === cursor;
			const isSelected = selected.has(row.name);
			const selMark = isSelected ? theme.fg("accent", "○") : " ";
			const statusMark = row.disabled
				? theme.fg("warning", "‖")
				: row.installed
					? theme.fg("success", "√")
					: theme.fg("muted", "＋");
			const cursorMark = current ? theme.fg("accent", "›") : " ";
			const name = theme.fg(current ? "accent" : "text", row.name.padEnd(nameWidth));
			const state = row.disabled
				? theme.fg("warning", row.state)
				: row.installed
					? theme.fg("success", row.state)
					: row.brokenOnly
						? theme.fg("warning", row.state)
						: theme.fg("dim", row.state);
			const description = theme.fg("muted", row.description);
			const mismatch = row.mismatch ? theme.fg("warning", ` *→${row.mismatch}`) : "";
			lines.push(
				truncateToWidth(
					`${cursorMark} ${selMark} ${statusMark} ${name}  ${state}  ${description}${mismatch}`,
					renderWidth,
				),
			);
		}

		if (list.length > MAX_VISIBLE) {
			const first = offset + 1;
			const last = Math.min(list.length, offset + visible.length);
			lines.push(theme.fg("dim", `  显示 ${first}-${last} / ${list.length}`));
		}

		if (message) lines.push(theme.fg("warning", `  ${message}`));
		lines.push(theme.fg("accent", "─".repeat(renderWidth)));
		lines.push(
			theme.fg(
				"dim",
				filterMode
					? "  输入以筛选   enter 确认   esc 清除"
					: "  ↑↓ 移动   / 筛选   s 排序   空格 选择   a 全选   enter 执行   d 停用选中   esc 取消",
			),
		);
		return lines;
	}

	return {
		render,
		handleInput,
		invalidate: () => {
			/* render is computed fresh; nothing cached */
		},
	};
}
