import { doctorDiagnosticContextSchema } from "../../shared/doctor-diagnostic-context.js";
import { EvidenceError, type EvidenceManifest } from "../../shared/diagnostics-evidence.js";
import type { DiagnosticsEvent } from "../../shared/diagnostics.js";
import { buildEvidenceInvestigation, buildContextInvestigation } from "./evidence-investigation.js";

/** Supplemental context is independently captured; never infer current-session ownership. */
export function readContextInvestigation(bytes: Buffer | undefined, manifest: EvidenceManifest, events: readonly DiagnosticsEvent[]) {
  const investigation = buildEvidenceInvestigation(events, 0);
  if (!bytes) return { investigation };
  try {
    const context = doctorDiagnosticContextSchema.parse(JSON.parse(bytes.toString("utf8")));
    if (context.to > Date.parse(manifest.capturedAt) ||
        (manifest.scope.kind === "session" && (context.native.sessions.some(session => session.sessionRef !== manifest.scope.sessionRef) ||
          (manifest.scope.eventScope !== 'application' && context.history.boots.some(boot => boot.events.some(event => event.name !== "diagnostics.loss" && event.scope.sessionId !== manifest.scope.sessionRef))))))
      throw new Error("supplement_scope_mismatch");
    const supplemental = buildContextInvestigation(context);
    const supplementalExecutionCount = supplemental.executionEventCount;
    return { diagnosticContext: context, investigation: { ...investigation, supplemental, supplementalExecutionCount,
      ...(investigation.assessment === "startup_only" && supplementalExecutionCount > 0 ? {
        assessment: "supplemental_execution_evidence",
        knownFacts: ["Current-boot events do not contain conversation execution; independently sampled native history or previous boots do. These sources do not prove that they describe the reported fault."],
        nextChecks: ["Match the reported failure time and session to the supplemental evidence references."],
      } : {}) } };
  } catch { throw new EvidenceError("invalid_manifest", "Diagnostic context exceeds its declared capture or session scope"); }
}
