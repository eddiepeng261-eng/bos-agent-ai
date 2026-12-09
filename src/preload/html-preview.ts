import { ipcRenderer } from "electron";
import {
  HTML_PREVIEW_CHANNEL,
  htmlPreviewCommandSchema,
  htmlPreviewResultSchema,
  type HtmlPreviewCommand,
} from "../shared/html-preview";

export async function htmlPreview(command: HtmlPreviewCommand) {
  return htmlPreviewResultSchema.parse(
    await ipcRenderer.invoke(
      HTML_PREVIEW_CHANNEL,
      htmlPreviewCommandSchema.parse(command),
    ),
  );
}
