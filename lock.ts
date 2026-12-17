/**
 * A single mutation lock for this agent dir.
 *
 * Two Pi sessions can install into the same project or global skills dir at the
 * same time; the lock keeps one command's staging/rename sequence from landing
 * in the middle of another. It is a directory (atomic mkdir), with a stale
 * timeout so a crashed session does not block forever.
 */

import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { agentDir } from "./lib.ts";

const STALE_MS = 10 * 60_000;

export type LockResult =
	| { ok: true; release: () => void }
	| { ok: false; reason: string };

function lockPath(): string {
	return join(agentDir(), ".skill-catalog.lock");
}

function holder(path: string): string {
	try {
		return readFileSync(join(path, "owner"), "utf-8").trim();
	} catch {
		return "unknown";
	}
}

/**
 * Try to take the lock, waiting up to `timeoutMs`.
 * A lock older than ten minutes is treated as stale and removed once.
 */
export async function acquireLock(timeoutMs = 5000): Promise<LockResult> {
	const path = lockPath();
	mkdirSync(agentDir(), { recursive: true });
	const deadline = Date.now() + timeoutMs;

	while (true) {
		try {
			mkdirSync(path, { recursive: false });
			try {
				writeFileSync(join(path, "owner"), `pid=${process.pid} at=${new Date().toISOString()}\n`, "utf-8");
			} catch {
				/* the lock still works without an owner note */
			}
			let released = false;
			return {
				ok: true,
				release: () => {
					if (released) return;
					released = true;
					rmSync(path, { recursive: true, force: true });
				},
			};
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
				return { ok: false, reason: `cannot create lock ${path}: ${String(error)}` };
			}
		}

		let stale = false;
		try {
			stale = Date.now() - statSync(path).mtimeMs > STALE_MS;
		} catch {
			// The holder released it between mkdir and stat; retry immediately.
			continue;
		}
		if (stale) {
			rmSync(path, { recursive: true, force: true });
			continue;
		}
		if (Date.now() >= deadline) {
			return {
				ok: false,
				reason: `another skill-catalog command is running (${holder(path)})`,
			};
		}
		await delay(100);
	}
}
