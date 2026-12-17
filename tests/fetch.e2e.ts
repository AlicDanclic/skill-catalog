import { existsSync, lstatSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

if (process.env.SKIP_NETWORK) {
	console.log("skip: network disabled (SKIP_NETWORK=1)");
	process.exit(0);
}

const lib = await import("../lib.ts");
const fetchMod = await import("../fetch.ts");

let pass = 0;
const check = (label: string, cond: boolean, extra = "") => {
	if (!cond) throw new Error(`FAIL ${label} ${extra}`);
	pass++;
	console.log(`ok  ${label}`);
};

function collect() {
	const events: { phase: string; percent?: number; detail?: string }[] = [];
	return { events, onProgress: (p: any) => events.push(p) };
}

const base = mkdtempSync(join(tmpdir(), "sc-fetch-"));
process.env.PI_CODING_AGENT_DIR = join(base, "agent");

// 1. git clone streams git's own progress
{
	const work = lib.makeWorkDir();
	const { events, onProgress } = collect();
	const out = await fetchMod.fetchSkill(
		"https://github.com/QingYunA/answer-me-with-html.git",
		"answer-me-with-html",
		work,
		undefined,
		onProgress,
	);
	check("git fetch ok", out.ok && out.skills.length === 1, out.reason ?? "");
	const phases = events.map((e) => e.phase);
	check("git emits clone phase", phases.includes("克隆仓库"), phases.join(","));
	check("git emits receive phase", phases.some((p) => p.startsWith("接收")), phases.join(","));
	const percents = events.map((e) => e.percent).filter((p): p is number => typeof p === "number");
	check("git has intermediate percents", percents.some((p) => p > 0 && p < 100), percents.slice(0, 6).join(","));
	check("git reaches 100%", percents.includes(100));
	check("git reports bytes", events.some((e) => e.detail?.includes("iB") || e.detail?.includes("KiB")), "");

	const skill = out.skills[0];
	const cwd = join(base, "proj");
	const placed = lib.placeSkill(skill.dir, cwd, "answer-me-with-html", "project", false, "https://github.com/QingYunA/answer-me-with-html.git");
	check("install from fetched dir", placed.ok, placed.reason ?? "");
	const dest = join(cwd, ".pi", "skills", "answer-me-with-html");
	check("real copy", lstatSync(dest).isDirectory() && !lstatSync(dest).isSymbolicLink());
	check("marker", lib.isManagedSkill(dest));
	check("no skill-library", !existsSync(join(base, "agent", "skill-library")));
	const scan = lib.scanInstalled(cwd);
	const row = scan.find((s) => s.name === "answer-me-with-html");
	check("scan sees managed", Boolean(row) && row.managed === true);
	check("remove", lib.removeSkill(cwd, "answer-me-with-html").ok && !existsSync(dest));
	fetchMod.disposeWorkDir(work);
}

// 2. archive download reports bytes against Content-Length
{
	const work = lib.makeWorkDir();
	const { events, onProgress } = collect();
	const out = await fetchMod.fetchSkill(
		"https://github.com/QingYunA/answer-me-with-html/archive/refs/heads/main.tar.gz",
		"answer-me-with-html",
		work,
		undefined,
		onProgress,
	);
	check("archive fetch ok", out.ok && out.skills.length >= 1, out.reason ?? "");
	check("archive download phase", events.some((e) => e.phase === "下载"), events.map((e) => e.phase).join(","));
	const downloadEvents = events.filter((e) => e.phase === "下载");
	check("archive reports bytes while downloading", downloadEvents.some((e) => typeof e.detail === "string" && e.detail.length > 0), JSON.stringify(downloadEvents));
	const downloadPercents = downloadEvents.map((e) => e.percent).filter((p): p is number => typeof p === "number");
	check("archive percent when known", downloadPercents.includes(100), downloadPercents.join(","));
	check("archive extract phase", events.some((e) => e.phase === "解压"));
	fetchMod.disposeWorkDir(work);
}

rmSync(base, { recursive: true, force: true });
console.log(`\n${pass} checks passed`);
