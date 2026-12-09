import { useRef, useState } from "react";
import { toast } from "@heroui/react";
import { ProjectSource } from "../../shared/enums/main";
import { useTranslation } from "react-i18next";
import type { DesktopController } from "../useDesktop";
import type { LocalPreferencesPatch } from "../../shared/settings";
import type { LocalePreference } from "../../shared/locale";
import type { ThemePreference, WorkspaceCommand } from "../../shared/workspace";
import { projectName } from "../../shared/workspace";
import { useStore } from "zustand";

/** One owner for a pending mutation; view components never manage promises. */
export function useSettingsAction() {
  const { t } = useTranslation();
  const locked = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  async function perform(action: () => Promise<unknown>): Promise<boolean> {
    if (locked.current) return false;
    locked.current = true;
    setPending(true);
    setError("");
    try {
      await action();
      return true;
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : t("settingsSurface.saveFailed"),
      );
      return false;
    } finally {
      locked.current = false;
      setPending(false);
    }
  }
  return { pending, error, perform, resetError: () => setError("") };
}
export function useSettingsController(desktop: DesktopController) {
  const action = useSettingsAction();
  const { t } = useTranslation();
  const keepAwakeStatus = useStore(desktop.keepAwakeStore, state => state);
  const [confirmation, setConfirmation] = useState<
    "approval" | "history" | null
  >(null);
  const [cleared, setCleared] = useState(false);
  const workspace = desktop.workspace;
  const preferences = workspace.preferences;
  async function save(command: WorkspaceCommand) {
    if (!(await desktop.workspaceAction(command)))
      throw new Error(t("settingsSurface.saveFailed"));
  }
  const savePreferences = (patch: LocalPreferencesPatch) =>
    action.perform(() =>
      save({ action: "setPreferences", preferences: patch }),
    );
  const namedProjects = useStore(desktop.projectStore, state => state.items);
  const projectSource = useStore(desktop.projectStore, state => state.source);
  const projectOptions = [
    { id: "recent", label: t("settingsSurface.recent") },
    ...namedProjects.map((project) => ({
      id: `named:${project.id}`,
      label: project.name,
    })),
    ...(projectSource === ProjectSource.Sdk ? [] : [
      ...new Set([
        ...workspace.projects,
        ...workspace.sessions
          .filter(
            (session) =>
              !session.unbound && !session.projectId && session.kind === "work",
          )
          .map((session) => session.cwd),
        ...(workspace.defaultCwd ? [workspace.defaultCwd] : []),
      ]),
    ]
      .filter((cwd) => !workspace.hiddenProjects.includes(cwd))
      .map((cwd) => ({ id: `directory:${cwd}`, label: projectName(cwd) }))),
  ];
  const projectValue =
    preferences.defaultProject.kind === "recent"
      ? "recent"
      : preferences.defaultProject.kind === "named"
        ? `named:${preferences.defaultProject.projectId}`
        : `directory:${preferences.defaultProject.cwd}`;
  if (!projectOptions.some((option) => option.id === projectValue))
    projectOptions.push({
      id: projectValue,
      label: t("settingsSurface.missingProject"),
    });
  return {
    ...action,
    preferences,
    projectOptions,
    projectValue,
    confirmation,
    cleared,
    disabled: action.pending || desktop.busy || desktop.crashed,
    approvalValue:
      (preferences.composerPermissionTier === "auto" ? "legacyFull"
        : preferences.composerPermissionTier === "ask" ? "automatic"
          : preferences.composerPermissionTier === "readonly" ? "request" : undefined) ??
      preferences.defaultApproval ??
      (desktop.config?.localExecutionAccepted
        ? "legacyFull"
        : desktop.config?.tools.some((tool) => tool === "write")
          ? "automatic"
          : "request"),
    keepAwakeStatus,
    retryKeepAwake: () => action.perform(() => desktop.keepAwakeRetry()),
    setLocale: (locale: LocalePreference) =>
      action.perform(() => save({ action: "setLocale", locale })),
    setTheme: (theme: ThemePreference) =>
      action.perform(() => save({ action: "setTheme", theme })),
    savePreferences,
    setProject: (id: string) =>
      savePreferences({
        defaultProject:
          id === "recent"
            ? { kind: "recent" }
            : id.startsWith("named:")
              ? { kind: "named", projectId: id.slice(6) }
              : { kind: "directory", cwd: id.slice(10) },
      }),
    setApproval: (value: string) => {
      action.resetError();
      if (value === "automatic") setConfirmation("approval");
      else void savePreferences({ defaultApproval: "request" });
    },
    requestClear: () => {
      action.resetError();
      setCleared(false);
      setConfirmation("history");
    },
    cancelConfirmation: () => {
      if (!action.pending) {
        setConfirmation(null);
        action.resetError();
      }
    },
    confirm: async () => {
      const ok =
        confirmation === "approval"
          ? await savePreferences({ defaultApproval: "automatic" })
          : await action.perform(async () => {
              try { await save({ action: "clearHistory", confirmed: true }); }
              catch (error) {
                const busy = error instanceof Error && error.message.includes("仍有任务未结束");
                throw new Error(t(`settingsSurface.${busy ? "clearBusy" : "clearFailed"}`));
              }
            });
      if (ok) {
        if (confirmation === "history") {
          setCleared(true);
          toast.success(t("settingsSurface.cleared"));
        }
        setConfirmation(null);
      }
    },
  };
}
export type SettingsController = ReturnType<typeof useSettingsController>;
