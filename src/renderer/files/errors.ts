export type FileWorkbenchErrorKey = "tabLimit" | "memoryLimit" | "csvInvalid";

export class FileWorkbenchError extends Error {
  constructor(readonly key: FileWorkbenchErrorKey) {
    super(key);
    this.name = "FileWorkbenchError";
  }
}

export function fileErrorMessage(
  message: string,
  t: (key: string) => string,
): string {
  return message.startsWith("fileWorkbench.errors.") ? t(message) : message;
}
