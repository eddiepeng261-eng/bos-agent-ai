import { randomUUID } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import type { DiagnosticsName } from "../src/shared/diagnostics.js";
import { EvidenceReader } from "../src/main/diagnostics/evidence-reader.js";
import { redactDiagnosticCredentials } from "../src/shared/diagnostics-content.js";
import type {
  DoctorAgentOperationRecord,
  DoctorAgentTriageReport,
} from "../src/shared/doctor-agent.js";

interface OmpExtensionApi {
  registerTool(tool: unknown): void;
}

const evidenceSummaryParamsSchema = z.object({
  evidenceId: z.string().uuid(),
}).strict();

const evidenceEventsParamsSchema = z.object({
  evidenceId: z.string().uuid(),
  name: z.string().max(64).optional(),
  cursor: z.string().max(4096).optional(),
  limit: z.number().int().min(1).max(100).optional(),
}).strict();

const evidenceCoverageParamsSchema = z.object({
  evidenceId: z.string().uuid(),
}).strict();

const evidenceSnapshotParamsSchema = z.object({
  evidenceId: z.string().uuid(),
  name: z.string().max(64).optional(),
}).strict();

const evidenceDetailParamsSchema = z.object({
  evidenceId: z.string().uuid(),
  id: z.string().max(512),
}).strict();

const triageReportParamsSchema = z.object({
  evidenceId: z.string().uuid(),
  summary: z.string().min(1).max(10000),
  evidenceRefs: z.array(z.string().max(512)).max(64),
  hypotheses: z.array(z.string().max(1000)).max(32),
  excluded: z.array(z.string().max(1000)).max(32),
  gaps: z.array(z.string().max(1000)).max(32),
  nextSteps: z.array(z.string().max(1000)).max(32),
  evidenceRequest: z.object({
    reason: z.string().min(1).max(2000),
    requestedScope: z.string().max(256).optional(),
    requestedCategories: z.array(z.string().max(64)).max(16).optional(),
  }).nullable().optional(),
}).strict();

/**
 * Fixed Doctor Agent extension for OMP.
 *
 * Exposes strictly read-only tools backed by EvidenceReader:
 * - doctor_get_evidence_summary
 * - doctor_query_evidence_events
 * - doctor_get_evidence_coverage
 * - doctor_get_evidence_snapshot
 * - doctor_get_evidence_detail
 * - doctor_submit_triage_report
 *
 * All report free-text fields are sanitized through redactDiagnosticCredentials.
 * All evidence references must be verified to exist in the approved snapshot.
 * Tool execution boundaries are recorded into doctor-operations.jsonl.
 */
