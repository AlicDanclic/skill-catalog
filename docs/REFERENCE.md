# skill-catalog 参考手册

> 面向维护者和深度使用的完整说明。GitHub 首页请见 [README](../README.md)。

A registry of downloadable skills, plus the commands to install them.

`~/.pi/agent/skills.json` is a plain index. Each entry says where a skill comes
from and what it does — nothing else:

```json
{
  "ppt-master": {
    "src": "https://example.com/skills/ppt-master.tar.gz",
    "description": "PPT 生成与模板填充。"
  },
  "cpp-topic-tutor": {
    "src": "https://github.com/you/skills",
    "description": "C/C++ 知识点讲解包。"
  }
}
```

Pi never reads this file, so a large catalog costs no tokens. Nothing is loaded
until you install it.

## Commands

| Command | Effect |
|---|---|
| `/skills` | Multi-select browser: space marks rows, enter installs the uninstalled ones or deletes the installed ones |
| `/skills list` | Table of entries with install state and source type |
| `/skills add <name...>` | Download and install (project scope by default) |
| `/skills add <name> --global` | Install into `~/.pi/agent/skills/` instead |
| `/skills add <name> --force` | Re-download over an existing copy |
| `/skills add <name> --dry-run` | Fetch and preview only: no files written |
| `/skills add <name> --with-deps` | Also install the catalog `requires` of this skill |
| `/skills import <path\|url> [name] [--catalog]` | Install a skill that is not in the catalog, from a local path or URL |
| `/skills update <name...>` | Reinstall from its recorded source |
| `/skills update --check` | Compare installed copies with their sources, no download |
| `/skills update --all` | Update every installed skill |
| `/skills update <name> --force` | Overwrite local edits or an unversioned copy |
| `/skills update --global` | Update only the global copy (also `--project`) |
| `/skills rm <name...>` | Remove an installed skill |
| `/skills rm <name> --force` | Also remove a directory the extension did not install |
| `/skills rm <name> --disabled` | Remove the disabled copy only |
| `/skills doctor` | Check installed copies and the catalog for broken state |
| `/skills doctor --fix` | Remove broken symlinks automatically |
| `/skills rm <name> --global` | Remove only the global copy |
| `/skills disable <name...>` | Move a copy out of the skills dir so Pi stops loading it |
| `/skills enable <name...>` | Move a disabled copy back |
| `/skills installed` | What is installed, project and global, including disabled copies |
| `/skills info <name>` | One entry in full, including on-disk reality |
| `/skills search <text>` | Filter by name or description |
| `/skills catalog add <name> <src> [description] [--requires=dep1,dep2]` | Register a skill, optionally with dependencies |
| `/skills catalog rm <name>` | Unregister (installed copies stay) |

A successful install or removal reloads the runtime automatically, the same
flow as `/reload`, so the current session picks the change up without another
command. Reload happens once, at the end of the command, no matter how many
skills the batch installed or deleted. If reload fails (for example in a
mode that cannot reload), the command reports that and `/reload` remains
the fallback.

## Supported `src` forms

| Form | Example | How it is handled |
|---|---|---|
| git repo | `https://github.com/you/skills` | `git clone --depth 1`, `.git` removed |
| tarball URL | `https://example.com/x.tar.gz` | streamed download, then `tar -xf` |
| zip URL | `https://example.com/x.zip` | streamed download, then `unzip` |
| single file URL | `https://example.com/SKILL.md` | streamed download as `SKILL.md` |
| local directory | `/path/to/skill` | copied, searched for `SKILL.md` |
| local tarball | `/path/to/x.tar.gz` | extracted in place |
| explicit git | `git:github.com/you/skills` | same as a git URL |

A repo containing several skills is handled: the skill whose directory name
matches the catalog entry is chosen, and the others are reported.

## Progress

While an install runs, a live bar sits above the editor:

```
▸ (1/3) answer-me-with-html 接收对象
  ████████████░░░░░░░░  58%  6.4MB / 11.1MB  2.6s
```

- **git**: `git clone --progress` is spawned and its stderr is parsed, so the
  bar follows git's own phases (枚举对象 / 接收对象 / 解析增量) and object
  counts, not a guessed percentage.
- **tarball, zip, single file**: the body is read with `fetch` and counted
  chunk by chunk. When the server sends `Content-Length` the bar is a real
  percentage; otherwise it shows the bytes landed so far and keeps moving.
