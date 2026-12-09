import { useCallback, useEffect, useRef, useState } from "react";
import type { CuaPreviewState } from "../../shared/cua-computer";
import type {
  ComputerUseUiCommand,
  ComputerUseUiResult,
} from "../../shared/computer-use";

/**
 * Only a new entry may raise the window: the same entry never reopens after the
 * user closed it, and a refresh or revision never re-raises it.
 */
export function shouldOpenPreviewWindow(input: {
  previewId: string | null;
  opened: string | null;
  dismissed: string | null;
}): boolean {
  if (!input.previewId) return false;
  return input.previewId !== input.opened && input.previewId !== input.dismissed;
}

/**
 * Owns only the floating window's local visibility. The preview entry stays in
 * Main, so this hook decides whether the corner window is on screen and turns
 * an explicit close into `dismissCuaPreview`. It touches no panel state: the
 * details panel keeps its own tabs and selection, and closing the window never
 * collapses or reopens that panel.
 */
export function useCuaPreviewWindow({
  sessionId,
  preview,
  onCommand,
  onFailure,
  enabled = true,
}: {
  sessionId: string | null;
  preview?: Readonly<CuaPreviewState> | null;
  onCommand?: (command: ComputerUseUiCommand) => Promise<ComputerUseUiResult>;
  onFailure?: (error: unknown) => void;
  /** The conversation itself must be on screen for a corner window to exist. */
  enabled?: boolean;
}) {
  const current =
    preview && sessionId && preview.sessionId === sessionId ? preview : null;
  const currentId = current?.id ?? null;
  const finished = current?.status === "finished";
  const [visible, setVisible] = useState(false);
  // The window remembers per session; switching conversations must not inherit
  // "already opened" or "closed" from a different one.
  const opened = useRef(new Map<string, string>());
  const dismissed = useRef(new Map<string, string>());
  const latest = useRef({ onCommand, onFailure });
  useEffect(() => {
    latest.current = { onCommand, onFailure };
  });

  useEffect(() => {
    if (!enabled || !sessionId || !currentId) return;
    if (finished) {
      opened.current.set(sessionId, currentId);
      setVisible(false);
      return;
    }
    if (
      !shouldOpenPreviewWindow({
        previewId: currentId,
        opened: opened.current.get(sessionId) ?? null,
        dismissed: dismissed.current.get(sessionId) ?? null,
      })
    )
      return;
    // Only the entry identity decides; frames and revisions never re-raise it.
    opened.current.set(sessionId, currentId);
    setVisible(true);
  }, [currentId, enabled, finished, sessionId]);

  // A foreign session, a missing entry or a closed window shows nothing.
  const shown = enabled && !!current && !finished && visible;

  const close = useCallback(() => {
    setVisible(false);
    const entry = current;
    if (!entry) return;
    dismissed.current.set(entry.sessionId, entry.id);
    const { onCommand: command, onFailure: failure } = latest.current;
    void command?.({
      action: "dismissCuaPreview",
      sessionId: entry.sessionId,
      previewId: entry.id,
    }).catch((error: unknown) => failure?.(error));
  }, [current]);

  return { visible: shown, close };
}
