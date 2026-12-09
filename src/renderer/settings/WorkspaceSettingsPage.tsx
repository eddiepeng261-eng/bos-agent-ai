import { useTranslation } from "react-i18next";
import type { DesktopController } from "../useDesktop";
import type { SettingsController } from "./useSettingsController";
import {
  SettingsConfirmDialog,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsStatus,
} from "./components/SettingsPrimitives";

export function WorkspaceSettingsPage({
  controller: c,
  desktop,
}: {
  controller: SettingsController;
  desktop: DesktopController;
}) {
  const { t } = useTranslation();
  const { workspace } = desktop;
  const text = (key: string) => t(`settingsSurface.${key}`);
  return (
    <div data-testid="settings-workspace-page">
      <SettingsSection title={text("taskDefaults")}>
        <SettingsRow
          label={text("defaultProject")}
          description={text("defaultProjectDescription")}
        >
          <SettingsSelect
            label={text("defaultProject")}
            value={c.projectValue}
            options={c.projectOptions}
            disabled={c.disabled}
            testId="settings-default-project"
            onChange={(value) => void c.setProject(value)}
          />
        </SettingsRow>
        <SettingsRow
          label={text("approval")}
          description={text("approvalDescription")}
        >
          <SettingsSelect
            label={text("approval")}
            value={c.approvalValue}
            disabled={c.disabled}
            testId="settings-default-approval"
            onChange={c.setApproval}
            options={[
              ...(c.approvalValue === "legacyFull"
                ? [
                    {
                      id: "legacyFull",
                      label: t("chat.composer.permission.auto"),
                      disabled: true,
                    },
                  ]
                : []),
              {
                id: "request",
                label: text("request"),
                description: text("requestDescription"),
              },
              {
                id: "automatic",
                label: text("automatic"),
                description: text("automaticDescription"),
              },
            ]}
          />
        </SettingsRow>
        <SettingsRow
          label={text("workingDirectory")}
          description={
            workspace.defaultCwd ?? text("workingDirectoryDescription")
          }
        >
          <div className="tasks-settings-actions">
            <button
              type="button"
              className="tasks-settings-button"
              disabled={c.disabled}
              onClick={() =>
                void c.perform(async () => {
                  const cwd = await desktop.chooseDirectory();
                  if (
                    cwd &&
                    !(await desktop.workspaceAction({
                      action: "setDefaultCwd",
                      cwd,
                    }))
                  )
                    throw new Error(text("saveFailed"));
                })
              }
            >
              {t("settings.panel.chooseDefault")}
            </button>
            <button
              type="button"
              className="tasks-settings-button secondary"
              disabled={c.disabled || !workspace.defaultCwd}
              onClick={() =>
                void c.perform(async () => {
                  if (
                    !(await desktop.workspaceAction({
                      action: "setDefaultCwd",
                      cwd: null,
                    }))
                  )
                    throw new Error(text("saveFailed"));
                })
              }
            >
              {t("settings.panel.clearDefault")}
            </button>
          </div>
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={text("workspaceBrowser")}>
        <SettingsRow
          label={t("settings.panel.linkOpenTargetAria")}
          description={t("settings.panel.browserHint")}
        >
          <SettingsSelect
            label={t("settings.panel.linkOpenTargetAria")}
            value={workspace.linkOpenTarget ?? "browser"}
            disabled={c.disabled}
            options={[
              {
                id: "browser",
                label: t("settings.panel.linkOpenTargetBrowser"),
              },
              {
                id: "external",
                label: t("settings.panel.linkOpenTargetExternal"),
              },
            ]}
            onChange={(value) =>
              void c.perform(async () => {
                if (
                  !(await desktop.workspaceAction({
                    action: "setLinkOpenTarget",
                    target: value === "external" ? "external" : "browser",
                  }))
                )
                  throw new Error(text("saveFailed"));
              })
            }
          />
        </SettingsRow>
      </SettingsSection>
      <p className="settings-footnote">{text("newTasksOnly")}</p>
      <SettingsStatus
        pending={c.pending}
        error={c.error}
        pendingLabel={text("saving")}
      />
      <SettingsConfirmDialog
        open={c.confirmation === "approval"}
        title={text("approvalConfirm")}
        cancelLabel={text("cancel")}
        confirmLabel={text("confirm")}
        pending={c.pending}
        error={c.error}
        onCancel={c.cancelConfirmation}
        onConfirm={() => void c.confirm()}
        testId="settings-approval-confirm"
      >
        <p>{text("approvalRisk")}</p>
      </SettingsConfirmDialog>
    </div>
  );
}
