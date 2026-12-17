<div align="center">

<h1>skill-catalog</h1>

<p><strong>给 Pi 的技能目录、安装器、更新器与健康检查工具。</strong><br/>
把「发现技能 → 安装 → 更新 → 停用 → 体检」变成一条命令，而不是手工复制目录。</p>

<p>
  <a href="https://github.com/earendil-works/pi"><img src="https://img.shields.io/badge/Pi-extension-6E56CF?style=flat-square" alt="Pi extension" /></a>
  <a href="https://github.com/AlicDanclic/skill-catalog"><img src="https://img.shields.io/badge/GitHub-skill--catalog-181717?style=flat-square&logo=github&logoColor=white" alt="GitHub repository" /></a>
  <img src="https://img.shields.io/badge/node-%3E%3D22.6-339933?style=flat-square&logo=nodedotjs&logoColor=white" alt="Node >= 22.6" />
  <img src="https://img.shields.io/badge/TypeScript-5.7-3178C6?style=flat-square&logo=typescript&logoColor=white" alt="TypeScript" />
  <img src="https://img.shields.io/badge/tests-264%20passing-brightgreen?style=flat-square" alt="Tests passing" />
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-blue?style=flat-square" alt="MIT License" /></a>
</p>

<p>
  <a href="#功能特性">功能</a> ·
  <a href="#安装">安装</a> ·
  <a href="#快速上手">快速上手</a> ·
  <a href="#命令">命令</a> ·
  <a href="#配置">配置</a> ·
  <a href="#测试">测试</a> ·
  <a href="docs/REFERENCE.md">深度文档</a>
</p>

</div>

---

## 目录

