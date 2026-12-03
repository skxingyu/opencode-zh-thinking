/**
 * chinese-mode —— opencode 中文模式插件（V2 移植版）
 *
 * 原插件：https://github.com/skxingyu/opencode-zh-thinking（V1 插件 API）
 * 本文件按 OpenCode V2 插件 API 重写：
 * - V1: 默认导出一个返回 hook 对象的函数，使用 experimental.chat.system.transform
 * - V2: Plugin.define + setup(ctx)，使用 ctx.session.hook("context") 修改 event.system
 *
 * 功能：
 * - 每次主对话模型请求组装 system prompt 时，在末尾追加中文回复/思考指令；
 *   标题、压缩、临时生成等辅助请求不会注入（V2 的 context hook 只覆盖主对话）；
 * - 回复 / 思考 / 工具区域可独立开关；
 * - enhanced 强化段用于对抗英文工具输出导致的思考语言漂移；
 * - 状态存于 ~/.config/opencode/chinese-mode.json，每次请求前重新读取，切换即时生效；
 * - 通过插件注册的 /chinese 命令切换，无需 PowerShell 或外部脚本。
 */

import { Plugin } from "@opencode/plugin"
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"

// 状态文件路径（与 /chinese 命令共享）
const STATE_FILE = join(homedir(), ".config", "opencode", "chinese-mode.json")

/** 状态结构：enabled 为总开关；reply/thinking/tools 为各区域注入开关；enhanced 为强化段开关 */
type State = {
  enabled: boolean
  reply: boolean
  thinking: boolean
  tools: boolean
  enhanced: boolean
}

/**
 * 默认状态：总开关开启；回复与思考注入中文指令；强化段开启；
 * 工具区域默认不注入（保持模型自然行为，防止工具调用出错）。
 */
const DEFAULT_STATE: State = { enabled: true, reply: true, thinking: true, tools: false, enhanced: true }

// 状态文件很小，但 hook 会在每次模型请求前执行；缓存 mtime + size，
// 文件未变化时不重复读取和解析。
let cache: { key: string; state: State } | undefined

/** 读取状态文件；文件缺失或损坏时静默回退到默认值，不影响正常会话 */
function loadState(): State {
  try {
    if (!existsSync(STATE_FILE)) return { ...DEFAULT_STATE }

    const stat = statSync(STATE_FILE)
    const key = `${stat.mtimeMs}:${stat.size}`
    if (cache?.key === key) return { ...cache.state }

    const raw = JSON.parse(readFileSync(STATE_FILE, "utf8")) as Partial<State>
    const state: State = {
      // 缺省时保持“开启”，与 V1 脚本的默认值一致（原实现用 === true，会把旧格式文件误判为关闭）。
      enabled: raw.enabled !== false,
      reply: raw.reply !== false,
      thinking: raw.thinking !== false,
      tools: raw.tools === true,
      enhanced: raw.enhanced !== false,
    }
    cache = { key, state }
    return { ...state }
  } catch {
    return { ...DEFAULT_STATE }
  }
}

/** 写回状态文件，供下一次 LLM 请求读取 */
function saveState(state: State): void {
  mkdirSync(dirname(STATE_FILE), { recursive: true })
  // 先写临时文件再 rename，避免并发切换时读到半截 JSON。
  const temp = `${STATE_FILE}.${process.pid}.tmp`
  writeFileSync(temp, `${JSON.stringify(state, null, 2)}\n`, "utf8")
  renameSync(temp, STATE_FILE)
  cache = undefined
}

/** 生成与原 PowerShell 脚本一致的中文状态行 */
function statusLine(state: State): string {
  const mode = state.enabled ? "已开启" : "已关闭"
  const areas: string[] = [
    state.reply ? "回复=中文" : "回复=不注入",
    state.thinking ? "思考=中文" : "思考=不注入",
  ]
  if (state.thinking) areas.push(state.enhanced ? "防漂移强化=开" : "防漂移强化=关")
  areas.push(state.tools ? "工具=中文" : "工具=默认")

  if (state.enabled) return `中文模式: ${mode} (${areas.join(", ")})`
  // 关闭时也显示配置，方便用户确认重新开启后的行为；明确标注当前不生效。
  return `中文模式: ${mode} (配置: ${areas.join(", ")}；当前不生效)`
}

