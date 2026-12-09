import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from "react";
import { DoctorOperationError, type DoctorTarget } from "../../shared/doctor";
import { DoctorWorkflowError, DOCTOR_WORKFLOW_LIMITS, type DoctorWorkflowSnapshot } from "../../shared/doctor-workflow";
import type { DesktopController } from "../useDesktop";
import type { DoctorContextValue, DoctorView } from "./types";

const DoctorContext = createContext<DoctorContextValue | null>(null);

export function DoctorProvider({ children, desktop }: { children: ReactNode; desktop: DesktopController }) {
  const [isOpen, setIsOpen] = useState(false);
  const [view, setView] = useState<DoctorView>("capture");
  const [activeCaseId, setActiveCaseId] = useState<string | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [selectedTarget, setSelectedTarget] = useState<DoctorTarget>({ kind: "application" });
  const [includesSessionHistory, setIncludesSessionHistory] = useState(true);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [files, setFiles] = useState<readonly File[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [saveCancelled, setSaveCancelled] = useState(false);
  // Only interaction identities live here. Main facts are read from the existing projections.
  const draftCase = useRef<string | null>(null);
  const requestId = useRef(crypto.randomUUID());
  const imported = useRef(new Map<File, string>());
  const inFlight = useRef(false);
  const navigation = useRef(0);
  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;
  const openDoctor = useCallback((options?: { target?: DoctorTarget }) => {
    navigation.current += 1;
    setIncludesSessionHistory(true);
    if (!inFlight.current && !draftCase.current) {
      setSelectedTarget(options?.target ?? { kind: "application" });
    }
    setView("capture");
    setIsOpen(true);
  }, []);
  const closeDoctor = useCallback(() => { navigation.current += 1; setIsOpen(false); }, []);
  const markHere = useCallback(async (target: DoctorTarget) => {
    if (inFlight.current) return;
    inFlight.current = true; setSubmitting(true); setCaptureError(null); setSaveCancelled(false);
    navigation.current += 1;
    setSelectedTarget(target); setView("capture"); setIsOpen(true);
    setIncludesSessionHistory(true);
    // A new explicit mark is a new fixed scene, while the user's draft stays intact.
    requestId.current = crypto.randomUUID(); imported.current.clear(); draftCase.current = null;
    try {
      const controller = desktopRef.current;
      const snapshot = await controller.doctorAction({ action: "capture", requestId: requestId.current,
        expectedRevision: controller.doctorStore.getState().revision, target, note: "" });
      draftCase.current = snapshot.currentCaseId;
    } catch (cause) { setCaptureError(cause instanceof DoctorOperationError || cause instanceof DoctorWorkflowError ? cause.code : "unavailable"); }
    finally { inFlight.current = false; setSubmitting(false); }
  }, []);
  const addFiles = (incoming: readonly File[]) => {
    if (inFlight.current || incoming.length === 0) return;
    const next = [...files, ...incoming];
    if (next.length > DOCTOR_WORKFLOW_LIMITS.attachments || next.some(file => file.size <= 0 || file.size > DOCTOR_WORKFLOW_LIMITS.attachmentBytes || file.name.length < 1 || file.name.length > 200) ||
      next.reduce((total, file) => total + file.size, 0) > DOCTOR_WORKFLOW_LIMITS.attachmentsBytes) {
      setCaptureError("attachment_selection_capacity"); return;
    }
    setFiles(next); setCaptureError(null); setSaveCancelled(false);
  };
  const submit = async () => {
    if (inFlight.current) return;
    inFlight.current = true; setSubmitting(true); setCaptureError(null); setSaveCancelled(false);
    const generation = navigation.current;
    const controller = desktopRef.current;
    const note = noteDraft.trim();
    try {
      let item = controller.doctorStore.getState().cases.find(entry => entry.id === draftCase.current);
      if (!item) {
        const captured = await controller.doctorAction({ action: "capture", requestId: requestId.current,
          expectedRevision: controller.doctorStore.getState().revision, target: selectedTarget, note });
        draftCase.current = captured.currentCaseId;
        item = captured.cases.find(entry => entry.id === captured.currentCaseId);
      }
      if (!item) throw new DoctorOperationError("missing");
      const caseId = item.id;
      if (item.note !== note) await controller.doctorAction({ action: "annotate", expectedRevision: controller.doctorStore.getState().revision, caseId, note });
      let workflow: DoctorWorkflowSnapshot = controller.doctorWorkflowStore.getState();
      for (const [file, attachmentId] of imported.current) {
        if (!files.includes(file)) {
          if (workflow.caseId === caseId && workflow.attachments.some(entry => entry.id === attachmentId)) {
            workflow = await controller.doctorWorkflowAction({ action: "removeAttachment", expectedRevision: workflow.revision, attachmentId });
          }
          imported.current.delete(file);
        }
      }
      for (const file of files) {
        const existing = imported.current.get(file);
        if (existing && workflow.caseId === caseId && workflow.attachments.some(entry => entry.id === existing)) continue;
        const priorIds = new Set(workflow.caseId === caseId ? workflow.attachments.map(entry => entry.id) : []);
        workflow = await controller.doctorWorkflowAction({ action: "addAttachment", expectedRevision: workflow.revision,
          caseId, bytes: new Uint8Array(await file.arrayBuffer()), name: file.name });
        const added = workflow.attachments.find(entry => !priorIds.has(entry.id));
        if (!added) throw new DoctorWorkflowError("unavailable");
        imported.current.set(file, added.id);
      }
      workflow = await controller.doctorWorkflowAction({ action: "prepare", expectedRevision: workflow.revision,
        caseId, includeNote: note.length > 0, includeTriage: false,
        includesSessionHistory: item.target.kind === "session" && includesSessionHistory,
        attachmentIds: files.map(file => imported.current.get(file)!), detailGrant: null });
      if (!workflow.preview) throw new DoctorWorkflowError("unavailable");
      workflow = await controller.doctorWorkflowAction({ action: "save", expectedRevision: workflow.revision,
        previewId: workflow.preview.previewId, acceptPartial: true });
      if (workflow.status === "failed" || (workflow.error && workflow.error !== "cancelled")) throw new DoctorWorkflowError(workflow.error ?? "unavailable");
      if (workflow.status !== 'saved' || !workflow.savedPath) { setSaveCancelled(true); return; }
      // Clear only the completed draft, never navigate an overlay reopened during the command.
      draftCase.current = null; requestId.current = crypto.randomUUID(); imported.current.clear();
      setNoteDraft(""); setFiles([]); setSelectedTarget({ kind: "application" });
      setIncludesSessionHistory(true);
      if (generation === navigation.current) { setActiveCaseId(caseId); setView("result"); }
    } catch (cause) {
      if (cause instanceof DoctorWorkflowError && cause.code === "cancelled") setSaveCancelled(true);
      else {
        const code = cause instanceof DoctorOperationError || cause instanceof DoctorWorkflowError ? cause.code : "unavailable";
        setCaptureError(code);
      }
    } finally { inFlight.current = false; setSubmitting(false); }
  };
  return <DoctorContext.Provider value={{ isOpen, openDoctor, markHere, closeDoctor, view, setView,
    activeCaseId, setActiveCaseId, noteDraft, setNoteDraft: note => { if (!inFlight.current) { setNoteDraft(note); setSaveCancelled(false); } },
    selectedTarget, setSelectedTarget: target => { if (!inFlight.current) { setSelectedTarget(target); setIncludesSessionHistory(true); draftCase.current = null; requestId.current = crypto.randomUUID(); imported.current.clear(); } },
    includesSessionHistory, setIncludesSessionHistory: include => { if (!inFlight.current) setIncludesSessionHistory(include); },
    captureError, setCaptureError, files, addFiles, removeFile: file => { if (!inFlight.current) { setFiles(current => current.filter(entry => entry !== file)); setSaveCancelled(false); } },
    submitting, submit, saveCancelled }}>{children}</DoctorContext.Provider>;
}
export function useDoctor(): DoctorContextValue {
  const context = useContext(DoctorContext);
  if (!context) throw new Error("useDoctor must be used within a DoctorProvider");
  return context;
}
export function useOptionalDoctor(): DoctorContextValue | null { return useContext(DoctorContext); }
