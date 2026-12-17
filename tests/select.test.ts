import { createCatalogList, type BrowseRow } from "../select.ts";

const theme = { fg: (_c: string, t: string) => t };
const tui = { requestRender: () => {} };

function mk(done: (r: any) => void, rows: BrowseRow[]) {
	return createCatalogList(rows, theme, tui, done);
}

const base = (name: string, extra: Partial<BrowseRow> = {}): BrowseRow => ({
	name,
	description: `about ${name}`,
	installed: false,
	disabled: false,
	brokenOnly: false,
	state: "未安装",
	installable: true,
	...extra,
});

const rows: BrowseRow[] = [
	base("alpha"),
	base("beta"),
	base("installed-one", { installed: true, state: "proj+glob!" }),
	base("broken-one", { brokenOnly: true, state: "断链" }),
	base("local-only", { installable: false }),
	base("off-one", { disabled: true, state: "停用" }),
];

let pass = 0;
const check = (label: string, cond: boolean, extra = "") => {
	if (!cond) throw new Error(`FAIL ${label} ${extra}`);
	pass++;
	console.log(`ok  ${label}`);
};
const down = "\u001b[B";
const enter = "\r";

// install: single and multi
const r1: any[] = [];
const c1 = mk((r) => r1.push(r), rows);
c1.handleInput(" ");
c1.handleInput(enter);
check(
	"space+enter installs alpha",
	r1[0]?.install?.join(",") === "alpha" && r1[0]?.remove?.length === 0 && r1[0]?.enable?.length === 0,
	JSON.stringify(r1[0]),
);

const r2: any[] = [];
const c2 = mk((r) => r2.push(r), rows);
c2.handleInput(" ");
c2.handleInput(down);
c2.handleInput(" ");
c2.handleInput(enter);
check("multi install", r2[0]?.install?.join(",") === "alpha,beta", JSON.stringify(r2[0]));

// toggle off, empty submit warns
const r3: any[] = [];
const c3 = mk((r) => r3.push(r), rows);
c3.handleInput(" ");
c3.handleInput(" ");
c3.handleInput(enter);
check("deselect works", r3.length === 0);
check("empty submit hint", c3.render(60).some((line) => line.includes("先用空格选择")));

// installed rows mean delete
const r4: any[] = [];
const c4 = mk((r) => r4.push(r), rows);
c4.handleInput(down);
c4.handleInput(down);
c4.handleInput(down);
c4.handleInput(" ");
c4.handleInput(enter);
check(
	"installed row deletes",
	r4[0]?.remove?.join(",") === "installed-one" && r4[0]?.install?.length === 0,
	JSON.stringify(r4[0]),
);

// disabled rows mean enable
const r5: any[] = [];
const c5 = mk((r) => r5.push(r), rows);
for (let i = 0; i < 5; i++) c5.handleInput(down);
c5.handleInput(" ");
c5.handleInput(enter);
check("disabled row enables", r5[0]?.enable?.join(",") === "off-one", JSON.stringify(r5[0]));

// mixed install + delete + enable in one result
const r6: any[] = [];
const c6 = mk((r) => r6.push(r), rows);
c6.handleInput(" "); // alpha
c6.handleInput(down);
c6.handleInput(down);
c6.handleInput(down); // installed-one
c6.handleInput(" ");
c6.handleInput(down);
c6.handleInput(down);
c6.handleInput(" "); // off-one
c6.handleInput(enter);
check("mixed install", r6[0]?.install?.join(",") === "alpha", JSON.stringify(r6[0]));
check("mixed delete", r6[0]?.remove?.join(",") === "installed-one", JSON.stringify(r6[0]));
check("mixed enable", r6[0]?.enable?.join(",") === "off-one", JSON.stringify(r6[0]));

// `d` disables the installed subset of the selection
const r17: any[] = [];
const c17 = mk((r) => r17.push(r), rows);
c17.handleInput(down);
c17.handleInput(down);
c17.handleInput(down); // installed-one
c17.handleInput(" ");
c17.handleInput("d");
check("d disables selected installed row", r17[0]?.disable?.join(",") === "installed-one", JSON.stringify(r17[0]));

// `d` with nothing installed selected only warns
const r18: any[] = [];
const c18 = mk((r) => r18.push(r), rows);
c18.handleInput(" "); // alpha
c18.handleInput("d");
check("d without installed row does not submit", r18.length === 0);
check("d hint shown", c18.render(60).some((line) => line.includes("没有已安装的技能可停用")));