/** 解析 /chinese 参数并更新状态 */
function applyAction(raw: string): { state: State; message: string } {
  const action = (raw.trim() || "toggle").toLowerCase()
  const state = loadState()

  switch (action) {
    case "on":
      state.enabled = true
      break
    case "off":
      state.enabled = false
      break
    case "tools-on":
      state.tools = true
      state.enabled = true
      break
    case "tools-off":
      state.tools = false
      break
    case "enhanced-on":
      state.enhanced = true
      state.enabled = true
      break
    case "enhanced-off":
      state.enhanced = false
      break
    case "status":
      break
    case "toggle":
      state.enabled = !state.enabled
      break
    default:
      return {
        state,
        message: `未知参数: ${raw.trim()}。用法: /chinese [on|off|status|tools-on|tools-off|enhanced-on|enhanced-off]，无参数时为切换开关。`,
      }
  }

  saveState(state)
  return { state, message: statusLine(state) }
}

// ---- 基础指令（简短正向，参考 dsh-chinese-mode 的实测有效文案，
//      并融入旧方案的“不受上下文语言影响”语义）----
const TEXT_REPLY = "回复始终使用简体中文（代码、命令、路径、配置键、专有名词保留原文）。"
const TEXT_THINKING =
  "思考过程始终使用简体中文；即使工具返回英文结果或上下文包含大量英文，思考也必须保持中文，不得切换。"
const TEXT_TOOLS =
  "工具调用的说明、进度更新等可见文本使用简体中文；代码、命令、路径、配置键、工具与 API 名称保留原文。"

// ---- 强化段（源自原仓库三层防护的实测精华：
//      中文引导语锚定思考链开头，是对抗语言漂移最有效的手段）----
const TEXT_ENHANCED = [
  "【思考语言纪律】",
  '- 每段思考以中文引导语开头（如"让我分析一下""先看一下问题""我来梳理一下"），禁止以 Let me / The user / I need to 等英文开头。',
  "- 分析工具输出时用中文归纳要点，不要用英文复述工具结果。",
  "- 一旦发现自己开始用英文思考，立即切回中文。",
  "正确示例：思考：用户问 TypeScript 是什么，我来梳理一下……",
  "错误示例：思考：The user is asking about TypeScript...（禁止）",
].join("\n")

export default Plugin.define({
  id: "chinese-mode",
  async setup(ctx) {
    // 每次主对话模型请求前组装 system prompt 时注入中文指令（对应 V1 的
    // experimental.chat.system.transform，但 V2 使用 context hook）。
    await ctx.session.hook("context", (event) => {
      const state = loadState()
      if (!state.enabled) return

      // 按区域开关拼接注入文案，追加到 system prompt 末尾（紧邻对话，遵循度高）
      const parts = [
        ...(state.reply ? [TEXT_REPLY] : []),
        ...(state.thinking ? [TEXT_THINKING] : []),
        // 强化段依附于思考区域：思考关闭时强化段无意义，一并跳过
        ...(state.thinking && state.enhanced ? [TEXT_ENHANCED] : []),
        ...(state.tools ? [TEXT_TOOLS] : []),
      ]
      if (parts.length === 0) return

      event.system.push({
        type: "text",
        text: parts.join("\n"),
        // 该段内容只在切换状态后变化，标记为可缓存提示段。
        cache: { type: "ephemeral" as const },
      })
    })

    // 注册 /chinese 命令（V1 通过 commands/chinese*.md + PowerShell 脚本实现；
    // 这里改用 V2 命令 API，跨平台且无需外部脚本）。
    await ctx.command.transform((editor) => {
      editor.add({
        name: "chinese",
        description: "切换中文模式（思考/回复中文注入开关）",
        execute: async ({ sessionID, prompt, delivery }) => {
          const { message } = applyAction(prompt.text)
          await ctx.session.prompt({
            ...prompt,
            sessionID,
            text: `用户执行了 /chinese 命令来切换 opencode 中文模式，下面是切换脚本的输出：\n\n${message}\n\n请根据上面的输出，用一句简短的中文向用户确认当前中文模式的状态。不要执行任何其他操作，不要输出多余内容。`,
            delivery,
          })
        },
      })
    })
  },
})
