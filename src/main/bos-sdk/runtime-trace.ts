import { createReadStream } from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import type { DesktopLogFields, DesktopLogSink } from "../desktop-log";
import { diagnosticsReference } from "../diagnostics/omp-adapter";
import { sdkConversationStatus } from "../../shared/sdk-conversation-status";

export function runtimeObject(
  ext: unknown,
): Record<string, unknown> | undefined {
  if (!ext || typeof ext !== "object" || !("runtime" in ext)) return;
  const runtime = ext.runtime;
  return runtime && typeof runtime === "object" && !Array.isArray(runtime)
    ? (runtime as Record<string, unknown>)
    : undefined;
}
const ref = (kind: string, value: unknown) =>
  typeof value === "string" ? diagnosticsReference(kind, value) : null;
const code = (value: unknown) =>
  typeof value === "string" &&
  [
    "network",
    "timeout",
    "stream_interrupted",
    "execution_failed",
    "empty_reply",
    "quota",
    "rate_limit",
    "authentication",
    "context_limit",
    "permission",
    "upstream",
    "user_stop",
    "app_terminated",
  ].includes(value)
    ? value
    : null;

/** Bounded diagnostic summaries only; never used as a fallback for SDK facts. */
export class SdkRuntimeTrace {
  private readonly snapshots = new Map<
    string,
    { summary: DesktopLogFields; sequence: number }
  >();
  private readSequence = 0;
  nextRead(): number {
    return ++this.readSequence;
  }
  constructor(private readonly log?: Pick<DesktopLogSink, "record">) {}
  reset(): void {
    this.snapshots.clear();
  }
  async library(path: string): Promise<void> {
    if (!this.log) return;
    try {
      const hash = createHash("sha256");
      let bytes = 0;
      for await (const chunk of createReadStream(path)) {
        hash.update(chunk);
        bytes += chunk.length;
      }
      this.event("library", "", { sdkBinarySha256: hash.digest("hex"), bytes });
    } catch {
      this.event("library", "", { outcome: "unavailable" });
    }
  }
  operation(): string {
    return randomUUID();
  }
  private summary(ext: unknown): DesktopLogFields {
    const value = runtimeObject(ext);
    const error = value?.error;
    return {
      present: !!value,
      status: sdkConversationStatus(ext),
      revision: Number.isSafeInteger(value?.revision)
        ? (value!.revision as number)
        : null,
      runRef: ref("sdk-run", value?.run_id),
      executionRef: ref("run", value?.execution_id),
      ownerRef: ref("sdk-owner", value?.owner_installation_id),
      bootRef: ref("sdk-boot", value?.boot_id),
      hasError: !!error,
      errorCode: code(
        error && typeof error === "object" && "code" in error
          ? error.code
          : null,
      ),
      reasonCode: code(value?.reason_code),
    };
  }
  event(
    stage: string,
    feedId: string,
    fields: DesktopLogFields = {},
    ext?: unknown,
  ): void {
    if (!this.log) return;
    try {
      this.log.record(
        `sdk.runtime.${stage}`,
        {
          feedRef: diagnosticsReference("sdk-feed", feedId),
          ...fields,
          ...(ext === undefined ? {} : this.summary(ext)),
        },
        ["mismatch", "rejected", "failed"].includes(String(fields.outcome))
          ? "warn"
          : "info",
      );
    } catch {
      /* Evidence cannot change a native operation's outcome. */
    }
  }
  observe(
    feedId: string,
    ext: unknown,
    source: string,
    sequence = this.nextRead(),
  ): void {
    if (!this.log) return;
    const next = this.summary(ext),
      key = diagnosticsReference("sdk-feed", feedId);
    const previousRead = this.snapshots.get(key);
    const previous = previousRead?.summary;
    if (previousRead && sequence < previousRead.sequence) {
      this.event(
        "snapshot_out_of_order",
        feedId,
        {
          source,
          readSequence: sequence,
          newerReadSequence: previousRead.sequence,
        },
        ext ?? {},
      );
      return;
    }
    this.snapshots.delete(key);
    this.snapshots.set(key, { summary: next, sequence });
    if (this.snapshots.size > 256)
      this.snapshots.delete(this.snapshots.keys().next().value!);
    if (previous && JSON.stringify(previous) === JSON.stringify(next)) return;
    const change = !previous
      ? "first_read"
      : previous.present && !next.present
        ? "runtime_missing"
        : previous.runRef !== next.runRef
          ? "run_changed"
          : typeof previous.revision === "number" &&
              typeof next.revision === "number" &&
              next.revision < previous.revision
            ? "revision_regressed"
            : "changed";
    this.event(
      "snapshot",
      feedId,
      {
        source,
        readSequence: sequence,
        change,
        previousStatus: previous?.status ?? null,
        previousRevision: previous?.revision ?? null,
        previousRunRef: previous?.runRef ?? null,
      },
      ext ?? {},
    );
  }
}