- **extraction / local copy**: no total exists, so the bar animates instead of
  pretending to know.
- The widget is cleared when the batch ends, including on failure.

This is why the fetch layer does not use `pi.exec`: it buffers output until
exit, which would leave the bar blank for the whole download.

## Multi-select

`/skills` in TUI mode opens one list instead of one dialog per skill:

```
skill-catalog  ·  2/11 已装  ·  已选 2（装 1 · 删 1）  ·  排序：名称
──────────────────────────────────────
› ○ √ foreign-translation   proj     …
  ○ ＋ cpp-topic-tutor      未安装   …
    ＋ codeimg              未安装   …
```

- first column is the selection circle `○`; the second is the install state
  (`＋` not installed, `√` installed, `‖` disabled)
- **filter in place**: `/` starts a filter, type to narrow by name or
  description, `enter` confirms it (without submitting), `esc` clears it;
  selections survive filtering
- **sort in place**: `s` cycles 名称 / 未装优先 / 已装优先; both show in the header
- disabled rows are selectable too: `enter` re-enables them
- `d` disables the installed rows in the selection; uninstalled rows are
  ignored, and nothing is deleted
- `space` toggles any actionable row (downloadable, or installed)
- `enter` acts on the whole selection: uninstalled rows are installed, installed
  rows are deleted, disabled rows are enabled, and a mixed selection does all
  of it in one command. Every question (install scope, delete scope, delete
  confirmation, missing dependencies) is asked before anything touches disk,
  so cancelling a dialog never leaves half a batch
- `a` selects every actionable row; the header splits the count into 装 / 删 so
  a mixed selection is visible before pressing enter
- when a selected name exists in both scopes, delete asks 项目 / 全局 / 两份都删
  once for the whole batch
- rows that are neither downloadable nor installed are refused
- RPC and print modes have no custom components, so `/skills` falls back to
  the table; `/skills add <name1> <name2> ...` and `/skills rm <name1>
  <name2> ...` still work as batch commands everywhere
- the runtime reloads **once, after the whole command finishes** — installs and
  deletions from the same selection share one reload; a command where nothing
  actually changed (for example all names already installed) does not reload

## Updates

Every install records two things in `.skill-catalog.json`:

- `version` — the source identity at install time: git commit, HTTP
  `ETag`/`Last-Modified`, or a sha256 for local sources
- `digest` — sha256 of the installed `SKILL.md`

`/skills update --check` compares without touching disk:

```
name                 scope           state       installed → remote
-------------------  --------------  ----------  -----------------
answer-me-with-html  项目 .pi/skills/  ✓ 最新        git:954545c7b6b8 → git:954545c7b6b8
cpp-topic-tutor      项目 .pi/skills/  ↑ 可更新      git:111111111111 → git:222222222222
```

- git sources use `git ls-remote HEAD` and do not clone
- http sources use a `HEAD` request; a server without `ETag`/`Last-Modified`
  is reported as 无法判断 instead of guessed
- local sources hash the source `SKILL.md` (or the archive file)
- an edited installed `SKILL.md` shows as 本地已修改; `update` refuses to
  overwrite it unless `--force`
- a copy installed before version tracking shows 无法判断 / 未记录版本;
  the first `update --force` records the version and makes future checks work

`/skills update <name...>` fetches once and rewrites every copy of that name
(project and global), unless `--global` or `--project` narrows it, then reloads
once when anything changed. Source comes from the catalog when present,
otherwise from the marker (imported skills). `--force` also overrides a locally
edited copy and fills in a missing version record.

For a src with no comparable version, update still reinstalls when asked; only
`--check` cannot say whether it is current.

## Doctor

`/skills doctor` checks both sides:

- copies: broken links, unmanaged directories, marker/name disagreement, local
  edits, missing `src`, missing version
- scopes: project/global collisions and two directories declaring the same name
- catalog: local sources that no longer exist, `requires` without a catalog
  entry, installed entries whose dependency is missing or disabled, stale
  descriptions, several entries sharing one src

`--fix` only removes broken symlinks; everything else prints the command that
would resolve it. Exit state is in the JSON (`ok` is false when any error is
found).

## JSON

`--json` works on every verb. The structured ones are:

- `list`, `installed`, `info`, `search`
- `update --check` (`hasUpdates`, `summary`, `rows`)
- `doctor` (`ok`, `errors`, `warnings`, `info`, `fixed`)

