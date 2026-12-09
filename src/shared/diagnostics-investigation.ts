import type { EvidenceCoverage } from './diagnostics';
import type { EvidenceEnvironment, EvidenceScope } from './diagnostics-evidence';

export type InvestigationLinks = Readonly<Record<string, string | number>>;
export interface InvestigationEventFact {
  readonly eventId: string; readonly eventSeq: number; readonly observedAt: number; readonly name: string;
  readonly links: InvestigationLinks; readonly phase?: string; readonly outcome?: string;
}
export interface InvestigationIncident {
  readonly reference: string; readonly boundary: string; readonly outcome: string; readonly reasonCode: string; readonly httpStatus?: number;
  readonly links: InvestigationLinks; readonly facts: readonly string[]; readonly nextChecks: readonly string[];
  readonly timeline: readonly InvestigationEventFact[]; readonly timelineOmitted: number;
}
/** Derived metadata only. Statements are separately authorized, bounded evidence, never instructions. */
export interface EvidenceInvestigation {
  readonly schemaVersion: 1; readonly assessment: string; readonly eventCount: number; readonly executionEventCount: number;
  readonly eventCounts: Readonly<Record<string, number>>; readonly failureCount: number; readonly incidents: readonly InvestigationIncident[];
  readonly truncation: { readonly eventsOmitted: number; readonly incidentsOmitted: number; readonly maxIncidents: number; readonly maxTimelineEventsPerIncident: number; readonly timelineSearchRadius: number };
  readonly knownFacts: readonly string[]; readonly nextChecks: readonly string[]; readonly limitations: readonly string[];
  readonly supplemental?: SupplementalInvestigation;
  readonly capture?: { readonly capturedAt: string; readonly faultAt: string | null; readonly environment: EvidenceEnvironment; readonly scope: EvidenceScope };
  readonly coverage?: EvidenceCoverage;
  readonly supplementalExecutionCount?: number;
  readonly userStatement?: { readonly goal?: string; readonly expectation?: string; readonly observation?: string; readonly note?: string; readonly noteProvided?: boolean };
  readonly userStatementTruncated?: boolean;
  readonly inventory?: readonly { readonly path: string; readonly bytes: number }[];
  readonly inventoryOmitted?: number;
}
export interface SupplementalInvestigation {
  readonly sampledAt: number; readonly from: number; readonly to: number;
  readonly executionEventCount: number;
  readonly nativeSessions: readonly { readonly reference: string; readonly sessionRef: string; readonly nativeSessionRef?: string; readonly provider?: string; readonly model?: string; readonly messageCounts: { readonly user: number; readonly assistant: number; readonly toolResult: number }; readonly lastMessageAt?: number; readonly targetStatus: string; readonly issues: readonly string[] }[];
  readonly failureCount: number;
  readonly incidents: readonly { readonly reference: string; readonly boundary: string; readonly reasonCode: string; readonly httpStatus?: number; readonly observedAt: number; readonly links: InvestigationLinks; readonly facts: readonly string[]; readonly nextChecks: readonly string[] }[];
  readonly incidentsOmitted: number;
  readonly history: readonly { readonly reference: string; readonly appBootId: string; readonly openedAt: number; readonly watermark: number; readonly issues: readonly string[]; readonly investigation: EvidenceInvestigation }[];
  readonly issues: { readonly native: readonly string[]; readonly logs: readonly string[]; readonly history: readonly string[] };
  readonly limitations: readonly string[];
}
