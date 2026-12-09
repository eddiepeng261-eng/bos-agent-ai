import { useCallback, useLayoutEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Button, Modal } from "@heroui/react";
import { Activity, ArrowLeft, History, X } from "lucide-react";
import { useStore } from "zustand";
import type { DesktopController } from "../useDesktop";
import { useDoctor } from "./context";
import { DoctorCapturePane } from "./DoctorCapturePane";
import { DoctorDetailsPane } from "./DoctorDetailsPane";
import { DoctorHistoryPane } from "./DoctorHistoryPane";
import { DoctorExportPane } from "./DoctorExportPane";
import { DoctorAgentPane } from "./DoctorAgentPane";
import { DOCTOR_AGENT_UI_ENABLED } from "./features";
import "./DoctorModal.css";

export function DoctorModal({ desktop }: { desktop: DesktopController }) {
  const { t } = useTranslation();
  const { isOpen, closeDoctor, view, setView, activeCaseId, submitting } = useDoctor();
  const hasHistory = useStore(desktop.doctorStore, state => state.cases.length > 0);
  const parentView = view === "history" ? "capture" : view === "details" ? "history" : view === "export" ? "details" : view === "triage" ? (DOCTOR_AGENT_UI_ENABLED ? "export" : "details") : null;
  const headingRef = useRef<HTMLHeadingElement>(null);
  const setHeadingRef = useCallback((node: HTMLHeadingElement | null) => {
    headingRef.current = node;
    if (node) return;
    // A resize can unmount the sidebar opener while Doctor is open. After the
    // overlay exits, keep keyboard focus useful without overriding restored focus.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body || document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      const composer = document.querySelector<HTMLElement>('[contenteditable="true"], .chat-editor:not(:disabled)');
      if (composer?.getClientRects().length && !composer.closest("[inert]")) composer.focus();
    });
  }, []);
  // A record form starts at its description; secondary views retain a stable
  // heading target so replacing a focused control never strands keyboard focus.
  useLayoutEffect(() => {
    if (!isOpen) return;
    const heading = headingRef.current;
    const description = heading?.closest('[role="dialog"]')?.querySelector<HTMLTextAreaElement>("form textarea:not(:disabled)");
    (description ?? heading)?.focus();
  }, [isOpen, view, activeCaseId]);

  return (
    <Modal.Root isOpen={isOpen} onOpenChange={(open) => !open && closeDoctor()}>
      <Modal.Backdrop className="doctor-backdrop">
        <Modal.Container className="doctor-container" size="lg">
          <Modal.Dialog
            className="doctor-dialog"
            data-testid="doctor-dialog"
            data-view={view}
          >
            <Modal.Header className="doctor-dialog-header">
              <div className="doctor-dialog-title">
                {parentView ? <Button variant="ghost" size="sm" isIconOnly className="doctor-icon-button" data-testid="doctor-back"
                  aria-label={t("doctor.back")} isDisabled={submitting} onPress={() => setView(parentView)}>
                  <ArrowLeft size={18} aria-hidden="true" />
                </Button> : <Activity size={20} aria-hidden="true" />}
                <Modal.Heading ref={setHeadingRef} tabIndex={-1} className="doctor-dialog-heading">
                  {t(view === "capture" ? "doctor.title" : view === "result" ? "doctor.bundleTitle" : view === "history" ? "doctor.historyTitle" : view === "export" ? "doctor.bundleTitle" : view === "triage" ? (DOCTOR_AGENT_UI_ENABLED ? "doctor.triageTitle" : "doctor.bundleTitle") : "doctor.detailsTitle")}
                </Modal.Heading>
              </div>
              <div className="doctor-header-actions">
              {view === "capture" && hasHistory && <Button variant="ghost" size="sm" data-testid="doctor-history"
                isDisabled={submitting} onPress={() => setView("history")}>
                <History size={15} aria-hidden="true" />{t("doctor.historyTitle")}
              </Button>}
              <Modal.CloseTrigger
                aria-label={t("doctor.close")}
                className="doctor-close doctor-icon-button"
                onClick={closeDoctor}
              >
                <X size={16} />
              </Modal.CloseTrigger>
              </div>
            </Modal.Header>

            <Modal.Body className="doctor-dialog-body">
              {(view === "capture" || view === "result") && <DoctorCapturePane desktop={desktop} />}
              {view === "details" && <DoctorDetailsPane key={activeCaseId} desktop={desktop} />}
              {view === "history" && <DoctorHistoryPane desktop={desktop} />}
              {(view === "export" || (!DOCTOR_AGENT_UI_ENABLED && view === "triage")) && <DoctorExportPane key={activeCaseId} desktop={desktop} />}
              {DOCTOR_AGENT_UI_ENABLED && view === "triage" && <DoctorAgentPane key={activeCaseId} desktop={desktop} />}
            </Modal.Body>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  );
}
