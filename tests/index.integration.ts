import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";

const base = mkdtempSync(join(tmpdir(), "sc-int-"));
const agent = join(base, "agent");
mkdirSync(agent, { recursive: true });
process.env.PI_CODING_AGENT_DIR = agent;
// A local fixture keeps the whole suite offline and fast; git/http sources are
// covered by fetch.e2e.ts and the guarded git block below.
const fixture = join(base, "fixture", "answer-me-with-html");
mkdirSync(fixture, { recursive: true });
writeFileSync(join(fixture, "SKILL.md"), "---\nname: answer-me-with-html\ndescription: fixture skill\n---\nbody\n");
writeFileSync(join(fixture, "asset.txt"), "asset\n");
writeFileSync(
	join(agent, "skills.json"),
	JSON.stringify({
		"demo-archive": { src: fixture, description: "tarball demo" },
		"demo-two": { src: fixture, description: "second tarball demo", requires: ["demo-archive"] },
		"demo-three": { src: fixture, description: "third tarball demo" },
	}),
);

const mod = await import("../index.ts");
const commands = new Map<string, any>();
let reloads = 0;
const sent: string[] = [];
const fakePi = {
	registerCommand: (name: string, def: any) => {
		commands.set(name, def);
	},
	sendMessage: (msg: any) => sent.push(msg.content),
	exec: async () => ({ stdout: "", stderr: "", code: 0, killed: false }),
};
mod.default(fakePi as any);

let pass = 0;
const check = (label: string, cond: boolean, extra = "") => {
	if (!cond) throw new Error(`FAIL ${label} ${extra}`);
	pass++;
	console.log(`ok  ${label}`);
};

const cwd = join(base, "proj");
mkdirSync(join(cwd, ".pi", "skills"), { recursive: true });

function ctx(mode: string, widgets: Array<string[] | undefined>, customResult?: any) {
	return {
		cwd,
		hasUI: mode !== "print",
		mode,
		signal: undefined,
		reload: async () => {
			reloads += 1;
		},
		ui: {
			notify: (message: string) => sent.push(message),
			select: async () => undefined,
			custom: async (factory: any) => {
				if (customResult === "cancel") {
					const done: any = () => {};
					factory({ requestRender() {} }, { fg: (_c: string, t: string) => t }, {}, done);
					return undefined;
				}
				return customResult;
			},
			setWidget: (_key: string, content: any) => widgets.push(content),
		},
	};
}

const run = async (args: string, c: any, command = "skills") => {
	sent.length = 0;
	reloads = 0;
	await commands.get(command).handler(args, c);
	return sent.join("\n");
};

check("registers /skills", commands.has("skills"));
check("no stray skills-add command", !commands.has("skills-add"));
check("no stray skills-remove command", !commands.has("skills-remove"));

// list works headless
{
	const w: any[] = [];
	const out = await run("list", ctx("print", w));
	check("list prints catalog", out.includes("demo-archive") && out.includes("tarball demo"), out.slice(0, 80));
	check("no widget in print", w.length === 0);
	check("list does not reload", reloads === 0, String(reloads));
}

// browse without custom support falls back to the table
{
	const w: any[] = [];
	const out = await run("", ctx("rpc", w));
	check("rpc browse falls back", out.includes("demo-archive") && out.includes("TUI"), out.slice(-60));
}

// browse in tui with immediate cancel must not crash
{
	const w: any[] = [];
	const out = await run("", ctx("tui", w, "cancel"));
	check("cancel returns nothing", out === "");
}

// add downloads with a live widget and clears it afterwards
{
	const w: any[] = [];
	const out = await run("add demo-archive", ctx("tui", w));
	check("add reports success", out.includes("✓ demo-archive"), out.slice(0, 160));
	check("add auto-reloads", reloads === 1, String(reloads));
	const progressLines = w.filter((content): content is string[] => Array.isArray(content));
	check("widget received progress", progressLines.some((lines) => lines.join("").includes("░") || lines.join("").includes("█")), JSON.stringify(progressLines.slice(0, 2)));
	check("widget names the skill", progressLines.some((lines) => lines.join("").includes("demo-archive")), "");
	check("widget cleared", w[w.length - 1] === undefined);
	const dest = join(cwd, ".pi", "skills", "demo-archive");
	check("installed real dir", existsSync(join(dest, "SKILL.md")) && existsSync(join(dest, ".skill-catalog.json")));
	check("no skill-library", !existsSync(join(agent, "skill-library")));

	const dup = await run("add demo-archive", ctx("tui", w));
	check("duplicate add fails", dup.includes("already exists") || dup.includes("✗"), dup.slice(0, 200));
	check("failed add does not reload", reloads === 0, String(reloads));

	const rmOut = await run("rm demo-archive", ctx("tui", w));
	check("rm reports removal", rmOut.includes("✓ demo-archive: removed"), rmOut.slice(0, 120));
	check("rm auto-reloads", reloads === 1, String(reloads));
	check("rm removed dir", !existsSync(dest));
}

