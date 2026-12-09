import { useEffect, useRef, useState } from "react";
import type { DesktopBridge } from "../../shared/protocol";
import type { FolderTrustConfirmation, FolderTrustResult } from "../../shared/folder-trust";

type AcceptedFolder = Extract<FolderTrustResult, { status: "trusted" | "confirmed" }>;

/** Only the unfinished confirmation is local; Main owns all saved trust. */
export function useFolderTrust(getApi: () => Pick<DesktopBridge, "chooseDirectory" | "folderTrust">) {
  const apiRef = useRef(getApi);
  apiRef.current = getApi;
  const [candidate, setCandidate] = useState<FolderTrustConfirmation | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const selecting = useRef(false);
  const responding = useRef(false);
  const mounted = useRef(true);
  const lifetime = useRef({ operation: 0 }).current;
  const pending = useRef<{
    candidate: FolderTrustConfirmation;
    path: string;
    projectEdit?: true;
    resolve(folder: AcceptedFolder | null): void;
  } | null>(null);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      lifetime.operation++;
      const request = pending.current;
      pending.current = null;
      request?.resolve(null);
      if (request) void apiRef.current().folderTrust({ action: "respond", id: request.candidate.id, allow: false }).catch(() => {});
    };
  }, [lifetime]);

  async function chooseDirectory(): Promise<string | null> {
    return (await trustDirectory(() => apiRef.current().chooseDirectory()))?.path ?? null;
  }

  async function trustDirectory(
    pathOrPicker: string | (() => Promise<string | null>),
    projectEdit?: true,
  ): Promise<AcceptedFolder | null> {
    if (selecting.current) return null;
    selecting.current = true;
    const current = ++lifetime.operation;
    try {
      const path = typeof pathOrPicker === "string" ? pathOrPicker : await pathOrPicker();
      if (!path || !mounted.current || current !== lifetime.operation) return null;
      const result = await apiRef.current().folderTrust({ action: "prepare", path, projectEdit });
      if (!mounted.current || current !== lifetime.operation) {
        if (result.status === "confirmation-required")
          void apiRef.current().folderTrust({ action: "respond", id: result.id, allow: false }).catch(() => {});
        return null;
      }
      if (result.status === "trusted") return result;
      if (result.status !== "confirmation-required") return null;
      setError(""); setCandidate(result);
      return await new Promise(resolve => { pending.current = { candidate: result, resolve, path, projectEdit }; });
    } finally { selecting.current = false; }
  }

  async function respond(allow: boolean): Promise<void> {
    const request = pending.current;
    if (!request || responding.current) return;
    responding.current = true;
    setBusy(true); setError("");
    try {
      const result = await apiRef.current().folderTrust({ action: "respond", id: request.candidate.id, allow });
      if (!mounted.current || pending.current !== request) return;
      pending.current = null; setCandidate(null);
      request.resolve(result.status === "trusted" || result.status === "confirmed" ? result : null);
    } catch (caught) {
      if (!mounted.current || pending.current !== request) return;
      if (!allow) {
        pending.current = null; setCandidate(null); request.resolve(null);
        return;
      }
      setError(caught instanceof Error ? caught.message : String(caught));
      // A failed approval is consumed by Main. A retry needs a fresh identity check.
      const replacement = await apiRef.current().folderTrust({ action: "prepare", path: request.path, projectEdit: request.projectEdit }).catch(() => null);
      if (!mounted.current || pending.current !== request) return;
      if (replacement?.status === "confirmation-required") {
        request.candidate = replacement; setCandidate(replacement);
      } else {
        pending.current = null; setCandidate(null);
        request.resolve(replacement?.status === "trusted" ? replacement : null);
      }
    } finally { responding.current = false; if (mounted.current) setBusy(false); }
  }
  return { chooseDirectory, projectFolderAccess: {
    chooseDirectory: () => apiRef.current().chooseDirectory(),
    trustDirectory: (path: string) => trustDirectory(path, true),
    discardConfirmation: (id: string) => apiRef.current().folderTrust({ action: "respond", id, allow: false }).catch(() => null),
  }, dialog: { candidate, busy, error, onRespond: respond } };
}
