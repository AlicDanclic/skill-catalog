/**
 * Live install progress, rendered as a widget above the editor.
 *
 * A widget is used instead of footer status because a download deserves more
 * than a few clipped characters, and it is cleared the moment the batch ends so
 * it cannot outlive its command.
 */

import type { FetchProgress } from "./fetch.ts";
import type { CtxUI } from "./types.ts";

export const PROGRESS_WIDGET = "skill-catalog-progress";

/** A bar cell count that stays readable in a narrow terminal. */
const BAR_WIDTH = 20;

/**
 * Draw a determinate bar when the total is known, and a sliding window when it
 * is not, so phases like "解压" still look alive rather than frozen at 0%.
 */
export function renderBar(percent: number | undefined, animateMs: number, width = BAR_WIDTH): string {
	if (percent === undefined) {
		const span = 5;
		const cycle = width + span;
		const start = (Math.floor(animateMs / 180) % cycle) - span;
		let bar = "";
		for (let i = 0; i < width; i++) bar += i >= start && i < start + span ? "▓" : "░";
		return bar;
	}
	const filled = Math.max(0, Math.min(width, Math.round((percent / 100) * width)));
	return `${"█".repeat(filled)}${"░".repeat(width - filled)}`;
}

export class ProgressView {
	private timer: ReturnType<typeof setInterval> | undefined;
	private step = "";
	private label = "";
	private phase = "准备";
	private percent: number | undefined;
	private detail = "";
	private startedAt = 0;
	private lastPaint = 0;
	private ui: CtxUI;
	private enabled: boolean;

	constructor(ui: CtxUI, enabled: boolean) {
		this.ui = ui;
		this.enabled = enabled;
	}

	begin(step: string, label: string): void {
		this.step = step;
		this.label = label;
		this.phase = "准备";
		this.percent = undefined;
		this.detail = "";
		this.startedAt = Date.now();
		this.startTimer();
		this.paint(true);
	}

	update(event: FetchProgress): void {
		// A new phase without a number means the total is unknown again (for
		// example download at 100% followed by extraction): drop the stale bar.
		if (event.phase && event.phase !== this.phase) {
			this.phase = event.phase;
			if (event.percent === undefined) this.percent = undefined;
		}
		if (event.percent !== undefined) this.percent = event.percent;
		if (event.detail) this.detail = event.detail;
		this.paint();
	}

	stop(): void {
		if (this.timer) clearInterval(this.timer);
		this.timer = undefined;
		if (this.enabled) this.ui.setWidget(PROGRESS_WIDGET, undefined);
	}

	private startTimer(): void {
		if (!this.enabled || this.timer) return;
		this.timer = setInterval(() => this.paint(), 300);
		// An unref'd timer must not keep a headless session alive.
		this.timer.unref?.();
	}

	private paint(force = false): void {
		if (!this.enabled) return;
		// git can emit hundreds of updates per second; the widget only needs a
		// readable refresh rate, and the 300ms ticker covers skipped frames.
		const now = Date.now();
		if (!force && now - this.lastPaint < 80) return;
		this.lastPaint = now;
		const elapsed = `${((Date.now() - this.startedAt) / 1000).toFixed(1)}s`;
		const percent = this.percent === undefined ? "" : `${Math.round(this.percent)}%`;
		const head = [`▸`, this.step, this.label, this.phase].filter(Boolean).join(" ");
		const bar = [renderBar(this.percent, Date.now() - this.startedAt), percent, this.detail, elapsed]
			.filter(Boolean)
			.join("  ");
		this.ui.setWidget(PROGRESS_WIDGET, [head, `  ${bar}`]);
	}
}