Mutating verbs without a native schema return `{ "command": "...", "text":
"..." }`. JSON is always delivered as a message, never a toast.

Commands run inside a Pi session, so there is no per-command process exit code;
scripts should read `hasUpdates` / `ok` from the JSON, or use
`update --check` and `doctor` from an RPC client.

## Manual import

`/skills import` adds a skill that is not in the catalog. It uses the same
fetch layer as `add`, so a local directory, a local tarball, a git URL, a
tarball/zip URL, and a single `SKILL.md` all work:

```
/skills import ./my-skill
/skills import ./my-skill custom-name
/skills import https://github.com/you/skill-repo
/skills import https://example.com/skill.tar.gz --global
/skills import ./maybe-big-skill --dry-run
```

- nothing is written to `skills.json` by default; pass `--catalog` to also
  register the skill in the catalog (or `--register`, same flag)
- with `--catalog`, a local source is recorded as an absolute path; the entry
  can be replayed on this machine as long as that path exists, and a name that
  is already in the catalog is only replaced with `--force`
- `/skills catalog add` still accepts network sources only; `import --catalog`
  is the supported way to record a local skill
- the name comes from `SKILL.md` frontmatter, then the skill's directory name;
  pass an explicit `name` to override it or to choose one skill out of a
  bundle
- the marker records the given `src`, so `/skills info`, `rm`, `disable` and
  `enable` work exactly as for catalog installs
- `--global`, `--force` and `--dry-run` behave as for `add`
- a source that is already the destination directory is refused, so
  `--force` can never delete the files it is copying from

## Disabled skills

`/skills disable <name>` moves the copy from `skills/` to `skills-disabled/`
(project or global, following `--global`). Pi stops loading it immediately, so
it also stops costing prompt tokens, and the body plus its marker stay on disk.
`/skills enable <name>` moves it back; the destination must be free, since a
second live copy of the same name is exactly the collision disable avoids.

The list shows disabled rows with `‖` and state `停用`; selecting one and
pressing enter re-enables it, and selecting installed rows and pressing `d`
disables them without deleting anything. Disabling a real directory this extension did not
install needs `--force`, and both moves are reversible.

## Preview

`/skills add <name> --dry-run` downloads to the temp workspace and prints what
would happen, then deletes the workspace without touching a skills directory:

```
▸ answer-me-with-html: 预检（不写入磁盘）
  target: /project/.pi/skills/answer-me-with-html（新建）
  size: 1.3MB · files: 6
  declared: answer-me-with-html
  requires: (none)
  description: …
  tree:
    SKILL.md
    scripts/am.mjs
    …
```

It follows the same progress bar as a real install, so a large download is
still visible, and a preview never reloads the runtime.

## Dependencies

A catalog entry may declare other catalog names it expects:

```json
{
  "remotion-explainer-video": {
    "src": "https://github.com/AlicDanclic/remotion-explainer-video.git",
    "description": "…",
    "requires": ["anything2explainer"]
  }
}
```

- `/skills add remotion-explainer-video` installs it and reports the missing
  dependency with a hint
- `--with-deps` resolves the chain transitively and installs dependencies
  first, in the same batch and under one reload
- a dependency that is downloaded but disabled is reported separately:
  enabling it is the fix, not downloading a second copy
- a dependency name without a catalog entry is reported as unknown
- `/skills` asks once whether to install missing dependencies with the selected
  batch

Register them with `--requires=anything2explainer,other`; `/skills info` shows
the requirement list.

## Where things land

```
~/.pi/agent/
├── skills.json                    catalog, never read by Pi
├── skills/<name>/                 global scope, costs a prompt line everywhere
└── skills-disabled/<name>/        global scope, not loaded

<project>/.pi/
├── skills/<name>/                 project scope only
└── skills-disabled/<name>/        project scope only, not loaded
```

Each install is a **real copy** in its target directory. The fetched skill is
unpacked in a temp dir, validated to contain `SKILL.md`, then copied straight
to its destination. There is no shared body directory and no symlink: the scope
directories are self-contained, so deleting a skill in one project cannot break
another, and nothing depends on a second path staying in place.

Duplication is deliberate. A 200MB skill installed in three projects costs
600MB, which is the price of every copy being independently readable.

Every copy carries a hidden `.skill-catalog.json` marker recording the name,
`src`, scope, install time, source `version`, and a `digest` of `SKILL.md`.
That is how the extension later knows the copy is its own and whether it has
been locally modified.

