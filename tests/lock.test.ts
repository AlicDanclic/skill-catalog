import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const base = mkdtempSync(join(tmpdir(), "sc-lock-"));
process.env.PI_CODING_AGENT_DIR = join(base, "agent");
const lock = await import("../lock.ts");

let pass = 0;
const check = (label: string, cond: boolean, extra = "") => {
	if (!cond) throw new Error(`FAIL ${label} ${extra}`);
	pass++;
	console.log(`ok  ${label}`);
};

const first = await lock.acquireLock(100);
check("first acquire", first.ok, JSON.stringify(first));
if (!first.ok) process.exit(1);

const second = await lock.acquireLock(100);
check("second acquire refused", !second.ok, JSON.stringify(second));
if (!second.ok) console.log("  reason:", second.reason);

first.release();
const third = await lock.acquireLock(100);
check("acquire after release", third.ok, JSON.stringify(third));
if (third.ok) third.release();

// A stale lock from a crashed session is removed instead of blocking forever.
const path = join(base, "agent", ".skill-catalog.lock");
mkdirSync(path, { recursive: true });
writeFileSync(join(path, "owner"), "pid=999999 at=old\n");
const old = new Date(Date.now() - 11 * 60_000);
utimesSync(path, old, old);
const stale = await lock.acquireLock(100);
check("stale lock reclaimed", stale.ok, JSON.stringify(stale));
if (stale.ok) stale.release();

check("no lock left behind", !existsSync(path));

rmSync(base, { recursive: true, force: true });
console.log(`\n${pass} checks passed`);
