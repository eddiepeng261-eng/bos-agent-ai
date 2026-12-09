import { FileDialog } from "./FileDialog";
import {
  createContext,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { hasFileDrafts, type FileWorkbenchStore } from "./store";
import { useTranslation } from "react-i18next";
const FileOwner = createContext<FileWorkbenchStore | null>(null);
export function useFileWorkbench() {
  const owner = useContext(FileOwner);
  if (!owner) throw new Error("File workbench owner is missing");
  return owner;
}
export function FileWorkbenchProvider({
  owner,
  children,
}: {
  owner: FileWorkbenchStore;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const [closing, setClosing] = useState(false);
  const allowed = useRef(false);
  useEffect(() => {
    const prevent = (event: BeforeUnloadEvent) => {
      if (allowed.current || !hasFileDrafts(owner.store.getState())) return;
      event.preventDefault();
      event.returnValue = "";
      setClosing(true);
    };
    window.addEventListener("beforeunload", prevent);
    return () => window.removeEventListener("beforeunload", prevent);
  }, [owner]);
  return (
    <FileOwner.Provider value={owner}>
      {children}
      {closing && (
        <FileDialog
          label={t("fileWorkbench.unsavedFiles")}
          onDismiss={() => setClosing(false)}
        >
          <div>
            <h3>{t("fileWorkbench.unsavedFilesTitle")}</h3>
            <p>{t("fileWorkbench.exitWillLoseChanges")}</p>
            <button autoFocus onClick={() => setClosing(false)}>
              {t("fileWorkbench.returnToEdit")}
            </button>
            <button
              onClick={() => {
                allowed.current = true;
                window.close();
              }}
            >
              {t("fileWorkbench.discardAndExit")}
            </button>
          </div>
        </FileDialog>
      )}
    </FileOwner.Provider>
  );
}