export default function (pi: OmpExtensionApi) {
  const taskId = process.env.BOSAGENT_DOCTOR_TASK_ID;
  const caseId = process.env.BOSAGENT_DOCTOR_CASE_ID;
  const expectedEvidenceId = process.env.BOSAGENT_DOCTOR_EVIDENCE_ID;
  const evidenceSource = process.env.BOSAGENT_DOCTOR_EVIDENCE_SOURCE;
  const reportPath = process.env.BOSAGENT_DOCTOR_REPORT_PATH;
  const operationsPath = process.env.BOSAGENT_DOCTOR_OPERATIONS_PATH || join(dirname(reportPath ?? "."), "doctor-operations.jsonl");

  if (!taskId || !caseId || !expectedEvidenceId || !evidenceSource || !reportPath) {
    throw new Error("Missing required Doctor Agent environment variables");
  }

  const reader = new EvidenceReader(evidenceSource);

  // Validate on load that evidence source matches the authorized case & evidence IDs
  const initialSummary = reader.summary();
  if (
    initialSummary.manifest.evidenceId !== expectedEvidenceId ||
    initialSummary.manifest.caseId !== caseId
  ) {
    throw new Error(
      `Evidence archive identity mismatch: manifest has evidenceId=${initialSummary.manifest.evidenceId}, caseId=${initialSummary.manifest.caseId}; expected ${expectedEvidenceId} / ${caseId}`,
    );
  }

  const logOperation = (record: DoctorAgentOperationRecord) => {
    try {
      appendFileSync(operationsPath, JSON.stringify(record) + "\n", { encoding: "utf8", mode: 0o600 });
    } catch {
      // Safe logging must not crash tool execution
    }
  };

  const fail = (code: string, message: string) => ({
    content: [{ type: "text", text: JSON.stringify({ error: { code, message } }) }],
    isError: true,
  });

  const checkEvidenceId = (id: string) => {
    if (id !== expectedEvidenceId) {
      return `Requested evidenceId ${id} does not match authorized grant evidenceId ${expectedEvidenceId}`;
    }
    return null;
  };

  // Collect verified references from manifest, files, coverage and initial events
  const verifiedRefs = new Set<string>([
    expectedEvidenceId,
    caseId,
    "manifest.json",
    "case.json",
    "summary.md",
  ]);

  for (const f of initialSummary.manifest.files) {
    verifiedRefs.add(f.path);
  }
  for (const src of Object.keys(initialSummary.manifest.coverage.sources)) {
    verifiedRefs.add(src);
  }

  // Pre-seed event IDs from reader
  try {
    const initialEvents = reader.events({ limit: 100 });
    for (const ev of initialEvents.events) {
      if (typeof ev.eventId === "string") verifiedRefs.add(ev.eventId);
    }
  } catch {
    // Keep baseline manifest refs
  }

  pi.registerTool({
    name: "doctor_get_evidence_summary",
    label: "Get evidence summary",
    approval: "read",
    loadMode: "essential",
    description:
      "Read the approved manifest, case context and environment. A user note is present only when explicitly authorized in this snapshot.",
    parameters: z.toJSONSchema(evidenceSummaryParamsSchema),
    async execute(callId: string, raw: unknown) {
      const call = callId || randomUUID();
      const startMs = Date.now();
      logOperation({
        callId: call,
        toolName: "doctor_get_evidence_summary",
        phase: "start",
        resultCode: "started",
        evidenceId: expectedEvidenceId,
        observedAt: startMs,
      });

      const parsed = evidenceSummaryParamsSchema.safeParse(raw);
      if (!parsed.success) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_summary",
          phase: "failed",
          resultCode: "invalid_params",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("invalid_params", parsed.error.message);
      }
      const err = checkEvidenceId(parsed.data.evidenceId);
      if (err) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_summary",
          phase: "failed",
          resultCode: "unauthorized_evidence",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("unauthorized_evidence", err);
      }

      try {
        const summary = await reader.summary();
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_summary",
          phase: "completed",
          resultCode: "ok",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(summary, null, 2) }],
        };
      } catch (error) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_summary",
          phase: "failed",
          resultCode: "evidence_read_error",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("evidence_read_error", error instanceof Error ? error.message : String(error));
      }
    },
  });

  pi.registerTool({
    name: "doctor_query_evidence_events",
    label: "Query evidence events",
    approval: "read",
    loadMode: "essential",
    description:
      "Query safe structured diagnostic events with pagination and optional filtering by event name. Only safe metadata is returned.",
    parameters: z.toJSONSchema(evidenceEventsParamsSchema),
    async execute(callId: string, raw: unknown) {
      const call = callId || randomUUID();
      const startMs = Date.now();
      logOperation({
        callId: call,
        toolName: "doctor_query_evidence_events",
        phase: "start",
        resultCode: "started",
        evidenceId: expectedEvidenceId,
        observedAt: startMs,
      });

      const parsed = evidenceEventsParamsSchema.safeParse(raw);
      if (!parsed.success) {
        logOperation({
          callId: call,
          toolName: "doctor_query_evidence_events",
          phase: "failed",
          resultCode: "invalid_params",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("invalid_params", parsed.error.message);
      }
      const err = checkEvidenceId(parsed.data.evidenceId);
      if (err) {
        logOperation({
          callId: call,
          toolName: "doctor_query_evidence_events",
          phase: "failed",
          resultCode: "unauthorized_evidence",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("unauthorized_evidence", err);
      }

      try {
        const page = await reader.events({
          filter: parsed.data.name ? { name: parsed.data.name as DiagnosticsName } : undefined,
          cursor: parsed.data.cursor,
          limit: parsed.data.limit,
        });

        // Register fetched event IDs as verified
        for (const ev of page.events) {
          if (typeof ev.eventId === "string") verifiedRefs.add(ev.eventId);
        }

        logOperation({
          callId: call,
          toolName: "doctor_query_evidence_events",
          phase: "completed",
          resultCode: "ok",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(page, null, 2) }],
        };
      } catch (error) {
        logOperation({
          callId: call,
          toolName: "doctor_query_evidence_events",
          phase: "failed",
          resultCode: "evidence_read_error",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("evidence_read_error", error instanceof Error ? error.message : String(error));
      }
    },
  });

  pi.registerTool({
    name: "doctor_get_evidence_coverage",
    label: "Get evidence coverage",
    approval: "read",
    loadMode: "essential",
    description:
      "Inspect capture coverage across host, rpc, renderer and runtime layers to identify unsealed or missing events.",
    parameters: z.toJSONSchema(evidenceCoverageParamsSchema),
    async execute(callId: string, raw: unknown) {
      const call = callId || randomUUID();
      const startMs = Date.now();
      logOperation({
        callId: call,
        toolName: "doctor_get_evidence_coverage",
        phase: "start",
        resultCode: "started",
        evidenceId: expectedEvidenceId,
        observedAt: startMs,
      });

      const parsed = evidenceCoverageParamsSchema.safeParse(raw);
      if (!parsed.success) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_coverage",
          phase: "failed",
          resultCode: "invalid_params",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("invalid_params", parsed.error.message);
      }
      const err = checkEvidenceId(parsed.data.evidenceId);
      if (err) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_coverage",
          phase: "failed",
          resultCode: "unauthorized_evidence",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("unauthorized_evidence", err);
      }

      try {
        const coverage = await reader.coverage();
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_coverage",
          phase: "completed",
          resultCode: "ok",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(coverage, null, 2) }],
        };
      } catch (error) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_coverage",
          phase: "failed",
          resultCode: "evidence_read_error",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("evidence_read_error", error instanceof Error ? error.message : String(error));
      }
    },
  });

  pi.registerTool({
    name: "doctor_get_evidence_snapshot",
    label: "Get evidence snapshot",
    approval: "read",
    loadMode: "essential",
    description:
      "Read a named snapshot item (e.g. app state) stored in the approved evidence bundle.",
    parameters: z.toJSONSchema(evidenceSnapshotParamsSchema),
    async execute(callId: string, raw: unknown) {
      const call = callId || randomUUID();
      const startMs = Date.now();
      logOperation({
        callId: call,
        toolName: "doctor_get_evidence_snapshot",
        phase: "start",
        resultCode: "started",
        evidenceId: expectedEvidenceId,
        observedAt: startMs,
      });

      const parsed = evidenceSnapshotParamsSchema.safeParse(raw);
      if (!parsed.success) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_snapshot",
          phase: "failed",
          resultCode: "invalid_params",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("invalid_params", parsed.error.message);
      }
      const err = checkEvidenceId(parsed.data.evidenceId);
      if (err) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_snapshot",
          phase: "failed",
          resultCode: "unauthorized_evidence",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("unauthorized_evidence", err);
      }

      try {
        const snap = await reader.snapshot(parsed.data.name);
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_snapshot",
          phase: "completed",
          resultCode: "ok",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return {
          content: [{ type: "text", text: JSON.stringify(snap, null, 2) }],
        };
      } catch (error) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_snapshot",
          phase: "failed",
          resultCode: "evidence_read_error",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("evidence_read_error", error instanceof Error ? error.message : String(error));
      }
    },
  });

  pi.registerTool({
    name: "doctor_get_evidence_detail",
    label: "Get authorized detail",
    approval: "read",
    loadMode: "essential",
    description:
      "Read an explicitly authorized item using its exact manifest file path under details/ or attachments/. Images require an image-capable selected model.",
    parameters: z.toJSONSchema(evidenceDetailParamsSchema),
    async execute(callId: string, raw: unknown, _signal: AbortSignal | undefined, _onUpdate: unknown, context?: { model?: { input?: readonly string[] } }) {
      const call = callId || randomUUID();
      const startMs = Date.now();
      logOperation({
        callId: call,
        toolName: "doctor_get_evidence_detail",
        phase: "start",
        resultCode: "started",
        evidenceId: expectedEvidenceId,
        observedAt: startMs,
      });

      const parsed = evidenceDetailParamsSchema.safeParse(raw);
      if (!parsed.success) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_detail",
          phase: "failed",
          resultCode: "invalid_params",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("invalid_params", parsed.error.message);
      }
      const err = checkEvidenceId(parsed.data.evidenceId);
      if (err) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_detail",
          phase: "failed",
          resultCode: "unauthorized_evidence",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("unauthorized_evidence", err);
      }

      try {
        const detail = await reader.detail(parsed.data.id);
        if (detail.encoding === "base64" && !context?.model?.input?.includes("image")) {
          logOperation({ callId: call, toolName: "doctor_get_evidence_detail", phase: "failed",
            resultCode: "unsupported_image_model", evidenceId: expectedEvidenceId,
            observedAt: Date.now(), durationMs: Date.now() - startMs });
          return fail("unsupported_image_model", "The selected model cannot receive this image. The attachment was not inspected.");
        }
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_detail",
          phase: "completed",
          resultCode: detail.issue ?? "ok",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        if (detail.encoding === "base64" && detail.content && detail.mediaType && detail.mediaType !== "text/plain") {
          const { content: imageData, ...metadata } = detail;
          return { content: [{ type: "text", text: JSON.stringify(metadata) },
            { type: "image", data: imageData, mimeType: detail.mediaType }] };
        }
        return {
          content: [{ type: "text", text: JSON.stringify(detail, null, 2) }],
        };
      } catch (error) {
        logOperation({
          callId: call,
          toolName: "doctor_get_evidence_detail",
          phase: "failed",
          resultCode: "evidence_read_error",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("evidence_read_error", error instanceof Error ? error.message : String(error));
      }
    },
  });

  pi.registerTool({
    name: "doctor_submit_triage_report",
    label: "Submit triage report",
    approval: "write",
    loadMode: "essential",
    description:
      "Submit the structured triage report. All evidenceReferences must correspond to real events or items verified from the evidence bundle. If evidence is missing, state it under 'gaps' or 'evidenceRequest'.",
    parameters: z.toJSONSchema(triageReportParamsSchema),
    async execute(callId: string, raw: unknown) {
      const call = callId || randomUUID();
      const startMs = Date.now();
      logOperation({
        callId: call,
        toolName: "doctor_submit_triage_report",
        phase: "start",
        resultCode: "started",
        evidenceId: expectedEvidenceId,
        observedAt: startMs,
      });

      const parsed = triageReportParamsSchema.safeParse(raw);
      if (!parsed.success) {
        logOperation({
          callId: call,
          toolName: "doctor_submit_triage_report",
          phase: "failed",
          resultCode: "invalid_params",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("invalid_params", parsed.error.message);
      }
      const err = checkEvidenceId(parsed.data.evidenceId);
      if (err) {
        logOperation({
          callId: call,
          toolName: "doctor_submit_triage_report",
          phase: "failed",
          resultCode: "unauthorized_evidence",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("unauthorized_evidence", err);
      }

      // Verify all evidenceReferences exist in the approved bundle
      const unverified: string[] = [];
      for (const ref of parsed.data.evidenceRefs) {
        if (!verifiedRefs.has(ref)) {
          unverified.push(ref);
        }
      }
      if (unverified.length > 0) {
        logOperation({
          callId: call,
          toolName: "doctor_submit_triage_report",
          phase: "failed",
          resultCode: "unverified_evidence_ref",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail(
          "unverified_evidence_ref",
          `The following evidence references could not be verified in the approved evidence snapshot: ${unverified.join(", ")}. Document unverified aspects under 'gaps' or 'evidenceRequest'.`,
        );
      }

      try {
        let hasRedacted = false;
        const sanitize = (text: string) => {
          const res = redactDiagnosticCredentials(text);
          if (res.redacted) hasRedacted = true;
          return res.text;
        };

        const summaryRedacted = sanitize(parsed.data.summary);
        const hypotheses = parsed.data.hypotheses.map(sanitize);
        const excluded = parsed.data.excluded.map(sanitize);
        const gaps = parsed.data.gaps.map(sanitize);
        const nextSteps = parsed.data.nextSteps.map(sanitize);
        const sanitizedRefs = parsed.data.evidenceRefs.map(sanitize);

        const evidenceRequest = parsed.data.evidenceRequest
          ? {
              reason: sanitize(parsed.data.evidenceRequest.reason),
              requestedScope: parsed.data.evidenceRequest.requestedScope
                ? sanitize(parsed.data.evidenceRequest.requestedScope)
                : undefined,
              requestedCategories: parsed.data.evidenceRequest.requestedCategories?.map(sanitize),
            }
          : null;

        const report: DoctorAgentTriageReport = {
          reportId: randomUUID(),
          taskId,
          caseId,
          evidenceId: expectedEvidenceId,
          generatedAt: new Date().toISOString(),
          summary: summaryRedacted,
          evidenceRefs: sanitizedRefs,
          hypotheses,
          excluded,
          gaps,
          nextSteps,
          evidenceRequest,
          usage: {
            requestsMade: 0,
            inputBytesSent: 0,
            estimatedCost: null,
            isEstimated: false,
            durationMs: 0,
          },
          redacted: hasRedacted,
        };

        writeFileSync(reportPath, JSON.stringify(report, null, 2), {
          encoding: "utf8",
          mode: 0o600,
        });

        logOperation({
          callId: call,
          toolName: "doctor_submit_triage_report",
          phase: "completed",
          resultCode: "ok",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });

        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                ok: true,
                reportId: report.reportId,
                message: "Triage report successfully submitted and recorded.",
              }),
            },
          ],
        };
      } catch (error) {
        logOperation({
          callId: call,
          toolName: "doctor_submit_triage_report",
          phase: "failed",
          resultCode: "report_write_error",
          evidenceId: expectedEvidenceId,
          observedAt: Date.now(),
          durationMs: Date.now() - startMs,
        });
        return fail("report_write_error", error instanceof Error ? error.message : String(error));
      }
    },
  });
}
