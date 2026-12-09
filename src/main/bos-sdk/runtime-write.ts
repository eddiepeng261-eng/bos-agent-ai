import { isDeepStrictEqual } from "node:util";
import { runtimeObject, type SdkRuntimeTrace } from "./runtime-trace";

/** An SDK acknowledgement and an immediate readback are separate observations.
 * Neither proves that a later server snapshot cannot overwrite this result. */
export async function writeSdkRuntime(input: {
  id: string;
  ext: Record<string, unknown>;
  trace: SdkRuntimeTrace;
  write(): Promise<boolean>;
  readExt(): Promise<unknown>;
}): Promise<boolean> {
  const { id, ext, trace } = input;
  const operationId = trace.operation();
  const started = performance.now();
  trace.event("write_begin", id, { operationId }, ext);
  let accepted = false;
  let writeError: unknown;
  let threw = false;
  try {
    accepted = await input.write();
    if (!accepted)
      writeError = new Error("SDK Feed ext update was not accepted");
  } catch (error) {
    writeError = error;
    threw = true;
  }
  trace.event("write_return", id, {
    operationId,
    durationMs: Math.round(performance.now() - started),
    outcome: accepted ? "accepted" : threw ? "failed" : "rejected",
  });
  let matched = false;
  try {
    const actual = await input.readExt();
    matched = isDeepStrictEqual(runtimeObject(actual), runtimeObject(ext));
    trace.event(
      "write_readback",
      id,
      { operationId, outcome: matched ? "matched" : "mismatch" },
      actual ?? {},
    );
  } catch {
    trace.event("write_readback", id, { operationId, outcome: "failed" });
  }
  if (threw || writeError) throw writeError;
  return accepted && matched;
}
