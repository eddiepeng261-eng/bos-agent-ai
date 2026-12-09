import { fromBufferPromise } from "yauzl";
import {
  OFFICE_PREVIEW_LIMIT,
  type OfficePreviewFormat,
} from "../../shared/workspace-files.js";

const MAX_EXPANDED_BYTES = 48 * 1024 * 1024;
const MAX_ARCHIVE_ENTRIES = 2048;
const primaryPart: Record<OfficePreviewFormat, string> = {
  xlsx: "xl/workbook.xml",
  docx: "word/document.xml",
  pptx: "ppt/presentation.xml",
};

export const officeTooLarge = "fileWorkbench.errors.officeTooLarge";
const invalidOffice = "fileWorkbench.errors.invalidOffice";

export async function officePreviewData(
  format: OfficePreviewFormat,
  bytes: Buffer,
): Promise<{ format: OfficePreviewFormat; data: string } | { reason: string }> {
  if (bytes.length > OFFICE_PREVIEW_LIMIT) return { reason: officeTooLarge };
  try {
    const zip = await fromBufferPromise(bytes, { strictFileNames: true });
    try {
      if (zip.entryCount > MAX_ARCHIVE_ENTRIES)
        return { reason: officeTooLarge };
      const names = new Set<string>();
      let expanded = 0;
      for await (const entry of zip.eachEntry()) {
        expanded += entry.uncompressedSize;
        if (expanded > MAX_EXPANDED_BYTES) return { reason: officeTooLarge };
        if (names.has(entry.fileName) || entry.generalPurposeBitFlag & 1)
          return { reason: invalidOffice };
        names.add(entry.fileName);
        // Verify the actual expansion without retaining another copy in memory.
        const stream = await zip.openReadStreamPromise(entry);
        for await (const chunk of stream) void chunk;
      }
      if (!names.has("[Content_Types].xml") || !names.has(primaryPart[format]))
        return { reason: invalidOffice };
    } finally {
      zip.close();
    }
    return { format, data: bytes.toString("base64") };
  } catch {
    return { reason: invalidOffice };
  }
}
