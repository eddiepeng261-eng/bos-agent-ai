import type { OrchestrationCommand, OrchestrationResult } from "../../shared/orchestration";
import type { OmpSubagentProjection } from "./subagent-projection";

/** Keep routing and ownership checks identical for normal and control IPC. */
export async function executeSubagentOrchestration(command: OrchestrationCommand, dependencies: {
  projection: OmpSubagentProjection;
  session(id: string): Promise<{ kind: string } | undefined | null>;
  interrupt(id: string): Promise<boolean>;
  readSdkRound?(command: Extract<OrchestrationCommand, { action: "readSdkRound" }>): Promise<OrchestrationResult["sdkRoundBody"]>;
}): Promise<OrchestrationResult> {
  if (command.action === "readSdkRound") {
    if (!dependencies.readSdkRound)
      throw new Error("该会话未提供子 Agent SDK 历史读取。");
    return { snapshots: [], sdkRoundBody: await dependencies.readSdkRound(command) };
  }
  if (command.action === "readResult")
    return { snapshots: [], resultBody: await dependencies.projection.readResult(command) };
  if (command.action === "stopRoot") {
    const rootRecord = await dependencies.session(
      command.rootSessionId,
    );
    if (!rootRecord || rootRecord.kind !== "work")
      throw new Error("找不到任务或任务没有归属。");
    const active = dependencies.projection.snapshotNow().some(
      (snapshot) => snapshot.workflow.rootSessionId === command.rootSessionId &&
        snapshot.tasks.some((task) => !["succeeded", "failed", "cancelled", "interrupted"].includes(task.status)),
    );
    if (!active) throw new Error("没有正在执行的 Agent。");
    // OMP's per-worker stop RPC can wait for a worker's current tool or
    // model call. Stop the owner process now; this terminates every
    // worker in the root workflow and avoids serial/event-queue delays.
    if (!(await dependencies.interrupt(command.rootSessionId)))
      throw new Error("无法确认所属会话已停止，请关闭该会话。");
  } else if (
    command.action === "stopTask" ||
    command.action === "stopWorkflow"
  ) {
    const snapshot = dependencies.projection.snapshotNow().find(
      (snapshot) => snapshot.workflow.id === command.workflowId,
    );
    if (
      !snapshot ||
      (command.action === "stopTask" &&
        !snapshot.tasks.some((task) => task.id === command.taskId))
    )
      throw new Error("找不到任务或任务没有归属。");
    const root = snapshot.workflow.rootSessionId;
    try {
      if (command.action === "stopTask")
        await dependencies.projection.stopTask(
          command.workflowId,
          command.taskId,
        );
      else await dependencies.projection.stopWorkflow(command.workflowId);
    } catch {
      if (!(await dependencies.interrupt(root)))
        throw new Error("无法确认所属会话已停止，请关闭该会话。");
    }
  } else if (command.action !== "list")
    throw new Error("该原任务操作尚未接到 OMP 原生 SubAgent。");
  return {
    snapshots: command.action === "list"
      ? await dependencies.projection.list()
      : dependencies.projection.snapshotNow(),
  };
}
