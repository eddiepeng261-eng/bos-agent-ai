export const pixelFileTypes = [
  "html", "md", "docx", "pdf", "csv", "pptx", "svg", "wav", "mp4", "zip",
] as const;
export type PixelFileType = (typeof pixelFileTypes)[number];

/** Only declared file types receive a type-specific icon; others stay generic. */
export function pixelFileType(name: string): PixelFileType | null {
  const basename = name.split(/[\\/]/).pop() ?? "";
  const extension = basename.includes(".") ? basename.split(".").pop()?.toLowerCase() : "";
  const type = extension === "markdown" ? "md" : extension === "htm" ? "html" : extension;
  return pixelFileTypes.includes(type as PixelFileType) ? type as PixelFileType : null;
}
