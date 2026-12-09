import type { DoctorTarget } from "../../shared/doctor";

export type DoctorView = "capture" | "result" | "details" | "history" | "export" | "triage";

export interface DoctorContextValue {
  readonly isOpen: boolean;
  readonly openDoctor: (options?: { target?: DoctorTarget }) => void;
  readonly markHere: (target: DoctorTarget) => Promise<void>;
  readonly closeDoctor: () => void;
  readonly view: DoctorView;
  readonly setView: (view: DoctorView) => void;
  readonly activeCaseId: string | null;
  readonly setActiveCaseId: (caseId: string | null) => void;
  readonly noteDraft: string;
  readonly setNoteDraft: (note: string) => void;
  readonly selectedTarget: DoctorTarget;
  readonly setSelectedTarget: (target: DoctorTarget) => void;
  readonly includesSessionHistory: boolean;
  readonly setIncludesSessionHistory: (include: boolean) => void;
  readonly captureError: string | null;
  readonly setCaptureError: (error: string | null) => void;
  readonly files: readonly File[];
  readonly addFiles: (files: readonly File[]) => void;
  readonly removeFile: (file: File) => void;
  readonly submitting: boolean;
  readonly submit: () => Promise<void>;
  readonly saveCancelled: boolean;
}
