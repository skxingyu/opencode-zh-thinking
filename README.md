# OpenCode 中文思考 (opencode-zh-thinking)

让 OpenCode AI 编程助手使用简体中文思考和回复。方案 A（提示词注入）提供原版、V1 更新版和 V2 版三个实现，另有方案 B（翻译代理）作为传输层兜底，可按需选择或组合使用。

> **OpenCode 2 用户请直接看下方「方案 A V2 版：plugin-v2」章节**；V1 章节中的插件、命令和脚本在 V2 上不兼容。
>
> 本地 Ollama 下个腾讯 hy0.8B 的翻译模型，快速好用；翻译就是最稳的。

## 方案对比

| | **方案 A 原版：提示词替换** | **方案 A 更新版：chinese-mode 插件（V1）** | **方案 A V2 版：plugin-v2（OpenCode 2，推荐）** | **方案 B：翻译代理** |
|---|---|---|---|---|
| **原理** | 替换系统 prompt 为全中文 + 三层防护指令 | V1 hook `experimental.chat.system.transform` 向 system prompt 末尾注入语言指令 | V2 `Plugin.define` + `ctx.session.hook("context")` 注入语言指令 | 在 HTTP 代理层拦截 SSE 事件流，将英文 reasoning 实时翻译为中文 |
| **侵入性** | 需修改 opencode.json 配置 | 复制插件、命令和脚本 + 注册 | 复制 1 个插件目录 + 注册 | 零配置，启动代理即可 |
| **可开关** | ❌ 写死在配置里 | ✅ `/chinese-*` 固定命令 | ✅ `/chinese` 即时切换，无需重启 | 启动/停止代理 |
| **稳定性** | ⚠️ 在大量英文注入和多轮对话后容易失效 | ✅ 融合原版三层防护精华的防漂移规则 | ✅ 同 V1 防漂移规则，使用官方 V2 hook | ✅ 稳定：直接翻译，不受 prompt 漂移影响 |
| **维护成本** | 高（需跟随 opencode 版本维护翻译版 prompt） | 低 | 低 | 中 |
| **适用范围** | 仅影响 AI 内部的思考过程 | OpenCode 1 全部 agent | OpenCode 2 全部 agent | 可作用于任何 SSE 驱动的 AI 前端 |

> **关键结论**：任何通过提示词强制中文思考的方案，在大量英文工具输出、代码上下文注入、长多轮对话之后，AI 都容易切回英文。**V1/V2 更新版通过「中文引导语锚定」在提示词层对抗漂移；方案 B 从传输层直接翻译，最稳但需要额外进程。三者可叠加使用。**

---

## 方案 A 更新版：chinese-mode 插件（V1）

> 本节仅适用于 OpenCode 1。OpenCode 2 的插件 API 不兼容，请使用下方的「方案 A V2 版」。

