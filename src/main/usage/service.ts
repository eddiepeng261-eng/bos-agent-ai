import { Worker } from "node:worker_threads";
import { join } from "node:path";
import { OmpSessionIndexStore } from "../omp/session-index";
import type {
  UsageContextSample,
  UsageRead,
  UsageResult,
  UsageSession,
} from "../../shared/usage";
import type { OmpDataPaths } from "../omp/data-paths";

export type UsageJob =
  | { read: UsageRead; sessions: readonly UsageSession[] }
  | { prepare: UsageSession; sessions: readonly UsageSession[] }
  | { retire: string }
  | { context: UsageContextSample };

type JobResult = UsageResult | undefined;
type Reply =
  | { id: number; result?: UsageResult; failed?: boolean }
  | { changed: true };

class UsageService {
  onChanged?: () => void;
  private notification?: ReturnType<typeof setTimeout>;
  private worker?: Worker;
  private next = 0;
  private pending = new Map<
    number,
    { resolve(value: JobResult): void; reject(reason: Error): void }
  >();

  constructor(private readonly paths: OmpDataPaths) {}

  private start() {
    const worker = new Worker(new URL("./usage-worker.js", import.meta.url), {
      workerData: {
        database: join(this.paths.hostRoot, "usage-v1.sqlite"),
        root: this.paths.sessionRoot,
      },
    });
    worker.on("message", (reply: Reply) => {
      if ("changed" in reply) {
        this.notification ??= setTimeout(() => {
          this.notification = undefined;
          this.onChanged?.();
        }, 350).unref();
        return;
      }
      const task = this.pending.get(reply.id);
      if (!task) return;
      this.pending.delete(reply.id);
      if (reply.failed)
        task.reject(new Error("Unable to read or save local usage"));
      else task.resolve(reply.result);
      if (!this.pending.size) worker.unref();
    });
    const fail = () => {
      if (this.worker !== worker) return;
      this.worker = undefined;
      for (const task of this.pending.values())
        task.reject(new Error("Usage worker unavailable"));
      this.pending.clear();
    };
    worker.on("error", fail);
    worker.on("exit", fail);
    this.worker = worker;
    return worker;
  }

  run(job: UsageJob): Promise<JobResult> {
    if (("read" in job || "context" in job) && this.pending.size >= 8)
      return Promise.reject(new Error("Usage is busy"));
    const worker = this.worker ?? this.start();
    const id = ++this.next;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      worker.ref();
      try {
        worker.postMessage({ id, job });
      } catch (error) {
        this.pending.delete(id);
        if (!this.pending.size) worker.unref();
        reject(error);
      }
    });
  }
}

const services = new Map<string, UsageService>();
export function usageService(paths: OmpDataPaths): UsageService {
  let service = services.get(paths.hostRoot);
  if (!service) {
    service = new UsageService(paths);
    services.set(paths.hostRoot, service);
  }
  return service;
}

export async function prepareUsageDeletion(
  paths: OmpDataPaths,
  session: UsageSession,
) {
  const service = usageService(paths);
  const { sessionId, kind, title } = session;
  const records = await new OmpSessionIndexStore(
    join(paths.hostRoot, "sessions.json"),
  ).list();
  records.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  const sessions = records.map(({ sessionId, kind, title }) => ({
    sessionId,
    kind,
    title,
  }));
  if (!sessions.some((item) => item.sessionId === sessionId))
    throw new Error("Usage source session unavailable");
  await service.run({ prepare: { sessionId, kind, title }, sessions });
  return async () => {
    await service.run({ retire: sessionId });
  };
}
