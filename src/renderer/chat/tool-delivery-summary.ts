/** A delivery row identifies its objects; raw arguments stay in the disclosure. */
export function deliveryObjectSummary(args: string): string {
  try {
    const value: unknown = JSON.parse(args);
    if (!value || typeof value !== "object" || !("paths" in value)) return "";
    if (!Array.isArray(value.paths)) return "";
    const names = value.paths
      .filter(
        (path): path is string => typeof path === "string" && !!path.trim(),
      )
      .map((path) => path.replace(/\\/g, "/").split("/").filter(Boolean).at(-1))
      .filter(Boolean);
    return names.slice(0, 3).join(", ") + (names.length > 3 ? "…" : "");
  } catch {
    return "";
  }
}
