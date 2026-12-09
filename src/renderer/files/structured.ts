/** RFC-style quoted CSV fields, including embedded newlines and escaped quotes. */
export function parseCsv(
  text: string,
  limit = 5000,
): { rows: string[][]; truncated: boolean } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (char === '"' && (quoted || field === "")) {
      if (quoted && text[i + 1] === '"') {
        field += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && (char === "," || char === "\n" || char === "\r")) {
      row.push(field);
      field = "";
      if (char !== ",") {
        if (char === "\r" && text[i + 1] === "\n") i++;
        rows.push(row);
        row = [];
        if (rows.length >= limit)
          return { rows, truncated: i < text.length - 1 };
      }
    } else field += char;
  }
  if (quoted) throw new Error("csvInvalid");
  if (field || row.length) {
    row.push(field);
    rows.push(row);
  }
  return { rows, truncated: false };
}
