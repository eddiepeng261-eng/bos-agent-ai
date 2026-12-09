import type { DisplayMediaRequestHandlerHandlerRequest, WebFrameMain } from "electron";
import type { CuaStreamSource } from "./cua-preview-stream";

/** Grant exactly one current main-frame window source, denying with null. */
export function createCuaDisplayMediaHandler(options: {
  mainFrame: () => WebFrameMain | null;
  sources: () => Promise<CuaStreamSource[]>;
  select: (sources: CuaStreamSource[]) => CuaStreamSource | null;
}) {
  return (request: DisplayMediaRequestHandlerHandlerRequest, callback: (streams: { video: CuaStreamSource } | null) => void): void => {
    let answered = false;
    const respond = (source: CuaStreamSource | null) => {
      if (answered) return;
      answered = true;
      try { callback(source ? { video: source } : null); }
      catch { /* Electron may destroy the requester before the asynchronous response. */ }
    };
    const trusted = () => {
      try {
        const main = options.mainFrame(); const frame = request.frame;
        return !!main && !!frame && !main.isDestroyed() && !frame.isDestroyed() && frame.parent === null &&
          (frame === main || (frame.processId === main.processId && frame.routingId === main.routingId));
      } catch { return false; }
    };
    if (!trusted() || request.audioRequested || !request.videoRequested) { respond(null); return; }
    void (async () => {
      try {
        const sources = await options.sources();
        respond(trusted() ? options.select(sources) : null);
      } catch { respond(null); }
    })();
  };
}
