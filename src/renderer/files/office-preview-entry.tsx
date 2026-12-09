import { createRoot } from "react-dom/client";
import FileViewer, { type ViewerOptions } from "@file-viewer/react";
import { wordRenderer } from "@file-viewer/renderer-word";
import { spreadsheetRenderer } from "@file-viewer/renderer-spreadsheet";
import { pptxRenderer } from "@file-viewer/renderer-pptx";
import type {
  OfficePreviewRequest,
  OfficePreviewStatus,
} from "./office-preview-message";

const root = createRoot(document.getElementById("office-preview")!);
const renderer = {
  docx: wordRenderer,
  xlsx: spreadsheetRenderer,
  pptx: pptxRenderer,
};
const asset = (path: string) =>
  new URL(`./office-assets/vendor/${path}`, location.href).href;
const spreadsheetWorker = asset("xlsx/sheet.worker.js");

function stopDocumentNavigation(event: MouseEvent) {
  if (
    event
      .composedPath()
      .some((target) => target instanceof Element && target.localName === "a")
  )
    event.preventDefault();
}
window.addEventListener("click", stopDocumentNavigation, true);
window.addEventListener("auxclick", stopDocumentNavigation, true);
window.addEventListener("pagehide", () => root.unmount(), { once: true });

window.addEventListener(
  "message",
  (event: MessageEvent<OfficePreviewRequest>) => {
    if (event.source !== window.parent) return;
    const request = event.data;
    const port = event.ports[0];
    if (request?.type !== "bosagent:office-preview" || !port) return;
    let reported: OfficePreviewStatus | undefined;
    const notify = (status: OfficePreviewStatus) => {
      if (reported === status) return;
      reported = status;
      port.postMessage(status);
    };
    try {
      if (request.format === "xlsx") {
        // A synchronous Worker creation failure otherwise falls back to the UI thread.
        const worker = new Worker(spreadsheetWorker, { type: "module" });
        worker.terminate();
      }
      const decoded = atob(request.data);
      const bytes = new Uint8Array(decoded.length);
      for (let offset = 0; offset < decoded.length; offset++)
        bytes[offset] = decoded.charCodeAt(offset);
      const file = new File([bytes], `preview.${request.format}`);
      const options: ViewerOptions = {
        rendererMode: "replace",
        // The React viewer mounts into a div, which is the type of each Office renderer's host.
        renderers: renderer[request.format] as ViewerOptions["renderers"],
        locale: request.english ? "en-US" : "zh-CN",
        theme: request.dark ? "dark" : "light",
        toolbar: {
          download: false,
          print: false,
          exportHtml: false,
          theme: false,
        },
        spreadsheet: { worker: true, workerUrl: spreadsheetWorker },
        presentation: { workerUrl: asset("pptx/pptx.worker.js") },
      };
      root.render(
        <FileViewer
          file={file}
          options={options}
          onStateChange={(state) => {
            if (state.error) notify("failed");
            else if (state.ready) notify("ready");
          }}
        />,
      );
    } catch {
      notify("failed");
    }
  },
);
