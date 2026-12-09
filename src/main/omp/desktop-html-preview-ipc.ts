import { randomUUID } from "node:crypto";
import { lstat, realpath } from "node:fs/promises";
import {
  HTML_PREVIEW_CHANNEL,
  htmlPreviewCommandSchema,
  htmlPreviewResultSchema,
  isOfficeDocument,
} from "../../shared/html-preview.js";
import type {
  FileOperationFact,
  WorkspaceFileRead,
} from "../../shared/workspace-files.js";
import { HtmlPreviewServer } from "../workspace-files/html-preview.js";
import { checkedPath, FileOperationError } from "../workspace-files/paths.js";
import type { OmpIpcInvokeEvent } from "../ipc.js";
import type { registerOmpDesktopIpc } from "./desktop-ipc.js";

export function registerDesktopHtmlPreviewIpc(
  dependencies: Parameters<typeof registerOmpDesktopIpc>[0],
  trusted: (event: OmpIpcInvokeEvent) => void,
  chosen: ReadonlySet<string>,
) {
  const server = new HtmlPreviewServer();
  dependencies.ipcMain.handle(HTML_PREVIEW_CHANNEL, async (event, raw) => {
    trusted(event);
    const command = htmlPreviewCommandSchema.parse(raw);
    if (command.action === "release") {
      server.release(command.id);
      return htmlPreviewResultSchema.parse({ kind: "done" });
    }
    const { resource, path } = command;
    const access: WorkspaceFileRead = { resource, path, action: "read" };
    const authorize = async () => {
      if (!resource.sessionId || !resource.hasWorkspace)
        throw new FileOperationError("denied", "fileWorkbench.errors.denied");
      return (await dependencies.projection.workspaceFileAccess(access, chosen))
        .root;
    };
    const operationId = randomUUID();
    const action =
      command.action === "openDocument" ? "openDocument" : "previewHtml";
    const record = (
      outcome: FileOperationFact["outcome"],
      reason?: FileOperationFact["reason"],
    ) => {
      try {
        dependencies.projection.recordFileOperation({
          operationId,
          action,
          outcome,
          ...(reason && { reason }),
        });
      } catch {
        // Diagnostics do not change the command result.
      }
    };
    try {
      if (command.action === "openDocument") {
        if (!isOfficeDocument(path))
          throw new FileOperationError(
            "invalid",
            "fileWorkbench.errors.invalidPath",
          );
        const root = await realpath(await authorize());
        const file = await checkedPath(root, path);
        if (
          !(await lstat(file)).isFile() ||
          (await realpath(await authorize())) !== root
        )
          throw new FileOperationError("denied", "fileWorkbench.errors.denied");
        const { shell } = await import("electron");
        if (await shell.openPath(file))
          throw new Error("Could not launch document");
        record("succeeded");
        return htmlPreviewResultSchema.parse({ kind: "done" });
      }
      const preview = await server.prepare(path, authorize, command.english);
      if (command.action === "prepare") {
        record("succeeded");
        return htmlPreviewResultSchema.parse({ kind: "preview", ...preview });
      }
      try {
        if (!dependencies.nativeHost)
          throw new Error("Browser opener is unavailable");
        await dependencies.nativeHost.openExternal(preview.url);
      } catch (error) {
        server.release(preview.id);
        throw error;
      }
      record("succeeded");
      return htmlPreviewResultSchema.parse({ kind: "done" });
    } catch (error) {
      const reason =
        error instanceof FileOperationError ? error.code : "unknown";
      record("failed", reason);
      throw new Error(
        error instanceof FileOperationError
          ? error.message
          : "fileWorkbench.errors.unknown",
      );
    }
  });
}
