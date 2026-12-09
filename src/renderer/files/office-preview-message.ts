import type { OfficePreviewFormat } from "../../shared/workspace-files";

export type OfficePreviewRequest = {
  type: "bosagent:office-preview";
  data: string;
  format: OfficePreviewFormat;
  english: boolean;
  dark: boolean;
};

export type OfficePreviewStatus = "ready" | "failed";
