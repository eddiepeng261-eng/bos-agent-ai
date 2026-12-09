import { useState } from "react";
import { toast } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { useSettingsAction, type SettingsController } from "./useSettingsController";
import type { DesktopController } from "../useDesktop";
import {
  SettingsConfirmDialog,
  SettingsRow,
  SettingsSection,
  SettingsStatus,
} from "./components/SettingsPrimitives";

export function PrivacySettingsPage({
  controller: c,
  desktop,
}: {
  controller: SettingsController;
  desktop: DesktopController;
}) {
  const { t } = useTranslation();
  const [confirmBrowserClear, setConfirmBrowserClear] = useState(false);
  const browserClear = useSettingsAction();
  const text = (key: string) => t(`settingsSurface.${key}`);
  async function clearBrowserData() {
    if (!(await browserClear.perform(() => desktop.computerUse({ action: "clearBrowsingData" }))))
      return;
    setConfirmBrowserClear(false);
    toast.success(text("clearBrowserComplete"));
  }
  return (
    <div data-testid="settings-privacy-page">
      <SettingsSection title={text("browserData")}>
        <SettingsRow
          label={text("clearBrowser")}
          description={text("clearBrowserScope")}
        >
          <button
            type="button"
            className="privacy-browser-button"
            data-testid="settings-clear-browsing"
            disabled={c.disabled || browserClear.pending}
            onClick={() => {
              browserClear.resetError();
              setConfirmBrowserClear(true);
            }}
          >
            {text("clearBrowserButton")}
          </button>
        </SettingsRow>
      </SettingsSection>
      <SettingsConfirmDialog
        open={confirmBrowserClear}
        title={text("clearBrowser")}
        cancelLabel={text("cancel")}
        confirmLabel={text("clearBrowserButton")}
        pending={browserClear.pending}
        error={browserClear.error}
        dangerous
        onCancel={() => setConfirmBrowserClear(false)}
        onConfirm={() => void clearBrowserData()}
        testId="settings-clear-browsing-dialog"
      >
        <p>{text("clearBrowserScope")}</p>
      </SettingsConfirmDialog>
      <SettingsSection title={text("conversationHistory")}>
        <SettingsRow
          label={text("clearHistory")}
          description={text("clearDescription")}
        >
          <button
            type="button"
            className="settings-clear-button enabled:cursor-pointer disabled:cursor-not-allowed!"
            data-testid="settings-clear-history"
            disabled={c.disabled}
            onClick={c.requestClear}
          >
            {text("clearHistoryButton")}
          </button>
        </SettingsRow>
      </SettingsSection>
      <p className="settings-footnote">{text("localOnly")}</p>
      {c.cleared && <p role="status">{text("cleared")}</p>}
      <SettingsStatus
        pending={c.pending}
        error={c.error}
        pendingLabel={text("saving")}
      />
      <SettingsConfirmDialog
        open={c.confirmation === "history"}
        title={text("clearTitle")}
        cancelLabel={text("cancel")}
        confirmLabel={text("confirmDelete")}
        pending={c.pending}
        error={c.error}
        dangerous
        onCancel={c.cancelConfirmation}
        onConfirm={() => void c.confirm()}
        testId="settings-clear-history-dialog"
      >
        <p>{text("clearBody")}</p>
        <p>{text("clearScope")}</p>
      </SettingsConfirmDialog>
    </div>
  );
}
