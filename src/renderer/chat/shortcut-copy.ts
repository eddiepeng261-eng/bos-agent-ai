import { useTranslation } from "react-i18next";

const zh = {
  reference: "引用", referenceApps: "引用与应用", commands: "命令与 Skill", mcp: "MCP 服务",
  searching: "正在搜索会话…", unavailable: "会话搜索暂不可用", capturing: "正在准备会话引用…",
  add: "添加附件…", picker: "从本机选择文件 · 与 + 使用同一个文件选择器",
  draftFile: "文件 · 当前草稿附件", workFile: "文件 · 当前 Work 附件", chatFile: "文件 · 当前 Chat 附件",
  browser: "应用 · 内置浏览器 · @Browser", computer: "应用 · 本机 · @Computer",
  chrome: "应用 · 扩展未连接",
  appMode: "应用 · 当前模式不可用",
  captureFailed: "无法引用该会话。请移除草稿中的引用后重试。",
  configuredServices: "已配置的服务 · 可用优先",
  resultCount: (count: number) => `${count} 项结果`,
  emptyWorkCount: "0 项结果 · 当前 Work 引用",
  noReferences: (keyword: string) => `未找到与「${keyword}」匹配的引用`,
  tryWorkReference: "试试当前 Work 中的其他名称或标题。",
  tryReference: "试试其他名称或标题。",
  commandHints: {
    plan: "切换到 Plan 模式", ask: "切换到 Ask 模式",
    init: "预填 AGENTS.md 起草提示词", review: "预填只读评审提示词",
    compact: "压缩上下文 · 保留可见聊天记录", status: "显示模式、权限、模型和分支",
  },
  chat: "Chat", work: "Work", conversation: "会话", empty: "没有匹配结果",
  skillDisabled: "Skill 已停用", skillUnavailable: "Skill 不可用",
  mcpDisabled: "服务已停用", mcpExpired: "连接已过期",
  mcpReconnect: "尚未连接",
  mcpMode: "当前模式无法使用 MCP",
  mcpAuthorized: "已连接 · 可用", mcpUnverified: "已配置 · 连接未验证",
};
const en: typeof zh = {
  reference: "References", referenceApps: "References & apps", commands: "Commands & skills", mcp: "MCP services",
  searching: "Searching conversations…", unavailable: "Conversation search is unavailable", capturing: "Preparing conversation reference…",
  add: "Add attachment…", picker: "Choose a local file · Same file picker as +",
  draftFile: "File · Current draft attachment", workFile: "File · Current Work attachment", chatFile: "File · Current Chat attachment",
  browser: "App · Built-in browser · @Browser", computer: "App · This computer · @Computer",
  chrome: "App · Extension not connected",
  appMode: "App · Unavailable in this mode",
  captureFailed: "Could not reference this conversation. Remove the reference from the draft and try again.",
  configuredServices: "Configured services · Available first",
  resultCount: (count) => `${count} ${count === 1 ? "result" : "results"}`,
  emptyWorkCount: "0 results · Current Work references",
  noReferences: (keyword) => `No references found for “${keyword}”`,
  tryWorkReference: "Try another name or title in this Work.",
  tryReference: "Try another name or title.",
  commandHints: {
    plan: "Switch to Plan · Optional text to send", ask: "Switch to Ask · Optional text to send",
    init: "Prefill a prompt to draft AGENTS.md", review: "Prefill a read-only review prompt",
    compact: "Compact context · Keep visible chat history", status: "Show mode, permissions, model and branch",
  },
  chat: "Chat", work: "Work", conversation: "Conversation", empty: "No matching results",
  skillDisabled: "Skill disabled", skillUnavailable: "Skill unavailable",
  mcpDisabled: "Disabled", mcpExpired: "Connection expired",
  mcpReconnect: "Not connected",
  mcpMode: "MCP is unavailable in this mode",
  mcpAuthorized: "Connected · Available", mcpUnverified: "Configured · Connection unverified",
};
export type ShortcutCopy = typeof zh;
export function useShortcutCopy(): ShortcutCopy {
  return useTranslation().i18n.language?.startsWith("zh") ? zh : en;
}
