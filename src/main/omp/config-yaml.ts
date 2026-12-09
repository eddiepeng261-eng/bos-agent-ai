/**
 * Minimal `config.yml` editing for the two scalar keys Bosagent owns.
 * OMP reads the same file for its own settings, so every write must keep
 * unrelated keys, comments, ordering and line endings intact.
 */
export function withBooleanSetting(
  source: string,
  section: string,
  key: string,
  value: boolean,
): string {
  const newline = source.includes("\r\n") ? "\r\n" : "\n";
  const text = source.replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  const header = lines.findIndex((line) =>
    new RegExp(`^${section}:\\s*(?:#.*)?$`).test(line),
  );
  if (header < 0) {
    const base = text.length === 0 ? "" : text.endsWith("\n") ? text : `${text}\n`;
    const next = `${base}${section}:\n  ${key}: ${value}\n`;
    return newline === "\n" ? next : next.replace(/\n/g, newline);
  }
  let valueLine = -1;
  // Trailing blank lines belong to the file, not the section: a new key goes
  // after the section's last content line so the file keeps its final blank.
  let sectionEnd = header + 1;
  for (let index = header + 1; index < lines.length; index++) {
    const line = lines[index] ?? "";
    if (line.trim() === "") continue;
    if (/^\s*#/.test(line)) {
      sectionEnd = index + 1;
      continue;
    }
    if (!/^\s/.test(line)) break;
    sectionEnd = index + 1;
    if (new RegExp(`^\\s+${key}\\s*:`).test(line)) {
      valueLine = index;
      break;
    }
  }
  if (valueLine >= 0) {
    if (new RegExp(`:\\s*${value}\\b`).test(lines[valueLine] ?? "")) return source;
    lines[valueLine] = (lines[valueLine] ?? "").replace(/:.*/, `: ${value}`);
  } else {
    lines.splice(sectionEnd, 0, `  ${key}: ${value}`);
  }
  let next = lines.join("\n");
  if (text.endsWith("\n") && !next.endsWith("\n")) next += "\n";
  return newline === "\n" ? next : next.replace(/\n/g, newline);
}
