// Protocol transport only: locked OMP owns the RelayBridge and all CDP routing.
import { startRelayServer } from "../node_modules/@oh-my-pi/pi-coding-agent/src/tools/browser/relay/server.ts";
import { findFreeCdpPort } from "../node_modules/@oh-my-pi/pi-coding-agent/src/tools/browser/attach.ts";
import {
  relayControlSchema,
  startWithPortRetries,
} from "./omp-browser-transport.mjs";
let relay: ReturnType<typeof startRelayServer> | undefined;
let initialized = false;
let pending = Buffer.alloc(0);
let stopped = false;
function stop(code = 0) {
  if (stopped) return;
  stopped = true;
  relay?.stop();
  process.exit(code);
}
process.once("SIGTERM", () => stop());
process.once("SIGINT", () => stop());
process.stdin.on("end", () => stop());
process.stdin.on("error", () => stop(1));
process.stdin.on("data", (chunk) => {
  pending = Buffer.concat([pending, Buffer.from(chunk)]);
  if (pending.length > 1024 * 1024) return stop(1);
  let newline: number;
  while ((newline = pending.indexOf(10)) >= 0) {
    const line = pending.subarray(0, newline);
    pending = pending.subarray(newline + 1);
    try {
      const frame = relayControlSchema.parse(JSON.parse(line.toString("utf8")));
      if (frame.type === "stop") return stop();
      if (initialized) return stop(1);
      initialized = true;
      void startWithPortRetries(findFreeCdpPort, (port) =>
        startRelayServer({
          port,
          group: false,
          agentToken: frame.agentToken,
          peerToken: frame.peerToken,
        }),
      )
        .then((server) => {
          if (stopped) {
            server.stop();
            return;
          }
          relay = server;
          process.stdout.write(
            JSON.stringify({ type: "ready", port: server.port }) + "\n",
          );
        })
        .catch(() => {
          process.stdout.write(
            JSON.stringify({
              type: "error",
              message: "Browser relay startup failed",
            }) + "\n",
          );
          stop(1);
        });
    } catch {
      return stop(1);
    }
  }
});
setTimeout(() => {
  if (!initialized) stop(1);
}, 10_000).unref();