- [为什么是 skill-catalog](#为什么是-skill-catalog)
- [功能特性](#功能特性)
- [安装](#安装)
- [快速上手](#快速上手)
- [命令](#命令)
- [开关与参数](#开关与参数)
- [配置](#配置)
- [文件布局](#文件布局)
- [工作原理](#工作原理)
- [安全性](#安全性)
- [测试](#测试)
- [项目结构](#项目结构)
- [路线图](#路线图)
- [贡献](#贡献)
- [许可证](#许可证)
- [致谢](#致谢)

## 为什么是 skill-catalog

Pi 的技能通常是「一个目录 + 一个 `SKILL.md`」。当技能变多，会很快遇到这些问题：

- 从不同仓库、压缩包、本地目录来的技能散落在各处，装了什么全靠记忆
- 手工复制会覆盖自己改过的版本，删的时候又怕误删手写文件
- 源更新了却不知道，只能盲删重装
- 全局技能会进入每个会话的 prompt，临时不用的技能没法安全下线
- 装多了以后断链、重名、依赖缺失、描述过期都没人发现

`skill-catalog` 把这些动作收进一个 Pi 扩展：catalog 只做索引，安装是显式动作；每个副本带 marker；更新、停用、回滚路径都通过同一套规则；所有批量操作最后只 reload 一次。

## 功能特性

### 📚 目录与安装

- 📋 **零成本 catalog**：`~/.pi/agent/skills.json` 只是索引，Pi 不读取，条目再多也不占 token
- 📦 **多种来源**：git 仓库、tar/zip、单个 `SKILL.md`、本地目录、本地压缩包
- 🔗 **bundle 支持**：一个仓库包含多个技能时全部安装，或按名字只装其中一个
- 🧩 **依赖声明**：catalog 条目可写 `requires`，缺失时提示，`--with-deps` 一次装齐

### 🖥️ 交互体验

- 🎛️ **多选浏览器**：空格选中，`enter` 一次安装/删除/启用一批，不再逐个确认
- 🔎 **列表内筛选**：`/` 按名字或描述过滤，`s` 切换「名称 / 未装优先 / 已装优先」
- 📊 **实时进度条**：git 解析自身阶段与百分比；HTTP 按 `Content-Length` 统计；解压时动画推进
- ⏯️ **可停用**：`disable` 把技能移出加载目录，保留正文与 marker，随时 `enable`

### 🔄 生命周期

- ⬆️ **版本追踪**：marker 记录 git commit / HTTP ETag / 本地摘要，以及 `SKILL.md` 的 sha256
- 🩺 **`update --check`**：git 用 `ls-remote` 不 clone，HTTP 只发 HEAD，本地只做哈希；可更新项一目了然
- 🛡️ **本地修改保护**：装好后改过 `SKILL.md` 会被标为 modified，默认拒绝覆盖，`--force` 才动
- 🧾 **手动导入**：`/skills import` 支持本地路径和 URL，`--catalog` 可顺手登记进 JSON

### 🧱 可靠性

- 🔐 **managed 语义**：只有带 `.skill-catalog.json` 的副本能被更新/删除/停用；手写目录必须显式 `--force`
- 🧷 **原子安装**：先写隐藏 staging，再 rename 到位；进程被杀不会留下半个技能
- 🔒 **单实例锁**：同 agent dir 的变更命令串行执行，10 分钟旧锁自动回收
- 🧭 **`doctor` 体检**：断链、无 marker、重名、缺依赖、本地源消失、未记录版本一次列出
- ♻️ **一次 reload**：一条命令里所有安装/删除/启用结束后只 reload 一次；全部失败则不 reload
- 🤖 **`--json`**：list / installed / info / search / update --check / doctor 提供机器可读输出

## 安装

### 前置要求

- 已安装 [Pi](https://github.com/earendil-works/pi)（`pi` 在 `PATH` 中）
- Node.js ≥ 22.6 仅用于运行仓库内测试与类型检查；扩展本身由 Pi 加载，无需构建

### 作为 Pi 包安装

```bash
pi install git:github.com/AlicDanclic/skill-catalog
```

安装后启动或执行 `/reload`，扩展会自动注册 `/skills` 命令。

### 从源码放到扩展目录

```bash
git clone https://github.com/AlicDanclic/skill-catalog.git \
  ~/.pi/agent/extensions/skill-catalog
```

也可以放进某个项目的 `.pi/extensions/skill-catalog`，只在该项目生效。Pi 会自动发现子目录里的 `index.ts`，不需要改 `settings.json`。

### 初始化 catalog

扩展安装后默认没有 catalog 条目。可以直接编辑 `~/.pi/agent/skills.json`：

```json
{
  "ppt-master": {
    "src": "https://github.com/hugohe3/ppt-master.git",
    "description": "AI 驱动的 PPT 生成工作流。"
  },
  "remotion-explainer-video": {
    "src": "https://github.com/AlicDanclic/remotion-explainer-video.git",
    "description": "把策划文档做成中文科普视频。",
    "requires": ["anything2explainer"]
  }
}
```

或者用命令登记：

```bash
/skills catalog add ppt-master https://github.com/hugohe3/ppt-master.git "AI 驱动的 PPT 生成工作流"
```

### 验证安装

```text
/skills list
/skills doctor
```

`list` 输出目录表，`doctor` 没有问题时会打印 `✓ 没有发现问题`。

## 快速上手

### 浏览并批量安装

```text
/skills
```

```text
skill-catalog  ·  2/11 已装  ·  已选 3（装 2 · 删 1）  ·  排序：名称
──────────────────────────────────────────────────────────────
› ○ √ foreign-translation    proj     …
  ○ ＋ cpp-topic-tutor       未安装   …
    ＋ codeimg               未安装   …
    ‖  off-one               停用     …
```

`空格` 选择，`enter` 执行：未安装的安装、已安装的删除、停用的启用。删除会先确认，安装会问一次作用域。

### 安装与进度

```text
/skills add answer-me-with-html
```

```text
▸ (1/1) answer-me-with-html 接收对象
  ████████████░░░░░░░░  58%  6.4MB / 11.1MB  2.6s
```

安装完成后自动 reload，无需再手动执行 `/reload`。

### 更新与检查

```text
/skills update --check
```

```text
name                 scope           state       installed → remote
-------------------  --------------  ----------  -----------------
answer-me-with-html  项目 .pi/skills/  ✓ 最新        git:954545c7b6b8 → git:954545c7b6b8
cpp-topic-tutor      项目 .pi/skills/  ↑ 可更新      git:111111111111 → git:222222222222
```

确认后：

```text
/skills update answer-me-with-html
/skills update --all
```

### 停用与启用

```text
/skills disable codeimg
/skills enable codeimg
```

停用只是把目录移到 `skills-disabled/`，正文和 marker 都在；Pi 会立刻停止加载。

### 手动导入并写入 catalog

```text
/skills import ./my-skill --catalog
```

本地路径会以绝对路径记录进 `skills.json`，在别的项目里可以继续 `/skills add my-skill`。

### 体检

```text
/skills doctor
/skills doctor --fix
```

`--fix` 只处理断链，其余问题打印修复建议，不会擅自覆盖手写内容。

## 命令

| 命令 | 作用 |
|---|---|
| `/skills` | 多选浏览器：空格选择，`enter` 批量安装/删除/启用 |
| `/skills list` | catalog 表，带安装状态与来源类型 |
| `/skills installed` | 已安装副本，含项目/全局/停用 |
| `/skills info <name>` | catalog 条目或纯 import 技能，含版本、digest、路径 |
| `/skills search <text>` | 按名字或描述过滤 |
| `/skills add <name...>` | 下载并安装（默认项目） |
| `/skills import <path\|url> [name]` | 从本地或 URL 安装；`--catalog` 登记 |
| `/skills update <name...>` | 按记录的来源重装 |
| `/skills update --check` | 只比较版本，不下载 |
| `/skills update --all` | 更新所有已安装技能 |
| `/skills rm <name...>` | 删除已安装技能（默认两个 scope） |
| `/skills rm --disabled <name...>` | 只删停用副本 |
| `/skills disable <name...>` | 移出加载目录 |
| `/skills enable <name...>` | 移回加载目录 |
| `/skills doctor` | 检查断链、重名、依赖、本地源等 |
| `/skills doctor --fix` | 自动删除断链 |
| `/skills catalog add <name> <src> [description]` | 登记条目，可加 `--requires=` |
| `/skills catalog rm <name>` | 移除条目（已装副本保留） |

所有命令都支持 `--json`；结构化输出覆盖 `list / installed / info / search / update --check / doctor`。

## 开关与参数

| 参数 | 适用命令 | 说明 |
|---|---|---|
| `--global` | add / import / update / rm / disable / enable | 操作全局 `~/.pi/agent/skills/` |
| `--project` | update / rm | 只操作当前项目副本 |
| `--force` | add / import / rm / disable / update / import --catalog | 覆盖已存在副本、手写目录、本地修改，或补录版本 |
| `--dry-run` | add / import | 只拉取并预览，不落盘 |
| `--with-deps` | add | 递归安装 catalog `requires` |
| `--check` | update | 只比较版本 |
| `--all` | update | 更新全部已安装技能 |
| `--disabled` | rm | 删除停用副本 |
| `--fix` | doctor | 删除断链 |
| `--catalog` / `--register` | import | 安装后写入 catalog |

## 配置

### catalog 条目

```json
{
  "name": {
    "src": "https://github.com/user/skill-repo.git",
    "description": "一句话说明",
    "requires": ["another-skill"]
  }
}
```

| 字段 | 必填 | 说明 |
|---|---|---|
| `src` | 是 | git URL、tar/zip URL、单个 `SKILL.md` URL、本地绝对路径或本地压缩包 |
| `description` | 否 | 展示在列表与搜索里 |
| `requires` | 否 | 其他 catalog 名字，安装时可检查/一并安装 |

catalog 文件默认在 `~/.pi/agent/skills.json`；它不会被 Pi 加载。

### 安装标记

每个由本扩展安装的目录都有隐藏文件 `.skill-catalog.json`：

```json
{
  "name": "answer-me-with-html",
  "src": "https://github.com/QingYunA/answer-me-with-html.git",
  "scope": "project",
  "installedAt": "2026-12-15T10:37:32.371Z",
  "digest": "sha256 of SKILL.md",
  "version": { "kind": "git", "value": "commit sha" }
}
```

- `digest` 用于检测安装后的本地修改
- `version` 用于 `update --check`；本地源记录 sha256，HTTP 源记录 ETag/Last-Modified
- 旧版本安装没有这两个字段，`update <name> --force` 一次即可补录

## 文件布局

```text
~/.pi/agent/
├── skills.json                  catalog，Pi 不读取
├── skills/<name>/               全局已启用副本
├── skills-disabled/<name>/      全局停用副本
└── .skill-catalog.lock          变更锁

<project>/.pi/
├── skills/<name>/               项目已启用副本
├── skills-disabled/<name>/      项目停用副本
└── skills.lock?                 尚未实现（见路线图）
```

所有安装都是**真实副本**，不使用共享 store 或符号链接；每个 scope 独立，删除/移动一个项目不会影响其他项目。

## 工作原理

```mermaid
flowchart LR
    A[catalog skills.json] --> B[/skills add/import/]
    B --> C{fetch}
    C -->|git| D[clone --depth 1]
    C -->|http| E[stream download]
    C -->|local| F[copy]
    D & E & F --> G[staging + marker]
    G --> H[atomic rename]
    H --> I[skills/ or skills-disabled/]
```

| 模块 | 职责 |
|---|---|
| `index.ts` | 命令解析、调度、注册 |
| `lib.ts` | catalog、扫描、marker、安装/移动 |
| `fetch.ts` | 下载、克隆、流式进度、版本探测 |
| `install.ts` | 安装、导入、预览、依赖 |
| `manage.ts` | 删除、停用、启用 |
| `browse.ts` | 多选浏览器流程 |
| `views.ts` | list / installed / info / search |
| `update.ts` | update 与 `--check` |
| `doctor.ts` | 健康检查与 `--fix` |
| `lock.ts` | 变更锁 |
| `progress.ts` / `select.ts` | 进度条与多选组件 |
| `types.ts` | 共享上下文类型 |

更细的字段语义、边界情况和历史设计见 [docs/REFERENCE.md](docs/REFERENCE.md)。

## 安全性

- **只碰自己装的东西**：没有 marker 的真实目录，`rm` / `update` / `disable` 一律拒绝，除非 `--force`
- **不覆盖本地修改**：`SKILL.md` 与安装时 digest 不符时，update 默认跳过
- **原子落盘**：正文与 marker 一起写入 staging 再 rename；失败会尝试恢复上一份
- **串行变更**：一个 agent dir 一把锁，避免两个会话交错写入
- **一次性 reload**：批量操作结束才 reload；全部失败不 reload
- **来源可追踪**：marker 记录 `src`、scope、时间、digest 和版本，`info` 可查

## 测试

```bash
bash tests/run.sh              # 全部套件（含网络）
bash tests/run.sh offline      # 同上，禁用网络
bash tests/run.sh index        # 单个套件：select | disable | lock | fetch | index
bash tests/run.sh typecheck    # tsc --noEmit，对宿主真实 .d.ts
```

当前测试规模：

| 套件 | 检查数 | 说明 |
|---|---:|---|
| `select` | 33 | 筛选、排序、选择、安装/删除/启用/停用按键、渲染 |
| `disable` | 20 | 移动/恢复、marker、scope、`--force`、原子 staging |
| `lock` | 5 | 争用、释放、旧锁回收 |
| `fetch` | 17 | 真实 git clone、归档下载、进度、安装/卸载 |
| `integration` | 189 在线 / 183 离线 | 全部命令、catalog 写入、依赖、预览、update、doctor、JSON |

`offline` 模式使用本地 fixture，不访问 GitHub；`fetch` 套件会跳过。测试全部在临时 agent dir 中运行，不碰真实 catalog 与技能目录。

## 项目结构

```text
skill-catalog/
├── index.ts               命令入口
├── lib.ts                 核心文件系统与 catalog
├── fetch.ts               下载/克隆/版本探测
├── install.ts             安装、导入、预览、依赖
├── manage.ts              删除、停用、启用
├── browse.ts              多选浏览器
├── views.ts               list/installed/info/search
├── update.ts              update/--check
├── doctor.ts              体检
├── lock.ts                变更锁
├── progress.ts            进度条
├── select.ts              多选组件
├── types.ts               共享类型
├── tests/                 测试与运行器
├── docs/REFERENCE.md      深度参考
├── package.json
├── LICENSE
└── README.md
```

## 路线图

- [x] catalog、安装/导入、多选、进度条、自动 reload
- [x] 停用/启用、依赖、`--dry-run`、筛选/排序
- [x] 版本追踪、`update --check`、本地修改保护
- [x] `doctor`、`--json`、`rm --disabled`
- [x] 原子安装、变更锁、离线测试、类型检查
- [ ] 项目锁文件 `.pi/skills.lock.json` + `sync`
- [ ] update 前备份与 `rollback`
- [ ] `catalog set`（编辑已有条目的 src/description/requires）
- [ ] 整树 digest（目前只检测 `SKILL.md` 的本地修改）

## 贡献

欢迎 issue 和 PR。提交前请运行：

```bash
bash tests/run.sh offline
bash tests/run.sh typecheck
```

约定：

- 所有文件系统写入集中在 `lib.ts` / `manage.ts`，命令层只做参数与展示
- 新行为要有对应测试；网络相关测试放在可跳过路径里
- 不引入运行时依赖；宿主提供的 `@earendil-works/pi-tui` 不写进 `dependencies`
- 用户可见输出保持简洁，批量结果用多行消息，不要塞进 toast

## 许可证

本项目采用 [MIT License](LICENSE)。

## 致谢

- [Pi Coding Agent](https://github.com/earendil-works/pi) 提供扩展运行时与 UI 组件
- [shields.io](https://shields.io/) 提供徽章
- 所有把技能开源出来的人：没有 `SKILL.md`，这个目录没有内容可装

---

<div align="center">

如果这个扩展帮你少手工复制几次技能，欢迎点一个 ⭐️。

</div>
