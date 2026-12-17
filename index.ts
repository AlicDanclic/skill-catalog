/**
 * skill-catalog: a registry of downloadable skills.
 *
 * The catalog is a plain JSON map of skill name -> { src, description }. It is
 * never loaded by Pi, so it costs nothing; installing is an explicit act that
 * pulls one skill from its src into either the current project or the global
 * skills dir.
 *
 * Commands:
 *   /skills                     multi-select browse: install or delete a batch
 *   /skills list                table of catalog entries with install state
 *   /skills add <name...>       download and install (project by default)
 *   /skills import <path|url>   install a skill that is not in the catalog
 *   /skills update <name...>    reinstall from the source; --check compares only
 *   /skills rm <name...>        remove an installed skill
 *   /skills disable <name...>   move a copy out of the skills dir
 *   /skills enable <name...>    move a disabled copy back
 *   /skills info <name>         catalog entry or imported copy, in full
 *   /skills search <text>       filter by name or description
 *   /skills catalog add <name> <src> <description>
 *   /skills catalog rm <name>
 *   /skills installed           what is installed, project and global
 */

import type { ExtensionAPI, ExtensionCommandContext } from "@earendil-works/pi-coding-agent";
import {
	catalogPath,
	isNetworkSource,
	readCatalog,
	scanInstalled,
	upsertEntries,
	writeCatalog,
	type Catalog,
} from "./lib.ts";
import { type ChangeTracker, type Ctx } from "./types.ts";
import type { InstallScope } from "./lib.ts";
import {
	cmdInfo,
	cmdInstalled,
	cmdList,
	cmdSearch,
	infoJson,
	installedJson,
	listJson,
	searchJson,
} from "./views.ts";
import { cmdAdd, cmdImport } from "./install.ts";
import { cmdDisabled, cmdRemove } from "./manage.ts";
import { browse } from "./browse.ts";
import { cmdUpdate } from "./update.ts";
import { runDoctor } from "./doctor.ts";
import { acquireLock, type LockResult } from "./lock.ts";

// ---------------------------------------------------------------------------
// registration
// ---------------------------------------------------------------------------

