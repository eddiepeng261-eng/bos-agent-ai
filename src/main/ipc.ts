export interface OmpIpcInvokeEvent {
  sender: unknown;
  senderFrame: unknown;
}

export interface OmpIpcMain {
  handle(
    channel: string,
    listener: (event: OmpIpcInvokeEvent, ...args: unknown[]) => unknown,
  ): void;
}

export interface OmpIpcWindow {
  isDestroyed?: () => boolean;
  webContents: {
    mainFrame: unknown;
    send(channel: string, payload: unknown): void;
  };
}

export function isTrustedOmpIpcSender(
  event: OmpIpcInvokeEvent,
  window: OmpIpcWindow | null | undefined,
): boolean {
  try {
    return Boolean(
      window &&
        !window.isDestroyed?.() &&
        event.sender === window.webContents &&
        event.senderFrame === window.webContents.mainFrame,
    );
  } catch {
    // Electron can destroy the window while a late Renderer request is in flight.
    return false;
  }
}

export function assertTrustedOmpIpcSender(
  event: OmpIpcInvokeEvent,
  window: OmpIpcWindow | null | undefined,
  message = "Unauthorized IPC request",
): void {
  if (!isTrustedOmpIpcSender(event, window)) throw new Error(message);
}