// multi-select browse installs the chosen set in one batch
{
	const cwd2 = join(base, "proj2");
	mkdirSync(join(cwd2, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = {
		cwd: cwd2,
		hasUI: true,
		mode: "tui",
		signal: undefined,
		reload: async () => {
			reloads += 1;
		},
		ui: {
			notify: (message: string) => sent.push(message),
			select: async () => "This project (.pi/skills/)",
			custom: async () => ({ install: ["demo-archive"], cancelled: false }),
			setWidget: (_key: string, content: any) => w.push(content),
		},
	};
	const out = await run("", c);
	check("browse batch installs", out.includes("✓ demo-archive"), out.slice(0, 160));
	check("browse install auto-reloads", reloads === 1, String(reloads));
	check("browse installed to project", existsSync(join(cwd2, ".pi", "skills", "demo-archive", "SKILL.md")));
	check("browse cleared widget", w[w.length - 1] === undefined);

	// x path: remove the highlighted installed copy after confirmation
	const c2 = {
		cwd: cwd2,
		hasUI: true,
		mode: "tui",
		signal: undefined,
		reload: async () => {
			reloads += 1;
		},
		ui: {
			notify: (message: string) => sent.push(message),
			select: async () => undefined,
			confirm: async () => true,
			custom: async () => ({ install: [], remove: ["demo-archive"], cancelled: false }),
			setWidget: () => {},
		},
	};
	const out2 = await run("", c2);
	check("browse removal reports result", out2.includes("✓ demo-archive: 已删除"), out2.slice(0, 120));
	check("browse removal auto-reloads", reloads === 1, String(reloads));
	check("browse removed the copy", !existsSync(join(cwd2, ".pi", "skills", "demo-archive")));
}

// multi-delete across both scopes in one confirmed batch
{
	const cwd4 = join(base, "proj4");
	const skills = join(cwd4, ".pi", "skills");
	mkdirSync(skills, { recursive: true });
	const w: any[] = [];
	const c = {
		cwd: cwd4,
		hasUI: true,
		mode: "tui",
		signal: undefined,
		reload: async () => {
			reloads += 1;
		},
		ui: {
			notify: (message: string) => sent.push(message),
			select: async () => "This project (.pi/skills/)",
			confirm: async () => true,
			custom: async () => ({ install: ["demo-archive"], remove: [], cancelled: false }),
			setWidget: (_key: string, content: any) => w.push(content),
		},
	};
	await run("", c);
	const project = join(skills, "demo-archive");
	check("both-scope setup installed", existsSync(join(project, "SKILL.md")));
	// mirror the managed copy into the global scope, marker included
	const global = join(agent, "skills", "demo-archive");
	mkdirSync(global, { recursive: true });
	for (const entry of readdirSync(project)) {
		cpSync(join(project, entry), join(global, entry), { recursive: true });
	}
	check("global copy exists", existsSync(join(global, "SKILL.md")));

	const c2 = {
		cwd: cwd4,
		hasUI: true,
		mode: "tui",
		signal: undefined,
		reload: async () => {
			reloads += 1;
		},
		ui: {
			notify: (message: string) => sent.push(message),
			select: async () => "两份都删（2 个）",
			confirm: async () => true,
			custom: async () => ({ install: [], remove: ["demo-archive"], cancelled: false }),
			setWidget: () => {},
		},
	};
	const out2 = await run("", c2);
	check("multi-delete reports both scopes", out2.includes("已删除（项目") && out2.includes("已删除（全局"), out2.slice(0, 200));
	check("multi-delete auto-reloads", reloads === 1, String(reloads));
	check("project copy gone", !existsSync(project));
	check("global copy gone", !existsSync(global));
}

// mixed selection: install and delete in one command, one reload at the end
{
	const cwd5 = join(base, "proj5");
	const skills = join(cwd5, ".pi", "skills");
	mkdirSync(skills, { recursive: true });
	const w: any[] = [];
	const c = {
		cwd: cwd5,
		hasUI: true,
		mode: "tui",
		signal: undefined,
		reload: async () => {
			reloads += 1;
		},
		ui: {
			notify: (message: string) => sent.push(message),
			select: async () => "This project (.pi/skills/)",
			confirm: async () => true,
			custom: async () => ({ install: ["demo-three"], remove: ["demo-archive"], cancelled: false }),
			setWidget: (_key: string, content: any) => w.push(content),
		},
	};
	await run("add demo-archive", c);
	check("mixed setup installed", existsSync(join(skills, "demo-archive", "SKILL.md")));

	const out = await run("", c);
	check("mixed installs the uninstalled row", existsSync(join(skills, "demo-three", "SKILL.md")), out.slice(0, 160));
	check("mixed deletes the installed row", !existsSync(join(skills, "demo-archive")));
	check("mixed reloads exactly once", reloads === 1, String(reloads));
	check("mixed report covers both", out.includes("已删除") && out.includes("✓ demo-three"), out.slice(0, 200));
}

// disable / enable commands
{
	const cwd6 = join(base, "proj6");
	const skills = join(cwd6, ".pi", "skills");
	mkdirSync(skills, { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd6;

	await run("add demo-archive", c);
	check("disable setup installed", existsSync(join(skills, "demo-archive", "SKILL.md")));

	const disc = await run("disable demo-archive", c);
	check("disable reports", disc.includes("已停用（项目"), disc.slice(0, 120));
	check("disable moved the copy", !existsSync(join(skills, "demo-archive")) && existsSync(join(cwd6, ".pi", "skills-disabled", "demo-archive", "SKILL.md")));
	check("disable auto-reloads", reloads === 1, String(reloads));

	const inst = await run("installed", c);
	check("installed shows off state", inst.includes("project/off"), inst.slice(0, 200));
	check("installed does not reload", reloads === 0, String(reloads));

	const info = await run("info demo-archive", c);
	check("info marks disabled copy", info.includes("(disabled)"), info.slice(0, 220));

	const list = await run("list", c);
	check("list shows off state", list.includes("off"), list.slice(0, 200));

	const en = await run("enable demo-archive", c);
	check("enable reports", en.includes("已启用（项目"), en.slice(0, 120));
	check("enable moved back", existsSync(join(skills, "demo-archive", "SKILL.md")) && !existsSync(join(cwd6, ".pi", "skills-disabled", "demo-archive")));
	check("enable auto-reloads", reloads === 1, String(reloads));
}

// --dry-run previews without writing
{
	const cwd7 = join(base, "proj7");
	mkdirSync(join(cwd7, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd7;

	const out = await run("add demo-archive --dry-run", c);
	check("dry-run says preview", out.includes("预检（不写入磁盘）"), out.slice(0, 160));
	check("dry-run shows target", out.includes("target:") && out.includes("新建"), out.slice(0, 200));
	check("dry-run shows size", out.includes("size:"), "");
	check("dry-run shows tree", out.includes("tree:") && out.includes("SKILL.md"), "");
	check("dry-run shows requires", out.includes("requires:"), "");
	check("dry-run wrote nothing", !existsSync(join(cwd7, ".pi", "skills", "demo-archive")));
	check("dry-run does not reload", reloads === 0, String(reloads));
}

// requires: warning without flag, dependency batch with --with-deps
{
	const cwd8 = join(base, "proj8");
	mkdirSync(join(cwd8, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd8;

	const alone = await run("add demo-two", c);
	check("dependency warning", alone.includes("缺少依赖：demo-archive"), alone.slice(0, 200));
	check("dependency not auto-installed", !existsSync(join(cwd8, ".pi", "skills", "demo-archive")));
	check("skill still installed", existsSync(join(cwd8, ".pi", "skills", "demo-two", "SKILL.md")));
}

{
	const cwd9 = join(base, "proj9");
	mkdirSync(join(cwd9, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd9;

	const out = await run("add demo-two --with-deps", c);
	check("with-deps note", out.includes("依赖一并安装：demo-archive"), out.slice(0, 200));
	check("dependency installed", existsSync(join(cwd9, ".pi", "skills", "demo-archive", "SKILL.md")));
	check("requested installed", existsSync(join(cwd9, ".pi", "skills", "demo-two", "SKILL.md")));
	check("one reload for both", reloads === 1, String(reloads));
}

// browse asks before installing a missing dependency
{
	const cwd10 = join(base, "proj10");
	mkdirSync(join(cwd10, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = {
		cwd: cwd10,
		hasUI: true,
		mode: "tui",
		signal: undefined,
		reload: async () => {
			reloads += 1;
		},
		ui: {
			notify: (message: string) => sent.push(message),
			select: async () => "This project (.pi/skills/)",
			confirm: async () => true,
			custom: async () => ({ install: ["demo-two"], remove: [], enable: [], cancelled: false }),
			setWidget: (_key: string, content: any) => w.push(content),
		},
	};
	const out = await run("", c);
	check("browse dependency prompt accepted", out.includes("依赖一并安装：demo-archive"), out.slice(0, 200));
	check("browse dependency installed", existsSync(join(cwd10, ".pi", "skills", "demo-archive", "SKILL.md")));
	check("browse target installed", existsSync(join(cwd10, ".pi", "skills", "demo-two", "SKILL.md")));
	check("browse one reload", reloads === 1, String(reloads));
}

// browse disables and re-enables rows through the list
{
	const cwd11 = join(base, "proj11");
	mkdirSync(join(cwd11, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd11;
	await run("add demo-archive", c);
	check("browse-disable setup installed", existsSync(join(cwd11, ".pi", "skills", "demo-archive", "SKILL.md")));

	const off = {
		...c,
		ui: {
			...c.ui,
			custom: async () => ({ install: [], remove: [], enable: [], disable: ["demo-archive"], cancelled: false }),
		},
	};
	const dout = await run("", off);
	check("browse disable reports", dout.includes("已停用（项目"), dout.slice(0, 120));
	check("browse disable moved the copy", existsSync(join(cwd11, ".pi", "skills-disabled", "demo-archive", "SKILL.md")));
	check("browse disable one reload", reloads === 1, String(reloads));

	const on = {
		...c,
		ui: {
			...c.ui,
			custom: async () => ({ install: [], remove: [], enable: ["demo-archive"], disable: [], cancelled: false }),
		},
	};
	const eout = await run("", on);
	check("browse enable reports", eout.includes("已启用（项目"), eout.slice(0, 120));
	check("browse enable restored", existsSync(join(cwd11, ".pi", "skills", "demo-archive", "SKILL.md")));
	check("browse enable one reload", reloads === 1, String(reloads));
}

// catalog add --requires, and info shows the requirement
{
	const w: any[] = [];
	const c = ctx("tui", w);
	const out = await run("catalog add demo-four https://example.com/x.git four --requires=demo-archive", c);
	check("catalog add stores requires", out.includes("requires: demo-archive"), out.slice(0, 200));
	check("catalog add does not reload", reloads === 0, String(reloads));
	const info = await run("info demo-four", c);
	check("info shows requires", info.includes("requires    demo-archive"), info.slice(0, 200));
	const removed = await run("catalog rm demo-four", c);
	check("catalog rm removes entry", removed.includes("removed demo-four"), removed.slice(0, 120));
	const bad = await run("catalog add demo-four https://example.com/x.git four --requires=demo-four", c);
	check("self dependency rejected", bad.includes("self-reference"), bad.slice(0, 160));
}

// manual import from a local directory, without touching the catalog
{
	const manual = join(base, "manual", "manual-skill");
	mkdirSync(manual, { recursive: true });
	writeFileSync(join(manual, "SKILL.md"), "---\nname: manual-skill\ndescription: hand made\n---\nbody\n");
	writeFileSync(join(manual, "extra.txt"), "extra\n");

	const cwd12 = join(base, "proj12");
	mkdirSync(join(cwd12, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd12;
	const catalogBefore = readFileSync(join(agent, "skills.json"), "utf-8");

	const out = await run(`import ${manual}`, c);
	check("import reports", out.includes("✓ manual-skill: imported to"), out.slice(0, 160));
	const dest = join(cwd12, ".pi", "skills", "manual-skill");
	check("import copied files", existsSync(join(dest, "SKILL.md")) && existsSync(join(dest, "extra.txt")));
	check("import marker records src", JSON.parse(readFileSync(join(dest, ".skill-catalog.json"), "utf-8")).src === manual);
	check("import does not touch catalog", readFileSync(join(agent, "skills.json"), "utf-8") === catalogBefore);
	check("import auto-reloads", reloads === 1, String(reloads));

	// rm understands the imported copy
	const rmOut = await run("rm manual-skill", c);
	check("imported copy is removable", rmOut.includes("✓ manual-skill: removed"), rmOut.slice(0, 120));
	check("import rm reloads", reloads === 1, String(reloads));
}

// explicit name, dry-run, and refusal to overwrite the source itself
{
	const manual = join(base, "manual", "manual-skill");
	const cwd13 = join(base, "proj13");
	mkdirSync(join(cwd13, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd13;

	const renamed = await run(`import ${manual} custom-name`, c);
	check("explicit import name", renamed.includes("✓ custom-name: imported to"), renamed.slice(0, 160));
	check("explicit name note", renamed.includes("installed as \"custom-name\""), renamed.slice(0, 200));
	check("explicit name dir", existsSync(join(cwd13, ".pi", "skills", "custom-name", "SKILL.md")));

	// install under its own name so the source path equals the destination
	const own = await run(`import ${manual}`, c);
	check("own-name import", own.includes("✓ manual-skill: imported to"), own.slice(0, 160));

	// importing the installed directory itself must not delete it
	const self = await run(`import ${join(cwd13, ".pi", "skills", "manual-skill")} --force`, c);
	check("self import refused", self.includes("源目录就是安装目标"), self.slice(0, 160));
	check("self import kept files", existsSync(join(cwd13, ".pi", "skills", "manual-skill", "SKILL.md")));
	check("self import no reload", reloads === 0, String(reloads));
}

// dry-run writes nothing
{
	const manual = join(base, "manual", "manual-skill");
	const cwd14 = join(base, "proj14");
	mkdirSync(join(cwd14, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd14;

	const out = await run(`import ${manual} --dry-run`, c);
	check("import dry-run preview", out.includes("预检（不写入磁盘）"), out.slice(0, 160));
	check("import dry-run no dir", !existsSync(join(cwd14, ".pi", "skills", "manual-skill")));
	check("import dry-run no reload", reloads === 0, String(reloads));
}

// a bundle installs every skill, or exactly one when a name is given
{
	const bundle = join(base, "manual", "bundle");
	for (const [dir, name] of [["one", "one-skill"], ["two", "two-skill"]] as const) {
		mkdirSync(join(bundle, dir), { recursive: true });
		writeFileSync(join(bundle, dir, "SKILL.md"), `---\nname: ${name}\ndescription: ${name}\n---\n`);
	}
	const cwd15 = join(base, "proj15");
	mkdirSync(join(cwd15, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd15;

	const out = await run(`import ${bundle}`, c);
	check("bundle note", out.includes("bundle of 2 skills"), out.slice(0, 160));
	check("bundle installed one", existsSync(join(cwd15, ".pi", "skills", "one-skill", "SKILL.md")));
	check("bundle installed two", existsSync(join(cwd15, ".pi", "skills", "two-skill", "SKILL.md")));
	check("bundle one reload", reloads === 1, String(reloads));

	const cwd16 = join(base, "proj16");
	mkdirSync(join(cwd16, ".pi", "skills"), { recursive: true });
	const w16: any[] = [];
	const c16 = ctx("tui", w16);
	c16.cwd = cwd16;
	const picked = await run(`import ${bundle} two-skill`, c16);
	check("bundle explicit selects one", picked.includes("✓ two-skill: imported to"), picked.slice(0, 160));
	check("bundle explicit skips other", !existsSync(join(cwd16, ".pi", "skills", "one-skill")));
}

// a single SKILL.md file derives its name from the containing directory
{
	const plainDir = join(base, "manual", "plain-skill");
	mkdirSync(plainDir, { recursive: true });
	writeFileSync(join(plainDir, "SKILL.md"), "# plain skill\nbody\n");
	const cwd18 = join(base, "proj18");
	mkdirSync(join(cwd18, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd18;

	const out = await run(`import ${join(plainDir, "SKILL.md")}`, c);
	check("single file import name", out.includes("✓ plain-skill: imported to"), out.slice(0, 160));
	check("single file installed", existsSync(join(cwd18, ".pi", "skills", "plain-skill", "SKILL.md")));
	check("single file warns no frontmatter", out.includes("no frontmatter"), out.slice(0, 200));
	check("single file reload", reloads === 1, String(reloads));
}

// --catalog records the imported skill in skills.json
{
	const manual = join(base, "manual", "manual-skill");
	const cwd19 = join(base, "proj19");
	mkdirSync(join(cwd19, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd19;
	const before = readFileSync(join(agent, "skills.json"), "utf-8");

	const out = await run(`import ${manual} --catalog`, c);
	check("catalog registration reports", out.includes("✓ catalog: 已写入 manual-skill"), out.slice(0, 200));
	const catalog = JSON.parse(readFileSync(join(agent, "skills.json"), "utf-8"));
	check("catalog entry written", Boolean(catalog["manual-skill"]), JSON.stringify(catalog["manual-skill"]));
	check("catalog src is absolute", catalog["manual-skill"].src === manual, catalog["manual-skill"]?.src);
	check("catalog description from frontmatter", catalog["manual-skill"].description === "hand made", "");
	check("catalog write plus install reloads once", reloads === 1, String(reloads));

	// the recorded entry is installable by name from another project
	const cwd20 = join(base, "proj20");
	mkdirSync(join(cwd20, ".pi", "skills"), { recursive: true });
	const w20: any[] = [];
	const c20 = ctx("tui", w20);
	c20.cwd = cwd20;
	const addOut = await run("add manual-skill", c20);
	check("catalog entry installs", addOut.includes("✓ manual-skill: installed to"), addOut.slice(0, 160));
	check("catalog install path", existsSync(join(cwd20, ".pi", "skills", "manual-skill", "SKILL.md")));
	check("catalog install reload", reloads === 1, String(reloads));

	// a second --catalog import without --force does not overwrite the entry
	const cwd21 = join(base, "proj21");
	mkdirSync(join(cwd21, ".pi", "skills"), { recursive: true });
	const w21: any[] = [];
	const c21 = ctx("tui", w21);
	c21.cwd = cwd21;
	const prev = catalog["manual-skill"];
	const dup = await run(`import ${manual} --catalog`, c21);
	check("duplicate entry skipped", dup.includes("catalog 已有 manual-skill，未覆盖"), dup.slice(0, 220));
	const after = JSON.parse(readFileSync(join(agent, "skills.json"), "utf-8"));
	check("catalog unchanged without force", JSON.stringify(after["manual-skill"]) === JSON.stringify(prev));

	// dry-run with --catalog writes nothing
	const cwd22 = join(base, "proj22");
	mkdirSync(join(cwd22, ".pi", "skills"), { recursive: true });
	const w22: any[] = [];
	const c22 = ctx("tui", w22);
	c22.cwd = cwd22;
	const snapshot = readFileSync(join(agent, "skills.json"), "utf-8");
	const dry = await run(`import ${manual} --catalog --dry-run`, c22);
	check("dry-run says no catalog write", dry.includes("catalog 不会写入"), dry.slice(0, 200));
	check("dry-run leaves catalog unchanged", readFileSync(join(agent, "skills.json"), "utf-8") === snapshot);
	check("dry-run leaves project empty", !existsSync(join(cwd22, ".pi", "skills", "manual-skill")));
	check("dry-run no reload", reloads === 0, String(reloads));
}

// version tracking and update against a local source
{
	const srcDir = join(base, "manual", "updatable");
	mkdirSync(srcDir, { recursive: true });
	const skillDir = join(srcDir, "updatable-skill");
	mkdirSync(skillDir, { recursive: true });
	writeFileSync(join(skillDir, "SKILL.md"), "---\nname: updatable-skill\ndescription: v1\n---\nv1 body\n");

	const cwd23 = join(base, "proj23");
	mkdirSync(join(cwd23, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd23;

	const out = await run(`import ${skillDir} --catalog`, c);
	check("update setup installed", out.includes("✓ updatable-skill"), out.slice(0, 160));
	const dest = join(cwd23, ".pi", "skills", "updatable-skill");
	const marker = JSON.parse(readFileSync(join(dest, ".skill-catalog.json"), "utf-8"));
	check("marker stores local version", marker.version?.kind === "local", JSON.stringify(marker.version));
	check("marker stores digest", typeof marker.digest === "string" && marker.digest.length === 64, String(marker.digest));

	const info = await run("info updatable-skill", c);
	check("info shows version", info.includes("version     local:"), info.slice(0, 200));

	// v2 in the source
	writeFileSync(join(skillDir, "SKILL.md"), "---\nname: updatable-skill\ndescription: v2\n---\nv2 body\n");

	const checkOut = await run("update updatable-skill --check", c);
	check("update check sees change", checkOut.includes("可更新"), checkOut.slice(0, 300));
	check("update check does not reload", reloads === 0, String(reloads));
	check("update check leaves body", readFileSync(join(dest, "SKILL.md"), "utf-8").includes("v1 body"));

	const upd = await run("update updatable-skill", c);
	check("update reports", upd.includes("已更新") || upd.includes("↑"), upd.slice(0, 240));
	check("update installed v2", readFileSync(join(dest, "SKILL.md"), "utf-8").includes("v2 body"));
	check("update refreshed marker", JSON.parse(readFileSync(join(dest, ".skill-catalog.json"), "utf-8")).version.value !== marker.version.value);
	check("update reloads once", reloads === 1, String(reloads));

	// local edit detection
	writeFileSync(join(dest, "SKILL.md"), "---\nname: updatable-skill\ndescription: edited\n---\nlocal edit\n");
	const modCheck = await run("update updatable-skill --check", c);
	check("check sees local modification", modCheck.includes("本地已修改"), modCheck.slice(0, 300));
	const modUpdate = await run("update updatable-skill", c);
	check("update refuses modified copy", modUpdate.includes("本地已修改") && !modUpdate.includes("✓"), modUpdate.slice(0, 240));
	check("modified copy kept", readFileSync(join(dest, "SKILL.md"), "utf-8").includes("local edit"));
	check("refused update does not reload", reloads === 0, String(reloads));
	const forced = await run("update updatable-skill --force", c);
	check("forced update overwrites", (forced.includes("已强制覆盖") || forced.includes("↑")) && readFileSync(join(dest, "SKILL.md"), "utf-8").includes("v2 body"), forced.slice(0, 240));
	check("forced update reloads", reloads === 1, String(reloads));

	// old marker without version: check unknown, update needs --force
	const oldMarker = JSON.parse(readFileSync(join(dest, ".skill-catalog.json"), "utf-8"));
	delete oldMarker.version;
	delete oldMarker.digest;
	writeFileSync(join(dest, ".skill-catalog.json"), JSON.stringify(oldMarker, null, 2));
	const unversioned = await run("update updatable-skill --check", c);
	check("unversioned check unknown", unversioned.includes("无法判断") && unversioned.includes("未记录"), unversioned.slice(0, 300));
	const noVersionUpdate = await run("update updatable-skill", c);
	check("unversioned update refused", noVersionUpdate.includes("未记录版本"), noVersionUpdate.slice(0, 240));
	check("unversioned no reload", reloads === 0, String(reloads));
	const migrate = await run("update updatable-skill --force", c);
	check("force migrates marker", (migrate.includes("↑") || migrate.includes("↻")) && JSON.parse(readFileSync(join(dest, ".skill-catalog.json"), "utf-8")).version?.kind === "local", migrate.slice(0, 240));
	check("migrate reloads", reloads === 1, String(reloads));
}

// update resolves the source from the marker when the skill is not in the catalog
{
	const srcDir = join(base, "manual", "uncatalogued");
	mkdirSync(srcDir, { recursive: true });
	const skillDir = join(srcDir, "uncatalogued-skill");
	mkdirSync(skillDir, { recursive: true });
	writeFileSync(join(skillDir, "SKILL.md"), "---\nname: uncatalogued-skill\ndescription: v1\n---\nv1\n");

	const cwd27 = join(base, "proj27");
	mkdirSync(join(cwd27, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd27;

	await run(`import ${skillDir}`, c);
	writeFileSync(join(skillDir, "SKILL.md"), "---\nname: uncatalogued-skill\ndescription: v2\n---\nv2\n");
	const checkOut = await run("update uncatalogued-skill --check", c);
	check("marker-source update check", checkOut.includes("可更新"), checkOut.slice(0, 260));
	const upd = await run("update uncatalogued-skill", c);
	check("marker-source update applies", readFileSync(join(cwd27, ".pi", "skills", "uncatalogued-skill", "SKILL.md"), "utf-8").includes("v2"), upd.slice(0, 220));
	check("marker-source update reloads", reloads === 1, String(reloads));
}

// /skills rm removes both scopes unless a flag narrows it
{
	const srcDir = join(base, "manual", "dual");
	mkdirSync(srcDir, { recursive: true });
	writeFileSync(join(srcDir, "SKILL.md"), "---\nname: dual-skill\ndescription: dual\n---\n");
	const cwd24 = join(base, "proj24");
	mkdirSync(join(cwd24, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd24;

	await run(`import ${srcDir}`, c);
	await run(`import ${srcDir} --global`, c);
	const project = join(cwd24, ".pi", "skills", "dual-skill");
	const global = join(agent, "skills", "dual-skill");
	check("dual scope installed", existsSync(project) && existsSync(global));

	const both = await run("rm dual-skill", c);
	check("rm without flag removes both", !existsSync(project) && !existsSync(global), both.slice(0, 200));
	check("rm both reloads once", reloads === 1, String(reloads));

	await run(`import ${srcDir}`, c);
	await run(`import ${srcDir} --global`, c);
	const onlyGlobal = await run("rm dual-skill --global", c);
	check("rm --global leaves project", existsSync(project) && !existsSync(global), onlyGlobal.slice(0, 200));
}

// import-only info reads the marker
{
	const srcDir = join(base, "manual", "infoless");
	mkdirSync(srcDir, { recursive: true });
	writeFileSync(join(srcDir, "SKILL.md"), "---\nname: infoless\ndescription: no catalog\n---\n");
	const cwd25 = join(base, "proj25");
	mkdirSync(join(cwd25, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd25;

	await run(`import ${srcDir}`, c);
	const info = await run("info infoless", c);
	check("import-only info found", info.includes("import only, not in catalog"), info.slice(0, 200));
	check("import-only info src", info.includes(srcDir), info.slice(0, 220));
	check("import-only info version", info.includes("version     local:"), info.slice(0, 240));
}

// failures: missing path, invalid name, global scope
{
	const manual = join(base, "manual", "manual-skill");
	const cwd17 = join(base, "proj17");
	mkdirSync(join(cwd17, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd17;

	const missing = await run(`import ${join(base, "manual", "nope")}`, c);
	check("missing import fails", missing.includes("✗") && !missing.includes("✓"), missing.slice(0, 160));
	check("missing import no reload", reloads === 0, String(reloads));

	const bad = await run(`import ${manual} Bad_Name`, c);
	check("invalid name rejected", bad.includes("lowercase a-z"), bad.slice(0, 160));

	const globalOut = await run(`import ${manual} --global`, c);
	check("global import", globalOut.includes("✓ manual-skill: imported to"), globalOut.slice(0, 160));
	check("global import path", existsSync(join(agent, "skills", "manual-skill", "SKILL.md")));
	check("global import reload", reloads === 1, String(reloads));
}

// --json read commands and update --check
{
	const cwd28 = join(base, "proj28");
	mkdirSync(join(cwd28, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd28;
	await run("add demo-archive", c);
	await run("add demo-two", c);

	const list = JSON.parse(await run("list --json", c));
	check("json list entries", list.command === "list" && list.entries.length >= 3, JSON.stringify(list.entries?.length));
	const demo = list.entries.find((entry: any) => entry.name === "demo-archive");
	check("json list copy facts", demo.copies.length === 1 && demo.copies[0].managed === true, JSON.stringify(demo.copies[0]));
	check("json list version", demo.copies[0].version.kind === "local" && demo.copies[0].digest.length === 64, "");

	const installed = JSON.parse(await run("installed --json", c));
	const projectCopies = installed.copies.filter((copy: any) => copy.scope === "project");
	check("json installed copies", installed.command === "installed" && projectCopies.length === 2, String(projectCopies.length));

	const info = JSON.parse(await run("info demo-archive --json", c));
	check("json info entry", info.inCatalog === true && info.entry.src === join(base, "fixture", "answer-me-with-html"), "");
	check("json info marker", info.marker.version.kind === "local", JSON.stringify(info.marker.version));

	const search = JSON.parse(await run("search demo --json", c));
	check("json search entries", search.command === "search" && search.entries.length >= 3, String(search.entries?.length));

	const checkJson = JSON.parse(await run("update --check demo-archive demo-two --json", c));
	check("json check rows ordered", checkJson.rows.map((row: any) => row.name).join(",") === "demo-archive,demo-two", JSON.stringify(checkJson.rows.map((r: any) => r.name)));
	check("json check clean", checkJson.hasUpdates === false && checkJson.summary.upToDate === 2, JSON.stringify(checkJson.summary));
	check("json check no reload", reloads === 0, String(reloads));

	// mutate the fixture: both local copies should now report an update
	writeFileSync(join(base, "fixture", "answer-me-with-html", "SKILL.md"), "---\nname: answer-me-with-html\ndescription: fixture v2\n---\nv2\n");
	const changed = JSON.parse(await run("update --check demo-archive demo-two --json", c));
	check("json check sees updates", changed.hasUpdates === true && changed.summary.outdated === 2, JSON.stringify(changed.summary));
}

// doctor findings, --json and --fix
{
	const cwd29 = join(base, "proj29");
	const skills = join(cwd29, ".pi", "skills");
	mkdirSync(skills, { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd29;
	await run("add demo-archive", c);

	const handmade = join(skills, "handmade");
	mkdirSync(handmade, { recursive: true });
	writeFileSync(join(handmade, "SKILL.md"), "---\nname: handmade\n---\n");
	const broken = join(skills, "broken-skill");
	symlinkSync(join(base, "does-not-exist"), broken);

	const report = JSON.parse(await run("doctor --json", c));
	check("doctor json command", report.command === "doctor" && report.ok === false, "");
	check("doctor finds broken link", report.errors.some((item: any) => item.code === "broken-link"), JSON.stringify(report.errors));
	check("doctor finds unmanaged dir", report.warnings.some((item: any) => item.code === "unmanaged"), JSON.stringify(report.warnings));
	check("doctor no reload", reloads === 0, String(reloads));

	const text = await run("doctor", c);
	check("doctor text shows counts", text.includes("1 error") && text.includes("broken-link"), text.slice(0, 160));

	const fixed = await run("doctor --fix", c);
	check("doctor fix removes link", !existsSync(broken), fixed.slice(0, 160));
	check("doctor fix reports", fixed.includes("fixed") && fixed.includes("broken-link"), fixed.slice(0, 200));
	check("doctor fix reloads", reloads === 1, String(reloads));

	const clean = JSON.parse(await run("doctor --json", c));
	check("doctor has no broken after fix", !clean.errors.some((item: any) => item.code === "broken-link"), "");
}

// rm --disabled removes disabled copies only
{
	const cwd30 = join(base, "proj30");
	join(cwd30, ".pi", "skills");
	mkdirSync(join(cwd30, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd30;
	await run("add demo-archive", c);
	await run("disable demo-archive", c);
	const off = join(cwd30, ".pi", "skills-disabled", "demo-archive");
	check("rm-disabled setup", existsSync(join(off, "SKILL.md")));

	const out = await run("rm --disabled demo-archive", c);
	check("rm --disabled removes", !existsSync(off) && out.includes("removed disabled"), out.slice(0, 160));
	check("rm --disabled reloads", reloads === 1, String(reloads));

	await run("add demo-archive", c);
	const wrong = await run("rm --disabled demo-archive", c);
	check("rm --disabled refuses live copy", wrong.includes("没有停用副本"), wrong.slice(0, 160));
	check("rm --disabled no reload", reloads === 0, String(reloads));
}

// git-backed update check uses ls-remote and skips an unchanged commit
if (!process.env.SKIP_NETWORK) {
	const cwd26 = join(base, "proj26");
	mkdirSync(join(cwd26, ".pi", "skills"), { recursive: true });
	const w: any[] = [];
	const c = ctx("tui", w);
	c.cwd = cwd26;

	const out = await run("import https://github.com/QingYunA/answer-me-with-html.git", c);
	check("git import", out.includes("✓ answer-me-with-html: imported to"), out.slice(0, 160));
	const marker = JSON.parse(readFileSync(join(cwd26, ".pi", "skills", "answer-me-with-html", ".skill-catalog.json"), "utf-8"));
	check("git marker commit", marker.version?.kind === "git" && /^[0-9a-f]{40}$/.test(marker.version.value), JSON.stringify(marker.version));

	const checkOut = await run("update answer-me-with-html --check", c);
	check("git update check latest", checkOut.includes("✓ 最新") && !checkOut.includes("↑ 可更新"), checkOut.slice(0, 300));
	check("git check no reload", reloads === 0, String(reloads));

	const upd = await run("update answer-me-with-html", c);
	check("git update skips current", upd.includes("已是最新"), upd.slice(0, 200));
	check("git skip no reload", reloads === 0, String(reloads));
}

rmSync(base, { recursive: true, force: true });
console.log(`\n${pass} checks passed`);