这是对原版方案 A 的升级：移植 DeepSeek Harness 的 [dsh-chinese-mode](https://github.com/dawnliming/dsh-chinese-mode)，并把原版三层防护中实测最有效的部分融入插件注入文案。相对原版的核心改进：

- **可开关**：`/chinese-*` 固定命令即时切换，无需重启、不写死配置
- **免维护**：不替换内置 system prompt，跟随 opencode 版本升级无需维护翻译版
- **保留防漂移精华**：原版第三层 workflow.md 的「中文引导语锚定」「工具输出后保持中文」「正反示例」全部内置为强化段

### 原理

通过 opencode 官方插件 hook `experimental.chat.system.transform`，在**每次对话模型请求**组装 system prompt 时实时计算并追加语言指令到末尾（紧邻对话，遵循度高）。状态存于 JSON 文件，插件每次请求前重新读取，因此切换即时生效、无需重启。

注入内容分层：

```
┌──────────────────────────────────────────────┐
│ 基础指令                                      │
│  回复始终使用简体中文（代码/命令/路径保留原文）   │
│  思考过程始终使用简体中文（不受上下文语言影响）    │
├──────────────────────────────────────────────┤
│ 强化段 enhanced（默认开启，源自原版三层防护）     │
│  · 每段思考以中文引导语开头（锚定思维链语言）      │
│  · 禁止 Let me / The user 等英文思考开头        │
│  · 工具输出用中文归纳，不复述原文                 │
│  · 发现英文思考立即切回 + 正反示例                │
└──────────────────────────────────────────────┘
```

### 安装

> 本节面向人类用户与 AI Agent：按步骤顺序执行即可完成安装。若你是 AI Agent，请将本节视为可执行的操作清单——逐步执行、逐步验证，修改 `opencode.json` 时只做增量合并、保留文件中的现有内容。

#### 前置条件

- opencode 已安装且能正常启动（需要支持 `experimental.chat.system.transform` hook 的 OpenCode 1，建议 ≥ 1.17）
- **所有平台都需要 PowerShell 7（`pwsh`）**，包括 Linux / macOS；Windows 用户**不要**使用系统自带的 Windows PowerShell 5.1（`powershell.exe`）
- 全局配置目录为 `~/.config/opencode/`（Windows 下同样是 `%USERPROFILE%\.config\opencode\`，**不是** `~/.opencode/`）
- 如果你的 OpenCode 是 2.x，请跳过本节，直接看「方案 A V2 版」；V2 版不需要 PowerShell

#### 第 1 步：复制插件、命令和脚本

把仓库中的插件、命令文件和脚本复制到全局配置目录。**目标子目录可能不存在，必须先创建**：

| 仓库文件 | 目标位置 |
|---|---|
| `plugin/chinese-mode.ts` | `~/.config/opencode/plugins/chinese-mode.ts` |
| `commands/chinese-*.md`（8 个固定动作命令） | `~/.config/opencode/commands/` |
| `scripts/chinese-mode.ps1` | `~/.config/opencode/chinese-mode.ps1` |

Linux / macOS / Git Bash（需 pwsh）：

```bash
mkdir -p ~/.config/opencode/plugins ~/.config/opencode/commands
cp plugin/chinese-mode.ts     ~/.config/opencode/plugins/
cp commands/chinese-*.md      ~/.config/opencode/commands/
cp scripts/chinese-mode.ps1   ~/.config/opencode/
```

Windows (PowerShell 7)：

```powershell
New-Item -ItemType Directory -Force "$HOME\.config\opencode\plugins", "$HOME\.config\opencode\commands" | Out-Null
Copy-Item plugin\chinese-mode.ts   "$HOME\.config\opencode\plugins\"
Copy-Item commands\chinese-*.md     "$HOME\.config\opencode\commands\"
Copy-Item scripts\chinese-mode.ps1 "$HOME\.config\opencode\"
```

#### 第 2 步：在全局 opencode.json 中注册插件

编辑 `~/.config/opencode/opencode.json`（不存在则创建），在顶层 `plugin` 数组中加入一项 `"./plugins/chinese-mode.ts"`。该路径是**相对于 opencode.json 所在目录**解析的。

合并示例（只展示相关字段，你已有的其他插件保持不动）：

```json
{
  "plugin": [
    "./plugins/chinese-mode.ts"
  ]
}
```

> ⚠️ **这一步不能省略**：opencode 只自动发现项目级 `.opencode/plugin(s)/` 目录；放在 `~/.config/opencode/plugins/` 的文件如果未显式注册，会被**静默忽略**（不报错、不加载、无任何日志提示）。这是安装失败的最常见原因。

#### 第 3 步：重启 opencode 并验证

1. 完全退出并重新启动 opencode（插件与命令都在启动时加载，运行中不会热加载）
2. 在输入框执行 `/chinese-status`
3. 预期输出：`中文模式: 已开启 (回复=中文, 思考=中文, 防漂移强化=开, 工具=默认)`

### 故障排查

| 现象 | 原因与处理 |
| --- | --- |
| 提示 `Command not found: "chinese-status"` | `commands/chinese-*.md` 未就位，或修改后未重启 opencode |
| `/chinese-*` 能切换但模型行为无变化 | 检查 `opencode.json` 的 `plugin` 数组中是否存在 `"./plugins/chinese-mode.ts"`，且路径拼写正确 |
| 切换脚本报错 | 所有平台确认 pwsh 7 已安装（`pwsh -v`）；检查 `~/.config/opencode/` 目录可写 |
| 注入了中文指令但偶尔仍用英文思考 | 属模型侧遵从度波动，可叠加方案 B（翻译代理）兜底 |

### Windows 环境建议：优先 pwsh 7，系统编码改为 UTF-8

> 背景：早期版本在中文 Windows（系统区域「简体中文」，控制台代码页 `chcp` 936 / GBK）下，`/chinese` 输出曾出现乱码。根因是 PowerShell 的 stdout 编码跟随系统代码页以 GBK 写出，而 opencode 按 UTF-8 解读导致不一致。现已修复（见更新说明 2026-08-28）。为避免再次踩坑，建议 Windows 用户做以下两点：

**① 使用 PowerShell 7（`pwsh`）而不是 Windows PowerShell 5.1**

- 脚本在输出前已强制 `[Console]::OutputEncoding = UTF8`，并兼容 5.1（含 UTF-8 BOM），但 **5.1 仍不推荐**：
  - 5.1 解析无 BOM 的 UTF-8 源文件时按 ANSI(GBK) 处理，历史版本（修复前）会直接 `ParserError` 崩溃
  - 5.1 不支持部分现代语法，且维护状态（随 Windows 冻结），新代码不会为其优化
- 安装 pwsh 7：`winget install Microsoft.PowerShell`，然后确认 `pwsh -v` 可用

**② 将系统/终端编码从 GBK（代码页 936）改为 UTF-8**

推荐让终端统一走 UTF-8，从源头消除编码不一致：

```powershell
# 方式一：仅对当前终端临时生效（推荐，低风险）
chcp 65001

# 方式二：注册表开启「Beta：使用 Unicode UTF-8 提供全球语言支持」（Windows 10/11）
#   设置 → 时间与语言 → 语言 → 管理语言设置 → 更改系统区域设置
#   → 勾选「Beta: 使用 Unicode UTF-8 提供全球语言支持」→ 重启
#   注意：这会把系统 ANSI 代码页全局改为 65001，个别老软件（如部分 GBK 编码的文本程序）可能受影响
```

> 即便不修改系统编码，脚本也能正常输出（已强制 UTF-8）；此建议是进一步降低同类风险、让整个终端体验一致的可选优化。

### 卸载

1. 从 `opencode.json` 的 `plugin` 数组中删除 `"./plugins/chinese-mode.ts"`
2. 删除第 1 步复制的插件、`commands/chinese-*.md`、`chinese-mode.ps1`，以及状态文件 `~/.config/opencode/chinese-mode.json`
3. 重启 opencode

### 使用

```
/chinese-toggle       # 切换总开关（开 <-> 关）
/chinese-on           # 明确开启
/chinese-off          # 明确关闭
/chinese-status       # 查看当前状态
/chinese-enhanced-on  # 开启防漂移强化段（默认开启）
/chinese-enhanced-off # 关闭强化段（省 token 时用）
/chinese-tools-on     # 开启工具区域中文注入（默认关，避免影响工具调用）
/chinese-tools-off    # 关闭工具区域中文注入
```

### 设置项（~/.config/opencode/chinese-mode.json）

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `enabled` | `true` | 总开关；关闭后完全不注入 |
| `reply` | `true` | 回复区域中文指令 |
| `thinking` | `true` | 思考区域中文指令 |
| `enhanced` | `true` | 防漂移强化段（依附于 thinking） |
| `tools` | `false` | 工具区域中文注入（默认关） |

### 与自定义 agent 共存

hook 按插件注册顺序串行执行。若你同时使用「整体替换 system prompt」类插件（如极简 prompt 方案），请把 chinese-mode 注册在其**之后**，保证中文注入不被替换掉。

---

## 方案 A V2 版：plugin-v2（OpenCode 2 专用）

> **OpenCode 2 的插件 API 与 V1 不兼容。** 上面的 `plugin/chinese-mode.ts` 只能在 V1 运行；V2 请使用本节提供的 `plugin-v2/chinese-mode/index.ts`。
>
> 本节是 OpenCode 2 用户的推荐方案；安装前请先卸载/清理 V1 的插件和 `commands/chinese-*.md`，避免命令冲突。

### 与 V1 版的差异

| 项目 | V1 版 | V2 版 |
| --- | --- | --- |
| 插件入口 | 默认导出函数，返回 hook 对象 | `Plugin.define` + `setup(ctx)` |
| system prompt hook | `experimental.chat.system.transform` | `ctx.session.hook("context")` |
| 注入写法 | `output.system.push(string)` | `event.system.push({ type: "text", text })` |
| `/chinese` 切换命令 | `commands/chinese-*.md` + `chinese-mode.ps1` | `ctx.command.transform` 注册，无外部脚本 |
| 配置字段 | `plugin`（单数） | `plugins`（复数） |
| 状态文件 | `~/.config/opencode/chinese-mode.json` | 相同，可直接沿用 |
| 外部依赖 | 所有平台需要 PowerShell 7 | 需要 `@opencode/plugin`（由 OpenCode 运行时提供；必要时安装匹配版本） |

注入文案和状态字段与 V1 版保持一致；V2 的 `context` hook 只覆盖主对话请求，不覆盖标题、压缩、临时生成等辅助请求。`/chinese` 命令由插件本身注册，因此在 Windows / macOS / Linux / Android 上都不需要 PowerShell。

### 安装

#### 第 1 步：复制插件目录

V2 要求 `plugins` 中配置的本地路径是**目录**，所以复制整个 `plugin-v2/chinese-mode` 目录，而不是单个 `.ts` 文件：

```bash
mkdir -p ~/.config/opencode/plugins
cp -R plugin-v2/chinese-mode ~/.config/opencode/plugins/

# 如果 ~/.config/opencode 无法解析 @opencode/plugin：
# cd ~/.config/opencode && npm install @opencode/plugin@2.1.4
```

Windows（PowerShell 7）：

```powershell
New-Item -ItemType Directory -Force "$HOME\.config\opencode\plugins" | Out-Null
Copy-Item -Recurse plugin-v2\chinese-mode "$HOME\.config\opencode\plugins\"
```

安装后的文件应为：

```text
~/.config/opencode/plugins/chinese-mode/index.ts
```

#### 第 2 步：在全局 opencode.json 中注册插件

V2 使用 `plugins`（复数）字段，路径相对于 `opencode.json` 所在目录解析：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "./plugins/chinese-mode"
  ]
}
```

如果已经存在其他插件，只做增量合并，保留原有内容：

```json
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": [
    "已有的其他插件",
    "./plugins/chinese-mode"
  ]
}
```

> `opencode.v2.json.example` 默认使用全局安装路径 `./plugins/chinese-mode`。在仓库内直接试用时，把它复制为项目根目录的 `opencode.json`，并把路径改为 `./plugin-v2/chinese-mode`。

#### 第 3 步：重载并验证

保存配置后 OpenCode 会自动重载；也可以手动执行：

```bash
opencode reload
```

在 OpenCode 中执行：

```text
/chinese status
```

预期输出：

```text
中文模式: 已开启 (回复=中文, 思考=中文, 防漂移强化=开, 工具=默认)
```

也可以用 API 检查插件是否加载：

```bash
opencode api get /api/plugin
```

输出中应包含 `"id":"chinese-mode"` 且 `"state":{"status":"active"}`。

### 使用与设置项

V2 版 `/chinese` 支持与 V1 相同的全部参数（`on` / `off` / `status` / `tools-on` / `tools-off` / `enhanced-on` / `enhanced-off`），状态文件字段含义也不变。V1 使用 `/chinese-*` 固定命令，V2 使用 `/chinese <参数>`，两套命令不会同名冲突。

### 从 V1 升级

1. 删除旧的 `~/.config/opencode/plugins/chinese-mode.ts`（如果存在）；
2. 删除旧的 `~/.config/opencode/commands/chinese-*.md`（V1 固定命令）；
3. 删除旧的 `~/.config/opencode/chinese-mode.ps1`；
4. 从 `opencode.json` 的 V1 `plugin` 数组中删除 `"./plugins/chinese-mode.ts"`；
5. 按本节步骤安装 V2 版；
6. 执行 `opencode reload`。

状态文件 `~/.config/opencode/chinese-mode.json` 可以保留，V1/V2 格式兼容。V1 插件在 V2 中不会运行，但 V1 的 `commands/chinese-*.md` 会与 V2 的 `/chinese` 命名空间相邻，残留后容易混淆；升级时请一并删除。V1 和 V2 插件不要同时加载。

### V2 故障排查

| 现象 | 原因与处理 |
| --- | --- |
| `/chinese` 不存在 | 插件未加载：检查 `plugins` 中是否有 `"./plugins/chinese-mode"`，执行 `opencode api get /api/plugin` 确认 `chinese-mode` 为 `active`；若加载失败，检查 `~/.config/opencode` 是否能解析 `@opencode/plugin` |
| `/chinese` 执行了旧的 pwsh 命令 | 删除 `~/.config/opencode/commands/chinese-*.md` 后执行 `opencode reload` |
| 插件 active 但模型行为无变化 | 执行 `/chinese status` 确认总开关和区域开关；检查状态文件是否可写 |
| 与自定义 `/chinese` 命令冲突 | V2 插件会注册同名命令；删除或重命名用户自定义的 `/chinese` 命令 |

### V2 卸载

1. 从 `plugins` 数组中删除 `"./plugins/chinese-mode"`
2. 删除 `~/.config/opencode/plugins/chinese-mode/`
3. 可选：删除状态文件 `~/.config/opencode/chinese-mode.json`
4. 执行 `opencode reload`

---

## 方案 A 原版：提示词替换

> 本节配置面向 OpenCode 1。OpenCode 2 中 agent 配置字段为 `agents`，CLI 启动方式为 `opencode run --agent <name> "..."`；V2 用户优先使用上面的「方案 A V2 版」。

### 解决的问题

OpenCode 默认的 system prompt 是英文的，当工具返回大量英文结果时，AI 的**内部思考过程**容易切换到英文。这个配置包通过三层防护机制，强制 AI 保持中文思考。

### 三层防护机制

```
┌─────────────────────────────────────────────┐
│  第一层：替换系统提示词 (prompt)              │
│  build-zh.txt / compose-zh.md               │
│  用全中文提示词替换默认英文                   │
├─────────────────────────────────────────────┤
│  第二层：强化 instructions (AGENTS.md)         │
│  正反示例 + 思考规则 + 警示框                  │
├─────────────────────────────────────────────┤
│  第三层：后置补充指令                          │
│  workflow.md                                 │
│  专门针对工具调用后的语言切换问题                │
└─────────────────────────────────────────────┘
```

### 集成 superpowers-zh

compose agent 基于 [superpowers-zh](https://github.com/jnMetaCode/superpowers-zh) 技能系统（obra/superpowers 的中文增强 fork），提供专业工作流编排能力：

| 技能 | 场景 |
|------|------|
| brainstorming | 开始新任务时先头脑风暴，评估方案 |
| writing-plans / executing-plans | 多步骤任务的规划与执行 |
| systematic-debugging | 结构化 Bug 修复流程 |
| test-driven-development | 测试驱动开发纪律 |
| chinese-code-review | 中文项目的代码审查规范 |
| chinese-commit-conventions | 中文 commit message 规范 |
| chinese-documentation | 中文技术文档写作 |
| chinese-git-workflow | Gitee/Coding 等平台适配 |
| mcp-builder | MCP 服务器构建 |
| dispatching-parallel-agents | 并行子 agent 编排 |
| verification-before-completion | 完成前验证清单 |

技能系统通过 OpenCode 的 `plugin` 机制自动加载和注册。

### 文件说明

```
opencode-zh-thinking/
├── README.md                   # 本文件
├── LICENSE                     # MIT 许可证
├── opencode.v1.json.example    # V1 配置示例
├── opencode.v2.json.example    # V2 配置示例（全局安装路径）
├── AGENTS.md                   # 全局指令：语言要求 + 任务委托
├── instructions/
│   └── workflow.md             # 工具调用后的语言保持规则
├── plugin/
│   └── chinese-mode.ts         # V1：中文模式插件本体
├── plugin-v2/
│   └── chinese-mode/
│       └── index.ts            # V2：中文模式插件本体
├── commands/
│   └── chinese-*.md            # V1：/chinese-* 固定动作命令
├── scripts/
│   └── chinese-mode.ps1        # V1：状态切换脚本
└── prompts/
    ├── compose-zh.md           # compose 模式提示词（含 superpowers-zh 工作流）
    └── build-zh.txt            # build 模式完整中文翻译版
```

不包含任何 provider 或个人 MCP 配置——你可以按需集成到自己的配置中。

### 快速开始

#### 1. 复制配置文件

```bash
cp AGENTS.md ~/.config/opencode/
cp instructions/workflow.md ~/.config/opencode/instructions/
cp prompts/compose-zh.md ~/.config/opencode/prompts/
cp prompts/build-zh.txt ~/.config/opencode/prompts/
```

#### 2. 合并到你现有的 opencode.json

```json
{
  "default_agent": "build-zh",
  "agent": {
    "build-zh": {
      "description": "默认工作模式的中文版",
      "mode": "primary",
      "prompt": "（将 prompts/build-zh.txt 的全部内容粘贴到此）"
    },
    "compose": {
      "color": "#a7a3d8",
      "description": "基于 superpowers-zh 的 Compose 编排模式",
      "mode": "primary",
      "prompt": "（将 prompts/compose-zh.md 的全部内容粘贴到此）"
    }
  },
  "plugin": [
    "superpowers@git+https://github.com/jnMetaCode/superpowers-zh.git",
    "./plugins/chinese-mode.ts"
  ],
  "instructions": [
    "~/.config/opencode/AGENTS.md",
    "~/.config/opencode/instructions/workflow.md"
  ]
}
```

#### 3. 使用方式

```bash
# 默认（build-zh 模式）
opencode

# Compose 编排模式（带 superpowers-zh 技能）
opencode run --agent compose "你的任务"
```

#### 4. 在 OpenCode 中使用技能

```bash
# 列出可用技能
skill

# 加载技能
skill "superpowers:brainstorming"
skill "superpowers:chinese-code-review"
```

### 原理说明

OpenCode 的系统提示词按以下顺序组装：

1. **Header** — provider 简短标识（英文）
2. **Agent/Provider Instructions** — 被 `build-zh.prompt` 替换为中文
3. **Environment Context** — 系统信息（英文）
4. **Custom Instructions** — AGENTS.md + workflow.md

传统方法（如只修改 AGENTS.md）只能在第 4 层追加中文指令，但第 2 层的英文 prompt 仍然在开头。本方案通过**替换第 2 层为全中文**，从根源上解决了语言切换问题。

---

## 方案 B：翻译代理

### 解决的问题

方案 A（提示词替换）在以下场景中容易失效：
- 工具返回大量英文结果（代码分析、日志、文档）
- 多轮对话后 AI 回复逐渐偏离中文指令
- 模型升级或切换 provider 后 prompt 兼容性下降

翻译代理不依赖 AI 遵从语言指令，而是**在传输层直接拦截并翻译**。

### 架构

```
TUI ──▶ 翻译代理(8081) ──▶ OpenCode Server(4096)
                │
                ▼
          翻译引擎 (Ollama / 云端 API)
```

### 效果展示

![翻译代理效果](proxy-translator/screenshot.png)

*终端内英文提问 → 思考过程实时翻译为中文 → 中文回复，全程无需手动指定语言*

- 全量 HTTP 反向代理，修改连接地址即可接入
- 自动识别 SSE 事件流中的 reasoning 内容
- 实时翻译为中文，保留事件结构和顺序
- 支持本地 Ollama 和云端 API 两种翻译后端

### 预期成果

| 目标 | 说明 |
|------|------|
| **实时中文段落** | 英文思考按段落实时翻译为中文，逐段展示，不等 completion |
| **零配置接入** | 无需修改 OpenCode 配置或代码，只需将 TUI 连接到代理端口 |
| **事件完整性** | 所有 SSE 事件严格按原始顺序透传，翻译不会破坏 TUI 的状态机 |
| **优雅降级** | 翻译引擎不可用时自动回退到英文原文，TUI 功能不受影响 |
| **可插拔翻译后端** | 支持本地 Ollama 和云端 API 两种模式，用户可根据硬件条件和预算选择 |
| **通用架构** | 不绑定 OpenCode，任何 SSE 驱动的 AI 前端均可通过修改事件识别逻辑适配 |

### 快速开始

```bash
# 1. 进入翻译代理目录
cd proxy-translator/

# 2. 安装依赖
npm install

# 3. 拉取翻译模型
ollama pull kaelri/hy-mt2:1.8b

# 4. 启动代理
npm run dev

# 5. 连接 OpenCode
opencode --server http://localhost:8081
```

### 一键启动快捷键（推荐）

安装后只需输入 `oc` 即可一键启动全部组件：

```powershell
# 1. 一键安装
cd proxy-translator/
PowerShell -ExecutionPolicy Bypass -File setup.ps1

# 2. 之后在任何 PowerShell 中输入 oc
oc
```

`oc` 命令自动完成以下操作：
1. 检查 Node.js 和 OpenCode 是否安装
2. 启动 OpenCode Server（后台最小化）
3. 启动翻译代理（后台最小化）
4. 等待代理就绪后连接 TUI
5. 关闭 TUI 时自动保留后台服务（下次 `oc` 直接连接）

### 详细文档

见 [`proxy-translator/SUMMARY.md`](proxy-translator/SUMMARY.md)，包含：
- 架构设计与组件说明
- 翻译流程时序图
- 模型选择指南（含备选模型对比）
- 云端 API 集成方案（OpenAI / 通义千问 / DeepSeek）
- 通用适用性说明（适配其他 AI 工具）
- 性能与缓存机制
- 已知限制与后续优化

---

## 组合使用

三种实现不冲突，可以按需组合：

1. 用 **方案 A V2 版（OpenCode 2）** 或 **V1 更新版（OpenCode 1）** 作为日常主力：官方 hook 注入 + 即时开关 + 防漂移强化，覆盖绝大多数场景
2. 用 **方案 B（翻译代理）** 作为兜底：传输层直接翻译 reasoning，不依赖模型对指令的遵从
3. 方案 A 原版（全中文 persona 替换）已被更新版取代——其三层防护的精华（中文引导语锚定、工具输出后保持中文、正反示例）已融入更新版的强化段；仅在你希望彻底消除系统提示中的英文环境时才考虑

## 更新说明

### 2026-12-03

- **新增 OpenCode 2 移植版：`plugin-v2/chinese-mode/index.ts`**
  - 使用 V2 插件 API：`Plugin.define` + `setup(ctx)`
  - system prompt 注入改用 `ctx.session.hook("context")`，写入 `event.system.push({ type: "text", text })`
  - `/chinese` 改为 `ctx.command.transform` 注册，不再依赖 `commands/chinese-*.md` 和 PowerShell 脚本
  - 状态文件与 V1 版相同，仍为 `~/.config/opencode/chinese-mode.json`
- 新增 `opencode.v2.json.example`：使用 V2 的 `plugins`（复数）字段注册本地插件目录
- 新增 `LICENSE`：MIT License
- 已在 OpenCode v2.3.2 验证：插件状态 `active`，system prompt 注入和 `/chinese` 命令均正常
- **修复（2026-12-03）**：
  - V1 `/chinese` 改为 `/chinese-*` 固定动作命令，消除 `$ARGUMENTS` 的 shell 注入风险，并与 V2 `/chinese` 命名空间分离
  - V1 前置条件改为所有平台需要 pwsh 7；`chinese-mode.ps1` 使用正斜杠路径，修复 Linux/macOS 状态文件路径
  - `loadState` 缺省 `enabled` 时保持开启；状态读取增加 mtime/size 缓存，写入改为临时文件 + rename
  - V2 `/chinese` 保留 `prompt` 的附件/元数据；注入 part 增加 ephemeral 缓存标记
  - 方案 B 的 `opencode attach` 改为 `opencode --server`；方案 A 原版的 `opencode --agent` 改为 `opencode run --agent`
  - AGENTS.md 更新为 V2 的 `subagent` 工具，并说明 `researcher` 需自定义
  - `opencode.json.example` 重命名为 `opencode.v1.json.example`；`opencode.v2.json.example` 改为全局安装路径
  - README 增加 V2 对比、故障排查、卸载和 V1 升级清理步骤

### 2026-08-28

- **修复 Windows 中文环境下 `/chinese` 输出乱码**（感谢 [tttrove](https://github.com/tttrove) 反馈与提交 PR #2）
  - `scripts/chinese-mode.ps1` 开头（任何输出前）强制 `[Console]::OutputEncoding = UTF8`，解决系统代码页 936/GBK 下 stdout 编码不一致导致的乱码
  - `commands/chinese-*.md` 改为新起进程 `pwsh -NoProfile -ExecutionPolicy Bypass -File ...` 调用，保证编码设置在 writer 创建前生效
  - `scripts/chinese-mode.ps1` 添加 UTF-8 BOM，兼容 Windows PowerShell 5.1 手动执行
- **文档补充「Windows 环境建议」小节**：推荐使用 pwsh 7（而非 PowerShell 5.1），并给出将系统/终端编码从 GBK 改为 UTF-8 的两种方式

### 2026-08-21

- **新增方案 A 更新版：chinese-mode 插件**（推荐，取代原版方案 A 的日常用法）
  - 移植自 [dsh-chinese-mode](https://github.com/dawnliming/dsh-chinese-mode)，改用 opencode 官方插件 hook `experimental.chat.system.transform`
  - 融合原版三层防护的防漂移精华：中文引导语锚定、工具输出后保持中文、正反示例
  - 支持 `/chinese` 命令即时开关（on/off/status/tools-on/tools-off/enhanced-on/enhanced-off），无需重启
  - 分区域独立控制：回复 / 思考 / 工具各自开关，工具区域默认关闭避免干扰工具调用
  - 新增文件：`plugin/chinese-mode.ts`、`commands/chinese-*.md`、`scripts/chinese-mode.ps1`
- **安装文档重写为 Agent 友好的操作清单**：前置条件、分平台复制命令（先建目录）、注册步骤与失败原因、重启验证、故障排查表、卸载步骤
- **更新 `opencode.v1.json.example`**：加入全局插件的正确注册方式（`./plugins/chinese-mode.ts`）
  - 重要发现：opencode 只自动发现项目级 `.opencode/plugin(s)/` 目录，全局插件必须在 `plugin` 数组显式注册才会加载（否则静默忽略）
- 翻译代理（proxy-translator）无变动

## 许可证

本项目采用 [MIT License](LICENSE)。

Copyright (c) 2026 skxingyu, Rhodestexas and contributors。
