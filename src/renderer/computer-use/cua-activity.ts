type Activity = "waiting" | "observing" | "clicking" | "typing" | "moving" | "working";
type Tool = { readonly name: string; readonly status: string; readonly args: string };
type Agent = { readonly sessionId: string | null; readonly runId: string | null; readonly busy: boolean; readonly tools: readonly Tool[] };
type Preview = { readonly sessionId: string; readonly runId: string; readonly status: string };

/** Only current, actually running calls may produce an action label. */
export function cuaActivity(preview: Preview | null, agent: Agent | null | undefined): Activity | null {
  if (!preview || preview.status !== "running" || !agent?.busy || agent.sessionId !== preview.sessionId || agent.runId !== preview.runId) return null;
  const tool = agent.tools.filter((item) => item.name === "computer" && item.status === "running").at(-1);
  if (!tool) return "waiting";
  try {
    const args = JSON.parse(tool.args) as { action?: string; gesture?: unknown };
    if (args.action === "observe" || args.action === "screenshot") return "observing";
    if (args.action !== "act") return "working";
    const gesture = (typeof args.gesture === "string" ? JSON.parse(args.gesture) : args.gesture) as { type?: string } | undefined;
    if (gesture?.type === "click" || gesture?.type === "double_click") return "clicking";
    if (gesture?.type === "key" || gesture?.type === "type") return "typing";
    if (gesture?.type === "move" || gesture?.type === "drag" || gesture?.type === "scroll") return "moving";
  } catch { /* Invalid or incomplete arguments are not an action claim. */ }
  return "working";
}
