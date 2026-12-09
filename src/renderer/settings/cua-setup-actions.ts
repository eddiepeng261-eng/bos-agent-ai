import type { SessionSummary } from "../../shared/workspace";
import type { DesktopController } from "../useDesktop";

/** The Workspace owns this identity; no localStorage pointer or title matching. */
export function latestCuaConfiguration(sessions: readonly SessionSummary[]): SessionSummary | null {
  return sessions.reduce<SessionSummary | null>((latest, session) =>
    session.kind === "work" && session.purpose === "computer-use-setup" && !session.archivedAt &&
    (!latest || session.createdAt > latest.createdAt) ? session : latest, null);
}

export function isCuaSetupActive(agent: { busy: boolean; admission?: unknown } | undefined): boolean {
  return !!(agent?.busy || agent?.admission);
}

export const cuaResumePrompt = "请从本配置会话上次未完成的步骤继续。先重新读取安装和实际权限状态，不把我返回应用当成已经授权；不重装已有可用环境，不重放上次结果未知的输入。配置、Driver 操作与可选实时预览分别报告。仍需我授权时说明具体入口并等待，不循环请求。";

/** Resume the persisted task; opening is not permission or a second queued turn. */
export async function resumeCuaWork(options: {
  desktop: Pick<DesktopController, "workspaceAction" | "exitDraft" | "agentStore" | "agentAction" | "getDraft" | "updateDraft">;
  sessionId: string;
  prompt: string;
  onOpened: () => void;
  openFailed: string;
  draftChanged: string;
}): Promise<void> {
  const { desktop, sessionId, prompt } = options;
  const previousDraft = desktop.getDraft(sessionId);
  const opened = await desktop.workspaceAction({ action: "open", sessionId });
  if (!opened) throw new Error(options.openFailed);
  desktop.exitDraft();
  options.onOpened();
  if (isCuaSetupActive(desktop.agentStore.getState().agents[sessionId])) return;
  if (desktop.getDraft(sessionId) !== previousDraft || (previousDraft && previousDraft !== prompt))
    throw new Error(options.draftChanged);
  desktop.updateDraft(sessionId, prompt, { sync: true });
  await submitCuaWork(desktop, sessionId, prompt);
}

/** Only an explicit Start/Continue invokes this; failures preserve the draft. */
export async function submitCuaWork(
  desktop: Pick<DesktopController, "agentAction" | "getDraft" | "updateDraft">,
  sessionId: string,
  prompt: string,
): Promise<string> {
  const requestId = crypto.randomUUID();
  await desktop.agentAction({
    action: "prompt", sessionId, text: prompt,
    requestId, mode: "agent", strategy: "single", rejectIfBusy: true,
    attachmentIds: [], folderIds: [],
  });
  // A late reply must not erase input the user edited while admission was pending.
  if (desktop.getDraft(sessionId) === prompt)
    desktop.updateDraft(sessionId, "", { sync: true });
  return requestId;
}
