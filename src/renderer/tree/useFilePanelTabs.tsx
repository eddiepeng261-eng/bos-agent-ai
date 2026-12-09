import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useStore } from "zustand";
import type { FileResource } from "../../shared/workspace-files";
import { useFileWorkbench } from "../files/owner";
import { fileContextKey } from "../files/store";
import { FileDialog } from "../files/FileDialog";
import type { PanelTab } from "./RightPanelTabBar";

const tabId = (path: string) => `file:${path}`;

/** Project the File owner's tabs into the shared strip without copying drafts or selection. */
export function useFilePanelTabs({ resource, tabs, activeId, onActivate, onClose }: {
  resource: FileResource | null;
  tabs: PanelTab[];
  activeId: string | null;
  onActivate: (tab: PanelTab) => void;
  onClose: (id: string) => void;
}) {
  const { t } = useTranslation();
  const owner = useFileWorkbench();
  const state = useStore(owner.store, (value) =>
    resource ? value.contexts[fileContextKey(resource)] : undefined,
  );
  const [pendingClose, setClosing] = useState<{ context: string; path: string } | null>(null);
  const context = resource ? fileContextKey(resource) : null;
  const closing = pendingClose?.context === context ? pendingClose.path : null;
  const surface = tabs.find((entry) => entry.kind === "file");
  function closeFile(path: string) {
    if (!resource) return;
    owner.close(resource, path);
    if (surface && !owner.store.getState().contexts[fileContextKey(resource)]?.tabs.length)
      onClose(surface.id);
  }
  return {
    tabs: tabs.flatMap((entry): PanelTab[] =>
      entry.kind === "file" && state?.tabs.length
        ? state.tabs.map((path) => ({
            id: tabId(path), kind: "file", path, dirty: !!state.drafts[path],
          }))
        : [entry],
    ),
    activeId: surface?.id === activeId && state?.active
      ? tabId(state.active) : activeId,
    activate(entry: PanelTab) {
      if (entry.kind === "file" && entry.path && resource && surface) {
        owner.open(resource, entry.path);
        onActivate(surface);
      } else onActivate(entry);
    },
    close(id: string) {
      const path = state?.tabs.find((path) => tabId(path) === id);
      if (path && resource) {
        if (state?.drafts[path]) setClosing({ context: fileContextKey(resource), path });
        else closeFile(path);
      } else onClose(id);
    },
    confirmation: closing && resource ? (
      <FileDialog label={t("interfaceCopy.closeUnsaved")} onDismiss={() => setClosing(null)}>
        <div>
          <h3>{t("interfaceCopy.closeFile", { name: closing.split("/").at(-1) })}</h3>
          <p>{t("interfaceCopy.unsavedChanges")}</p>
          <button autoFocus onClick={() => setClosing(null)}>{t("interfaceCopy.keepEditing")}</button>
          <button onClick={() => {
            closeFile(closing);
            setClosing(null);
          }}>{t("interfaceCopy.discardClose")}</button>
        </div>
      </FileDialog>
    ) : null,
  };
}
