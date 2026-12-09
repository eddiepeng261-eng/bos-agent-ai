export interface SearchResultFile {
  path: string;
  /** Marked lines in this output, never the total across pages or omitted content. */
  matches: number;
  output: string;
}

/** Parse only OMP grep's model output; unknown tools/formats retain their raw view. */
export function searchResultFiles(
  name: string,
  output: string,
): SearchResultFile[] | null {
  if (name !== "grep" || !output.trim() || output.length > 30_000) return null;
  const files: SearchResultFile[] = [];
  const directories: string[] = [];
  let current: SearchResultFile | undefined;
  for (const line of output.split("\n")) {
    if (!line.trim()) continue;
    const header = /^(#+) (.+)$/.exec(line);
    const single = /^\[(.+)#[0-9a-f]{4}\]$/i.exec(line);
    if (header || single) {
      const depth = header ? header[1].length : 1;
      const name = header ? header[2] : single![1];
      // A missing parent means the text was cut or is not the supported tree format.
      if (depth > directories.length + 1) return null;
      directories.length = depth - 1;
      current = undefined;
      if (
        header &&
        name.endsWith("/") &&
        !/^[a-z][a-z0-9+.-]*:\/\//i.test(name)
      ) {
        directories.push(name.slice(0, -1));
        continue;
      }
      const file = name.replace(/#[0-9a-f]{4}$/i, "");
      const path = /^(?:\/|[a-z][a-z0-9+.-]*:\/\/)/i.test(file)
        ? file
        : [...directories, file].join("/");
      current = { path, matches: 0, output: "" };
      files.push(current);
      continue;
    }
    // Warnings, errors, pagination, unlabelled single-file output and unknown text
    // deliberately fall back to the original output, so no notice is concealed.
    if (!current || (!/^[ *]\d+[:|]/.test(line) && line !== "...")) return null;
    current.output += `${current.output ? "\n" : ""}${line}`;
    if (/^\*\d+[:|]/.test(line)) current.matches += 1;
  }
  return files.length > 0 && files.every((file) => file.matches > 0)
    ? files
    : null;
}
