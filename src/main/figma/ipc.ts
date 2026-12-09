import { figmaCommandSchema, figmaResultSchema } from "../../shared/figma.js";
import { IPC_CHANNELS } from "../../shared/channels.js";
import {
  isTrustedOmpIpcSender,
  type OmpIpcMain,
  type OmpIpcWindow,
} from "../ipc.js";
import type { FigmaService } from "./service.js";

export function registerFigmaIpc(
  ipcMain: OmpIpcMain,
  window: () => OmpIpcWindow | undefined,
  service: FigmaService,
): void {
  ipcMain.handle(IPC_CHANNELS.figma, async (event, raw) => {
    if (!isTrustedOmpIpcSender(event, window()))
      throw new Error("Unauthorized IPC request");
    return figmaResultSchema.parse(
      await service.execute(figmaCommandSchema.parse(raw), { validated: true }),
    );
  });
}
