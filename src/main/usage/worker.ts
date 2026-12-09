import { parentPort, workerData } from "node:worker_threads";
import type { UsageJob } from "./service";
import { UsageStore } from "./store";
import { UsageSnapshots } from "./snapshots";

if (!parentPort) throw new Error("Usage worker requires a parent");
const port = parentPort;
const store = new UsageStore(workerData.database, workerData.root);
const snapshots = new UsageSnapshots(store);
setInterval(() => snapshots.expire(), 60_000).unref();
let queue = Promise.resolve();

port.on("message", ({ id, job }: { id: number; job: UsageJob }) => {
  // Serialize commands across bounded, yielding collection passes.
  queue = queue
    .then(async () => {
      if ("prepare" in job) {
        await snapshots.collect(job.sessions, store.timeZone);
      } else if ("retire" in job) {
        snapshots.revoke();
        store.retire(job.retire);
        // Deletion invalidates old resources; ordinary samples never refresh the UI.
        port.postMessage({ changed: true });
      } else if ("context" in job) {
        store.recordContext(job.context);
      } else {
        const result = await snapshots.read(job.read, job.sessions);
        port.postMessage({ id, result });
        return;
      }
      port.postMessage({ id });
    })
    .catch(() => port.postMessage({ id, failed: true }));
});
