import type { EvidenceSummaryResult } from "../../shared/diagnostics-evidence.js";

/** Keep the CLI's historical fields while exposing independently read app logs. */
export function formatOfflineSummary(summary: EvidenceSummaryResult, markdown: boolean): string {
  if (markdown) {
    const connections = summary.modelConnections;
    const extra = connections?.rows.length ? `\n\n## Application model connection logs\n\nThese are application logs, not attributed to the selected session. Failed operations: ${connections.failedOperations}. Omitted rows: ${connections.omittedRows}; invalid rows: ${connections.invalidRows}.\n\n${connections.rows.map(row => `- ${JSON.stringify(row)}`).join("\n")}\n` : "";
    return summary.summaryMarkdown + extra;
  }
  return JSON.stringify({ schemaVersion: summary.schemaVersion, status: "readable", evidenceId: summary.evidenceId,
    scope: summary.scope, coverage: summary.coverage, issues: summary.issues, manifest: summary.manifest,
    case: summary.caseData, summaryMarkdown: summary.summaryMarkdown, investigation: summary.investigation,
    modelConnections: summary.modelConnections, diagnosticContext: summary.diagnosticContext }, null, 2);
}
