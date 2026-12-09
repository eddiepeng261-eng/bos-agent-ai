import { createContext } from "react";
import {
  isHtmlPreview,
  isOfficeDocument,
  type HtmlFileOpen,
} from "../../shared/html-preview";
import type { LinkOpenTarget } from "../../shared/workspace";
import { officePreviewFormat, type FileResource } from "../../shared/workspace-files";
import { desktopApi } from "../desktop-api";

export const WorkWebOpenTarget = createContext<LinkOpenTarget>("browser");

export function workFileDestination(
  path: string,
  target: LinkOpenTarget,
  mode?: HtmlFileOpen,
) {
  if (isHtmlPreview(path))
    return mode ?? (target === "external" ? "external" : "preview");
  if (isOfficeDocument(path) && mode !== "source" && (mode === "external" || !officePreviewFormat(path)))
    return "document";
  return "file";
}

export function openWorkFileExternally(
  resource: FileResource,
  path: string,
  action: "document" | "external",
  english: boolean,
) {
  return desktopApi().htmlPreview(
    action === "document"
      ? { resource, path, action: "openDocument" }
      : { resource, path, action, english },
  );
}