## Replacing and removing

- `--force` replaces an existing copy **only when this extension installed it**
  (marker present) or it is a leftover symlink. A real directory with no marker
  is treated as hand-written and refused, whatever the flags say.
- `rm` without a scope flag removes **both** the project and global copies; a
  single-copy install is unchanged, and `--global` / `--project` narrows it. A
  disabled copy is not in `skills/`, so enable it first.
- Copies installed by an older version are symlinks into
  `~/.pi/agent/skill-library/`. They keep working; reinstall with
  `--force` to turn one into a real copy. The old store is no longer used and
  can be deleted once no symlink points at it.

## Name mismatches

Pi keys skills by the `name` inside `SKILL.md`, not by the directory name. If the
catalog entry and the skill's frontmatter disagree, the skill still installs,
but:

- the installer prints a note,
- `/skills list` marks the row with `*` and adds a footnote,
- `/skills info` shows the declared name.

`/skills info` also compares the catalog `description` against the on-disk
`SKILL.md`, so a stale catalog is visible rather than silently wrong.

## Safety

- A real directory is never overwritten by a copy; `--force` does not
  authorize replacing a skill you wrote by hand.
- A real directory without the install marker is never deleted by `rm`, nor
  disabled, unless `--force` is given.
- Downloads land in a temp dir, are validated to contain `SKILL.md`, then copied
  into the destination. A tarball whose bytes are not a skill is rejected.
- A wordless server that never sends `Content-Length` gets an animated bar, not
  an invented percentage.
- A failed copy leaves no half-landed directory: the destination is removed
  again before the error is reported.
- `git clone` is `--depth 1`, and `.git` is removed before storing.
- Installation is atomic: the body and marker are written into a hidden
  staging directory, then renamed into place. A killed process leaves a temp
  directory, never a half-written skill.
- Mutating commands share one lock per agent dir, so two Pi sessions cannot
  interleave installs; a lock older than ten minutes is treated as stale.
- Failures report the tool's exit code and the tail of its stderr.

## Tests

```bash
bash tests/run.sh              # all suites (network used)
bash tests/run.sh offline      # same suites, no network
bash tests/run.sh index        # select | disable | lock | fetch | index
bash tests/run.sh typecheck    # tsc --noEmit against the host .d.ts files
```

The runner needs:

- Node >= 22.6 (`--experimental-strip-types` is used instead of a build step)
- the `pi` CLI in `PATH`, used only to locate the host's
  `@earendil-works/pi-tui` for the standalone Node process; Pi maps that import
  at runtime, and `tests/loader.mjs` maps it during tests

| Suite | Covers |
|---|---|
| `select.test.ts` | filter, sort, selection, install/delete/enable/disable keys, rendering |
| `disable.test.ts` | move/restore, marker survival, scope isolation, `--force` rules, atomic staging |
| `lock.test.ts` | contention, release, stale-lock reclamation |
| `fetch.e2e.ts` | real git clone and archive download with progress, install and remove |
| `index.integration.ts` | every command, catalog writes, dependencies, preview, update, doctor, JSON, reload |

`bash tests/run.sh offline` sets `SKIP_NETWORK=1`: the integration suite uses a
local fixture and the git/http suite is skipped. `node tests/typecheck.mjs` (or
`bash tests/run.sh typecheck`) runs `tsc --noEmit` against the host's real
`.d.ts` files.

Tests run in a temp agent dir; they never touch the real catalog or project
skills. `fetch.e2e.ts` and a few integration cases use the network.

## Layout

| File | Role |
|---|---|
| `index.ts` | command parsing, dispatch, registration |
| `lib.ts` | catalog IO, scan, marker, placement, fs operations |
| `fetch.ts` | download/clone, streaming progress, version probes |
| `install.ts` | install, import, preview, dependencies |
| `manage.ts` | remove, disable, enable and their plans |
| `browse.ts` | interactive multi-select flow |
| `views.ts` | list, installed, info, search |
| `update.ts` | update and `--check` |
| `doctor.ts` | health checks and `--fix` |
| `lock.ts` | one mutation lock per agent dir |
| `progress.ts` | progress widget and bar |
| `select.ts` | the multi-select component |
| `types.ts` | shared context and change-tracking types |
| `tests/` | offline/online suites, runner, typecheck |

The package declares `pi.extensions: ["index.ts"]` in `package.json`, so it can
also be installed through `pi install`.
