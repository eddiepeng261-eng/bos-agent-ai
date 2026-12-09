import type { DoctorCase, DoctorRead, DoctorReadResult } from '../../shared/doctor.js';
import type { DoctorDetailGrant } from '../../shared/doctor-workflow.js';
import type { EvidenceTriageReport, EvidenceSnapshotItem } from '../../shared/diagnostics-evidence.js';
import type { DoctorNativeResource } from './native-evidence.js';
import type { EvidenceReadRuntime } from '../diagnostics/evidence-file.js';
import type { AtomicEvidenceSave } from '../diagnostics/atomic-save.js';
import type { DoctorDiagnosticSources } from './native-diagnostics.js';


export interface DoctorWorkflowOptions {
  readonly root: string;
  readonly privateRoot: string;
  readonly workerUrl: URL;
  readonly sopText?: string;
  readonly safeReadRuntime?: () => EvidenceReadRuntime | Promise<EvidenceReadRuntime>;
  readonly sample?: (item: DoctorCase) => Promise<{ readonly snapshots: readonly EvidenceSnapshotItem[]; readonly issues: readonly string[] }>;
  readonly readCase: (caseId: string) => Promise<DoctorCase | null>;
  readonly read: (request: DoctorRead) => Promise<DoctorReadResult>;
  readonly resolveNative: (grant: DoctorDetailGrant) => Promise<readonly DoctorNativeResource[]>;
  readonly resolveDiagnosticSources?: (item: DoctorCase) => Promise<DoctorDiagnosticSources>;
  readonly readTriage?: (caseId: string) => Promise<{ readonly report: EvidenceTriageReport; readonly inputEvidenceId: string } | null>;
  readonly chooseFiles: () => Promise<readonly string[]>;
  readonly chooseSavePath: (filename: string) => Promise<string | null>;
  readonly saveFile: AtomicEvidenceSave;
  readonly reveal: (path: string) => void;
  readonly onChanged: () => void;
  readonly onEvidenceRevoked?: (evidenceId: string) => Promise<void>;
}