export default function skillCatalogExtension(pi: ExtensionAPI) {
	/** One parser and one set of flags behind every `/skills` verb. */
	async function run(args: string, cmdCtx: ExtensionCommandContext): Promise<void> {
		const raw = args.trim().split(/\s+/).filter(Boolean);
		const flags = raw.filter((token) => token.startsWith("--"));
		const positional = raw.filter((token) => !token.startsWith("--"));
		const verb = positional[0] ?? "";
		const rest = positional.slice(1);

		const scopeFlag: InstallScope | undefined = flags.includes("--global")
			? "global"
			: flags.includes("--project")
				? "project"
				: undefined;
		const force = flags.includes("--force") || flags.includes("-f");
		const preview = flags.includes("--dry-run");
		const withDeps = flags.includes("--with-deps");
		const register = flags.includes("--catalog") || flags.includes("--register");
		const checkOnly = flags.includes("--check");
		const all = flags.includes("--all");
		const json = flags.includes("--json");
		const fix = flags.includes("--fix");
		const includeDisabled = flags.includes("--disabled");

		const catalog = readCatalog();
		const installed = scanInstalled(cmdCtx.cwd);
		// One counter for the whole command: installs and deletions from the
		// same selection share it, so the runtime reloads exactly once below.
		const changes: ChangeTracker = { count: 0 };

		const ctx: Ctx = {
			cwd: cmdCtx.cwd,
			hasUI: cmdCtx.hasUI,
			mode: cmdCtx.mode,
			ui: cmdCtx.ui,
			signal: cmdCtx.signal,
		};

		// Mutations take one lock for the whole command. dry-run and --check do
		// not write skills, so they skip it and stay usable while an install runs.
		const mutatingVerb =
			verb === "" ||
			verb === "add" ||
			verb === "import" ||
			verb === "update" ||
			verb === "rm" ||
			verb === "remove" ||
			verb === "disable" ||
			verb === "enable" ||
			verb === "catalog" ||
			(verb === "doctor" && fix);
		const needsLock = mutatingVerb && !preview && !(verb === "update" && checkOnly);
		const lock: LockResult = needsLock ? await acquireLock() : { ok: true, release: () => {} };

		let out: string | undefined;
		let jsonOut = false;
		if (!lock.ok) {
			out = `✗ 另一个 skill-catalog 操作正在进行，稍后再试（${lock.reason}）`;
		} else {
			try {
				switch (verb) {
			case "":
				out = json ? listJson(catalog, installed) : await browse(ctx, catalog, installed, changes);
				jsonOut = json;
				break;
			case "list":
				out = json ? listJson(catalog, installed) : cmdList(catalog, installed);
				jsonOut = json;
				break;
			case "installed":
				out = json ? installedJson(installed) : cmdInstalled(installed);
				jsonOut = json;
				break;
			case "info":
				if (!rest[0]) out = "Usage: /skills info <name>";
				else {
					out = json ? infoJson(catalog, installed, rest[0]) : cmdInfo(catalog, installed, rest[0]);
					jsonOut = json;
				}
				break;
			case "search":
				if (json) {
					out = searchJson(catalog, installed, rest.join(" "));
					jsonOut = true;
				} else {
					out = cmdSearch(catalog, installed, rest.join(" "));
				}
				break;
			case "add":
				if (rest.length === 0) out = "Usage: /skills add <name> [name...] [--global] [--force]";
				else
					out = await cmdAdd(ctx, catalog, rest, scopeFlag ?? "project", force, changes, installed, {
						preview,
						withDeps,
					});
				break;
			case "rm":
			case "remove":
				out = cmdRemove(cmdCtx.cwd, rest, scopeFlag, force, changes, installed, includeDisabled);
				break;
			case "disable":
				out = cmdDisabled(cmdCtx.cwd, rest, "disable", scopeFlag, force, changes, installed);
				break;
			case "enable":
				out = cmdDisabled(cmdCtx.cwd, rest, "enable", scopeFlag, force, changes, installed);
				break;
			case "update":
				out = await cmdUpdate(ctx, catalog, installed, {
					names: rest,
					all,
					checkOnly,
					force,
					scope: scopeFlag,
					json,
				}, changes);
				jsonOut = json && checkOnly;
				break;
			case "import":
				out = await cmdImport(ctx, rest[0], rest[1], scopeFlag ?? "project", force, changes, {
					preview,
					register,
				});
				break;
			case "doctor":
				out = runDoctor(cmdCtx.cwd, catalog, installed, { fix, json }, changes);
				jsonOut = json;
				break;
			case "catalog":
				out = handleCatalogVerb(rest, catalog, flags);
				break;
			default:
				out = `Unknown subcommand: ${verb}\n\nTry: /skills [list|add|import|update|rm|disable|enable|doctor|info|search|installed|catalog]`;
			}
			} finally {
				lock.release();
			}
		}


		if (out === undefined) return;
		if (json && !jsonOut) {
			out = JSON.stringify({ command: verb || "browse", text: out }, null, 2);
		}
		// Multi-line reports belong in the transcript, not a toast that scrolls by.
		if (json || out.includes("\n")) {
			pi.sendMessage({ customType: "skill-catalog", content: out, display: true }, { triggerTurn: false });
		} else {
			cmdCtx.ui.notify(out, "info");
		}

		// Reload once, at the very end, after every install and deletion in this
		// command has finished. The counter is incremented only when a skill
		// actually landed or was removed, so an all-failure batch (for example
		// a duplicate add or a refused hand-written directory) does not reload.
		if (changes.count > 0) {
			try {
				await cmdCtx.reload();
			} catch (error) {
				cmdCtx.ui.notify(
					`自动 reload 失败：${error instanceof Error ? error.message : String(error)}；请手动执行 /reload`,
					"warning",
				);
			}
		}
		return;
	}


	pi.registerCommand("skills", {
		description:
			"Browse a catalog of downloadable skills: space marks rows, / filters, s sorts, enter installs, deletes, or enables them",
		getArgumentCompletions: async (prefix) => {
			const catalog = readCatalog();
			const subcommands = [
				"list",
				"add",
				"import",
				"update",
				"rm",
				"info",
				"search",
				"installed",
				"catalog",
				"disable",
				"enable",
				"doctor",
			];
			if (!prefix.includes(" ")) {
				const filtered = subcommands.filter((s) => s.startsWith(prefix));
				return filtered.length > 0 ? filtered.map((s) => ({ value: s, label: s })) : null;
			}
			const verb = prefix.slice(0, prefix.indexOf(" "));
			if (!["add", "rm", "info", "disable", "enable"].includes(verb)) return null;
			const rest = prefix.slice(prefix.indexOf(" ") + 1).trim();
			const names = Object.keys(catalog).filter((n) => n.startsWith(rest));
			return names.length > 0 ? names.map((n) => ({ value: `${verb} ${n}`, label: n })) : null;
		},
		handler: run,
	});
}

