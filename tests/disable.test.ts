import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const base = mkdtempSync(join(tmpdir(), "sc-disable-"));
process.env.PI_CODING_AGENT_DIR = join(base, "agent");
const lib = await import("../lib.ts");

const cwd = join(base, "proj");
mkdirSync(join(cwd, ".pi", "skills"), { recursive: true });

const src = join(base, "src", "demo");
mkdirSync(src, { recursive: true });
writeFileSync(join(src, "SKILL.md"), "---\nname: demo\ndescription: d\n---\nbody\n");

let pass = 0;
const check = (label: string, cond: boolean, extra = "") => {
	if (!cond) throw new Error(`FAIL ${label} ${extra}`);
	pass++;
	console.log(`ok  ${label}`);
};

const placed = lib.placeSkill(src, cwd, "demo", "project");
check("install", placed.ok, placed.reason ?? "");
const container = join(cwd, ".pi", "skills");
check(
	"install leaves no staging dirs",
	!readdirSync(container).some((entry) => entry.startsWith(".skill-catalog-")),
	String(readdirSync(container)),
);

// replacing a managed copy is also staged: no temp or backup leftovers
const replaced = lib.placeSkill(src, cwd, "demo", "project", true);
check("force replace", replaced.ok, replaced.reason ?? "");
check(
	"replace leaves no staging dirs",
	!readdirSync(container).some((entry) => entry.startsWith(".skill-catalog-")),
	String(readdirSync(container)),
);
const dest = join(cwd, ".pi", "skills", "demo");
const off = join(cwd, ".pi", "skills-disabled", "demo");

// disable / enable project copy
const d1 = lib.disableSkill(cwd, "demo", "project");
check("disable ok", d1.ok && !existsSync(dest) && existsSync(join(off, "SKILL.md")), JSON.stringify(d1));
check("marker survives disable", lib.isManagedSkill(off));
check("scan flags disabled", lib.scanInstalled(cwd).some((s) => s.name === "demo" && s.disabled));

const e1 = lib.enableSkill(cwd, "demo", "project");
check("enable ok", e1.ok && existsSync(join(dest, "SKILL.md")) && !existsSync(off), JSON.stringify(e1));
check("scan clears disabled", lib.scanInstalled(cwd).some((s) => s.name === "demo" && !s.disabled));

// missing copy messages
check("disable missing", !lib.disableSkill(cwd, "nope", "project").ok);
check("enable missing", !lib.enableSkill(cwd, "nope", "project").ok);

// enable refuses when a live copy of the same name exists
lib.disableSkill(cwd, "demo", "project");
const r = lib.placeSkill(src, cwd, "demo", "project");
check("reinstall while disabled", r.ok);
const e2 = lib.enableSkill(cwd, "demo", "project");
check("enable refuses occupied target", !e2.ok && /already exists/.test(e2.reason ?? ""), e2.reason ?? "");
check("disabled copy still on disk", existsSync(join(off, "SKILL.md")));

// global scope is independent
const cwd2 = join(base, "proj2");
mkdirSync(join(cwd2, ".pi", "skills"), { recursive: true });
const g = lib.placeSkill(src, cwd2, "demo", "global");
check("global install", g.ok);
const d2 = lib.disableSkill(cwd2, "demo", "global");
check("global disable", d2.ok && !existsSync(join(base, "agent", "skills", "demo")), JSON.stringify(d2));
check("global disabled path", existsSync(join(base, "agent", "skills-disabled", "demo", "SKILL.md")));

// unmanaged real directory needs --force
const hand = join(cwd, ".pi", "skills", "handmade");
mkdirSync(hand, { recursive: true });
writeFileSync(join(hand, "SKILL.md"), "---\nname: handmade\n---\n");
const d3 = lib.disableSkill(cwd, "handmade", "project");
check("unmanaged disable refused", !d3.ok && /--force/.test(d3.reason ?? ""), d3.reason ?? "");
const d4 = lib.disableSkill(cwd, "handmade", "project", true);
check("unmanaged disable with force", d4.ok && !existsSync(hand));

// legacy dangling link can be disabled (it is a link, not a real dir)
const dangling = join(cwd, ".pi", "skills", "dangling");
symlinkSync(join(base, "missing"), dangling);
const d5 = lib.disableSkill(cwd, "dangling", "project");
check("dangling link disables", d5.ok && !existsSync(dangling) && lstatSync(join(cwd, ".pi", "skills-disabled", "dangling")).isSymbolicLink(), JSON.stringify(d5));

rmSync(base, { recursive: true, force: true });
console.log(`\n${pass} checks passed`);