// filter narrows the list, enter confirms the filter instead of submitting
const r7: any[] = [];
const c7 = mk((r) => r7.push(r), rows);
c7.handleInput("/");
c7.handleInput("b");
c7.handleInput("e");
const v7 = c7.render(60);
check("filter shows needle", v7.some((line) => line.includes("筛选：be")), v7[0]);
check("filter hides others", !v7.some((line) => line.includes("alpha")), "");
c7.handleInput(enter);
check("enter exits filter without submit", r7.length === 0);
check("filter survives enter", c7.render(60).some((line) => line.includes("筛选：be")));

// selecting inside a filter keeps the row selected after clearing it
const r8: any[] = [];
const c8 = mk((r) => r8.push(r), rows);
c8.handleInput("/");
c8.handleInput("b");
c8.handleInput("e");
c8.handleInput(enter); // exit filter
c8.handleInput(" "); // select first visible (beta)
c8.handleInput("/");
c8.handleInput("b");
c8.handleInput("s"); // backspace? no: '/b' then backspace below
c8.handleInput("\u007f"); // backspace -> clears 'b'? filter was 'be'
c8.handleInput(enter);
const v8 = c8.render(60);
check("selection survives filtering", v8[0].includes("已选 1"), v8[0]);

// escape inside filter clears it and keeps the dialog open
const r9: any[] = [];
const c9 = mk((r) => r9.push(r), rows);
c9.handleInput("/");
c9.handleInput("z");
c9.handleInput("\u001b");
check("filter escape does not cancel dialog", r9.length === 0);
check("filter cleared", !c9.render(60).some((line) => line.includes("筛选：z")));

// sorting cycles and reorders
const r10: any[] = [];
const c10 = mk((r) => r10.push(r), rows);
const before = c10.render(60);
check("default sort is name", before[0].includes("排序：名称"));
c10.handleInput("s");
const v10 = c10.render(60);
check("sort cycles to uninstalled first", v10[0].includes("排序：未装优先"));
check("uninstalled first puts installed-one lower", v10.indexOf(v10.find((l) => l.includes("installed-one"))!) > v10.indexOf(v10.find((l) => l.includes("alpha"))!), "");
c10.handleInput("s");
check("sort cycles to installed first", c10.render(60)[0].includes("排序：已装优先"));

// 'a' selects only visible actionable rows under a filter
const r11: any[] = [];
const c11 = mk((r) => r11.push(r), rows);
c11.handleInput("/");
c11.handleInput("o");
c11.handleInput("n");
c11.handleInput("e");
c11.handleInput(enter);
c11.handleInput("a");
c11.handleInput(enter);
check(
	"select all respects filter",
	r11[0]?.install?.join(",") === "broken-one" &&
		r11[0]?.remove?.join(",") === "installed-one" &&
		r11[0]?.enable?.join(",") === "off-one",
	JSON.stringify(r11[0]),
);

// no-match message
const c12 = mk(() => {}, rows);
c12.handleInput("/");
c12.handleInput("z");
c12.handleInput("z");
check("no match message", c12.render(60).some((line) => line.includes("没有匹配的技能")));

// escape cancels
const r13: any[] = [];
const c13 = mk((r) => r13.push(r), rows);
c13.handleInput("\u001b");
check("escape cancels", r13[0]?.cancelled === true);

// markers: circle, plus, check, disabled bar
const v14 = mk(() => {}, rows).render(60);
check("plus status present", v14.some((line) => line.includes("＋")));
check("check status present", v14.some((line) => line.includes("√")));
check("disabled marker present", v14.some((line) => line.includes("‖")), v14.find((l) => l.includes("off-one")) ?? "");
check("header counts", v14[0].includes("1/6") && v14[0].includes("已装"), v14[0]);

const c15 = mk(() => {}, rows);
c15.handleInput(" ");
const v15 = c15.render(60);
check("selection circle shown", v15.some((line) => line.includes("○")), v15.find((l) => l.includes("alpha")) ?? "");
check("selected count split", v15[0].includes("（装 1）"), v15[0]);

// scrolling window keeps cursor visible
const many: BrowseRow[] = Array.from({ length: 20 }, (_, i) => base(`skill-${i}`));
const c16 = mk(() => {}, many);
for (let i = 0; i < 15; i++) c16.handleInput(down);
const v16 = c16.render(60);
check("window scrolls", v16.some((line) => line.includes("显示 5-16")), v16.find((l) => l.includes("显示")) ?? "");

console.log(`\n${pass} checks passed`);