function handleCatalogVerb(rest: string[], catalog: Catalog, flags: string[] = []): string {
	const op = rest[0];
	if (op === "rm" || op === "remove") {
		const name = rest[1];
		if (!name) return "Usage: /skills catalog rm <name>";
		if (!catalog[name]) return `Not in catalog: ${name}`;
		delete catalog[name];
		writeCatalog(catalog);
		return `✓ removed ${name} from the catalog\n  installed copies were left in place; use /skills rm ${name} to delete them`;
	}
	if (op === "add" || op === undefined) {
		const name = rest[1];
		const src = rest[2];
		const description = rest.slice(3).join(" ");
		const requiresFlag = flags.find((flag) => flag.startsWith("--requires="));
		const requires = requiresFlag
			? requiresFlag
					.slice("--requires=".length)
					.split(",")
					.map((dep) => dep.trim())
					.filter(Boolean)
					.filter((dep, index, list) => list.indexOf(dep) === index)
			: undefined;
		if (op === undefined || !name || !src) {
			return [
				"Usage: /skills catalog add <name> <src> [description] [--requires=dep1,d2]",
				"",
				"  <src> must be a network address:",
				"    git repo          https://github.com/user/repo",
				"    tarball or zip    https://example.com/skill.tar.gz",
				"    single SKILL.md   https://example.com/SKILL.md",
				"    explicit git      git:github.com/user/repo",
				"",
				"  A local path is not a download source, so it is rejected here.",
				"  A skill that only exists locally is already installed; nothing to fetch.",
				"",
				`Catalog file: ${catalogPath()}`,
			].join("\n");
		}
		if (!/^[a-z0-9-]+$/.test(name) || name.startsWith("-") || name.endsWith("-") || name.includes("--")) {
			return `✗ ${name}: skill names must be lowercase a-z, 0-9 and hyphens, with no leading, trailing or doubled hyphens`;
		}
		// The catalog answers "where do I fetch this from". A filesystem path is
		// not a fetch source: the skill already sits there. Recording it would
		// turn the catalog into an inventory of local installs, which is what
		// this file must not become.
		if (!isNetworkSource(src)) {
			return [
				`✗ ${src}: not a network address`,
				"",
				"  The catalog lists skills to download. A local path is not a source,",
				"  so it is not recorded. Skills that exist only on this machine are",
				"  already installed — use /skills installed to see them.",
			].join("\n");
		}
		if (requires) {
			const bad = requires.filter(
				(dep) => !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(dep) || dep === name,
			);
			if (bad.length > 0) {
				return `✗ --requires: invalid dependency name(s): ${bad.join(", ")} (lowercase a-z, 0-9, hyphens; no self-reference)`;
			}
		}
		if (catalog[name]) {
			return `✗ ${name}: already in the catalog (src: ${catalog[name].src}). Edit ${catalogPath()} to change it.`;
		}
		const entry = requires ? { src, description, requires } : { src, description };
		upsertEntries({ [name]: entry });
		return `✓ added ${name} -> ${src}${description ? `\n  ${description}` : ""}${requires ? `\n  requires: ${requires.join(", ")}` : ""}\n  install with: /skills add ${name}`;
	}
	return `Unknown catalog subcommand: ${op}\n\nTry: /skills catalog [add|rm]`;
}
