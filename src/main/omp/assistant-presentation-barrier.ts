import type { BrowserWindow } from "electron";
import type { BosagentRuntimeEvent } from "../../transport/omp-event-projector.js";

/** Serializes SDK assistant deltas behind the first painted PC reply. */
export class AssistantPresentationBarrier {
  private readonly started = new Set<string>();
  constructor(private readonly getWindow: () => BrowserWindow | null) {}

  begin(event: BosagentRuntimeEvent): boolean {
    if (
      event.type !== "runtime.message" ||
      event.role !== "assistant" ||
      event.text.length === 0
    )
      return false;
    const key = `${event.sessionId}\0${event.messageId}`;
    const first = !this.started.has(key);
    if (this.started.size >= 512)
      this.started.delete(this.started.values().next().value!);
    this.started.add(key);
    return first;
  }

  async waitForPaint(): Promise<void> {
    const window = this.getWindow();
    if (!window || window.isDestroyed() || window.isMinimized() || !window.isVisible()) return;
    await Promise.race([
      window.webContents.executeJavaScript(
        "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
        true,
      ).then(() => undefined, () => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, 250)),
    ]);
  }

  finish(event: BosagentRuntimeEvent, failed: boolean): void {
    if (event.type === "runtime.message" && event.role === "assistant") {
      if (failed || event.phase === "end")
        this.started.delete(`${event.sessionId}\0${event.messageId}`);
    }
    if (
      event.type === "runtime.settled" ||
      (event.type === "runtime.status" && event.status === "interrupted")
    ) {
      const prefix = `${event.sessionId}\0`;
      for (const key of this.started)
        if (key.startsWith(prefix)) this.started.delete(key);
    }
  }
}
