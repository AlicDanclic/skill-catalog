/**
 * Shared shapes for the skill-catalog command modules.
 *
 * Kept dependency-free so progress, update, browse and the command dispatcher
 * can agree on the UI and change-tracking contract without importing each
 * other.
 */

export interface CtxUI {
	notify(message: string, level: "info" | "warning" | "error"): void;
	select(title: string, options: string[]): Promise<string | undefined>;
	confirm(title: string, message: string): Promise<boolean>;
	custom<T>(
		factory: (
			tui: { requestRender(): void },
			theme: { fg(color: string, text: string): string },
			keybindings: unknown,
			done: (result: T) => void,
		) => { render(width: number): string[]; handleInput(data: string): void; invalidate(): void },
	): Promise<T>;
	setWidget(
		key: string,
		content: string[] | undefined,
		options?: { placement?: "aboveEditor" | "belowEditor" },
	): void;
}

export interface Ctx {
	cwd: string;
	hasUI: boolean;
	/** "tui" supports custom components; other modes fall back to text output. */
	mode: string;
	ui: CtxUI;
	signal?: AbortSignal;
}

/** Counts filesystem changes so one command reloads once, at the end. */
export interface ChangeTracker {
	count: number;
}

export interface InstallOptions {
	/** Fetch and report what would be installed, but write nothing. */
	preview?: boolean;
	/** Add catalog dependencies of the requested skills to the batch. */
	withDeps?: boolean;
}

export const SCOPE_LABEL: Record<"project" | "global", string> = {
	project: "项目 .pi/skills/",
	global: "全局 ~/.pi/agent/skills/",
};
