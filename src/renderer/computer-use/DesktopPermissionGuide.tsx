import { useEffect, useId, useRef, useState } from "react";
import { useStore } from "zustand";
import { Modal } from "@heroui/react";
import { ExternalLink, LoaderCircle } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { DesktopController } from "../useDesktop";
import type { ComputerUseUiCommand } from "../../shared/computer-use";
import { navigate } from "../router";
import { btn, btnPrimary } from "../ui";

const OPEN_EVENT = "bosagent:open-computer-permissions";
/** An explicit UI intent; permission facts are read only from Main's projection. */
export function openDesktopPermissionGuide(): void {
  window.dispatchEvent(new Event(OPEN_EVENT));
}

export function DesktopPermissionGuide({ desktop }: { desktop: DesktopController }) {
  const { t } = useTranslation();
  const permissions = useStore(desktop.computerUseStore, state => state.permissions);
  const currentSessionId = desktop.workspace.current?.summary.id;
  const wait = permissions.waits.find(item => item.sessionId === currentSessionId);
  const [open, setOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const seenWaits = useRef(new Set<string>());
  const desktopRef = useRef(desktop);
  desktopRef.current = desktop;
  const headingId = useId();
  const run = async (command: ComputerUseUiCommand) => {
    setPending(true);
    try { await desktopRef.current.computerUse(command); }
    catch (error) { desktopRef.current.failure(error); }
    finally { setPending(false); }
  };
  useEffect(() => {
    const show = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, show);
    return () => window.removeEventListener(OPEN_EVENT, show);
  }, []);
  useEffect(() => {
    const live = new Set(permissions.waits.map(item => item.id));
    for (const id of seenWaits.current) if (!live.has(id)) seenWaits.current.delete(id);
    if (wait && !seenWaits.current.has(wait.id)) {
      seenWaits.current.add(wait.id);
      setOpen(true);
    }
  }, [wait, permissions.waits]);
  useEffect(() => {
    if (!open) return;
    const api = desktopRef.current;
    void api.computerUse({ action: "desktopPermissionDialog", visible: true }).catch(api.failure);
    void api.computerUse({ action: "checkDesktopPermissions" }).catch(api.failure);
    return () => {
      void api.computerUse({ action: "desktopPermissionDialog", visible: false }).catch(api.failure);
    };
  }, [open]);
  const observeReturn = open || permissions.interaction || Boolean(wait);
  useEffect(() => {
    if (!observeReturn) return;
    const recheck = () => {
      if (document.visibilityState === "visible")
        void desktopRef.current.computerUse({ action: "checkDesktopPermissions" }).catch(desktopRef.current.failure);
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [observeReturn]);
  const requested = permissions.phase === "requesting";
  const checking = permissions.phase === "checking";
  const ready = permissions.screenCapture === "granted" && permissions.accessibility === "granted";
  const next = permissions.screenCapture === "granted" ? "accessibility" : "screenCapture";
  const close = () => setOpen(false);
  return <>
    {(permissions.waits.length > 0 || permissions.interaction) && !open ? (
      <div className="fixed bottom-5 right-5 z-40 rounded-lg border border-border bg-overlay p-3 shadow-lg" role="status">
        <span className="text-[13px]">{t(permissions.waits.length ? "computerUse.permissionTaskWaiting" : "computerUse.permissionSetupActive")}</span>
        <button className="ml-3 text-[13px] text-link enabled:cursor-pointer" onClick={() => {
          if (!wait && permissions.waits.length) {
            const target = permissions.waits[0];
            if (target) {
              navigate("/");
              void desktop.workspaceAction({ action: "open", sessionId: target.sessionId }).catch(desktop.failure);
            }
          } else setOpen(true);
        }}>{t("computerUse.prepareDesktopAction")}</button>
      </div>
    ) : null}
    <Modal.Root isOpen={open} onOpenChange={setOpen}>
      <Modal.Backdrop isDismissable>
        <Modal.Container size="md" className="desktop-permission-container">
          <Modal.Dialog aria-labelledby={headingId} data-testid="desktop-permission-guide" className="desktop-permission-dialog">
            <Modal.Header className="desktop-permission-header">
              <div className="desktop-permission-heading-group">
                <Modal.Heading id={headingId}>{t("computerUse.permissionDialogTitle")}</Modal.Heading>
                <p>{t("computerUse.permissionGuideDescription")}</p>
              </div>
              <Modal.CloseTrigger className="desktop-permission-close" aria-label={t("computerUse.closePermissionDialog")}>
                <img className="desktop-permission-light-icon" src="assets/computer-use/close.svg" alt="" aria-hidden="true" />
                <img className="desktop-permission-dark-icon" src="assets/computer-use/close-dark.svg" alt="" aria-hidden="true" />
              </Modal.CloseTrigger>
            </Modal.Header>
            <Modal.Body className="desktop-permission-body">
              {(["screenCapture", "accessibility"] as const).map(permission => {
                const granted = permissions[permission] === "granted";
                const active = permission === next && !ready;
                return <section key={permission} className="desktop-permission-item">
                  <div className="desktop-permission-icon" aria-hidden="true">
                    <img className="desktop-permission-light-icon" src={`assets/computer-use/${permission === "screenCapture" ? "monitor" : "accessibility"}.svg`} alt="" />
                    <img className="desktop-permission-dark-icon" src={`assets/computer-use/${permission === "screenCapture" ? "monitor" : "accessibility"}-dark.svg`} alt="" />
                  </div>
                  <div className="desktop-permission-content">
                    <div className="desktop-permission-title-row">
                      <h3>{t(`computerUse.permission.${permission}`)}</h3>
                      {granted ? <span className="desktop-permission-state is-granted">
                        <img className="desktop-permission-light-icon" src="assets/computer-use/check.svg" alt="" aria-hidden="true" />
                        <img className="desktop-permission-dark-icon" src="assets/computer-use/check-dark.svg" alt="" aria-hidden="true" />{t("computerUse.permissionReady")}
                      </span> : <span className="desktop-permission-state">{t(`computerUse.systemPermissionState.${permissions[permission]}`)}</span>}
                    </div>
                    <p>{t(`computerUse.permissionDescription.${permission}`)}</p>
                    {active && permissions.supported ? <div className="desktop-permission-actions">
                      <button type="button" data-testid={`permission-request-${permission}`} className={`desktop-permission-primary ${btnPrimary}`}
                        disabled={pending || requested || checking || permissions.interaction}
                        onClick={() => void run({ action: "requestDesktopPermission", permission })}>
                        {requested && permissions.activePermission === permission ? <LoaderCircle size={14} className="animate-spin" /> : null}
                        {t("computerUse.requestPermission")}
                      </button>
                      <button type="button" className="desktop-permission-settings" disabled={pending || requested || checking}
                        onClick={() => void run({ action: "openDesktopPermissionSettings", permission })}>
                        <ExternalLink size={13} aria-hidden="true" />{t("computerUse.openPermissionSettings")}
                      </button>
                    </div> : null}
                  </div>
                </section>;
              })}
              <div className="desktop-permission-check-row">
                <p role="status">
                {requested ? t("computerUse.permissionWaitingSystem") : ready ? t("computerUse.permissionSystemReady") : t("computerUse.permissionGuideReturn")}
                </p>
                <button data-testid="permission-check" className="desktop-permission-check-button" disabled={pending || checking}
                  onClick={() => void run({ action: "checkDesktopPermissions" })}>
                  {checking ? t("computerUse.permissionChecking") : t("computerUse.refreshDesktop")}
                </button>
              </div>
              {permissions.error ? <p className="desktop-permission-error" role="alert">{permissions.error}</p> : null}
            </Modal.Body>
            <Modal.Footer className="desktop-permission-footer">
              {wait ? <>
                <button className="desktop-permission-neutral" disabled={pending}
                  onClick={() => { void run({ action: "deferDesktopPermissions", waitId: wait.id, runId: wait.runId, generation: wait.generation, sessionId: wait.sessionId }); close(); }}>
                  {t("computerUse.permissionLater")}
                </button>
                <button className="desktop-permission-stop" onClick={() => {
                  void desktop.agentAction({ action: "stop", sessionId: wait.sessionId, runId: wait.runId }).catch(desktop.failure); close();
                }}>{t("computerUse.stop")}</button>
                <button className={`desktop-permission-continue ${btnPrimary}`}
                  disabled={!ready || requested || checking || pending} onClick={async () => {
                    setPending(true);
                    try {
                      await desktop.computerUse({ action: "continueDesktopAfterPermissions", waitId: wait.id,
                        sessionId: wait.sessionId, runId: wait.runId, generation: wait.generation });
                      navigate("/");
                      close();
                    } catch (error) { desktop.failure(error); }
                    finally { setPending(false); }
                  }}>{t("computerUse.permissionContinue")}</button>
              </> : <button data-testid="permission-done" className={`ml-auto desktop-permission-neutral ${ready ? btnPrimary : btn}`} onClick={() => {
                void run({ action: "finishDesktopPermissionSetup" }); close();
              }}>
                {ready ? t("computerUse.permissionDone") : t("computerUse.permissionLater")}
              </button>}
            </Modal.Footer>
          </Modal.Dialog>
        </Modal.Container>
      </Modal.Backdrop>
    </Modal.Root>
  </>;
}
