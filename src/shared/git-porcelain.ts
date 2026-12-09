// Host utility selectively migrated from main_bk.
import { isDeniedReviewPath, type ReviewFile } from "./review.js";

export type GitPorcelainEntry = {
  path: string;
  sourcePath?: string;
  status: ReviewFile["status"];
};

export function parseGitPorcelain(text: string): GitPorcelainEntry[] {
  const entries: GitPorcelainEntry[] = [];
  const nul = text.includes("\0");
  const records = text.split(nul ? "\0" : "\n");
  for (let index = 0; index < records.length; index++) {
    const line = records[index];
    if (line.length < 4) continue;
    const xy = line.slice(0, 2);
    let rest = line.slice(3);
    if (!nul && rest.startsWith('"') && rest.endsWith('"'))
      rest = rest.slice(1, -1).replace(/\\"/g, '"');
    if (xy.includes("R") || xy.includes("C")) {
      if (nul) index++; // -z emits destination first, then the old path.
      else {
        const parts = rest.split(" -> ");
        rest = (parts[1] ?? parts[0] ?? "").trim();
      }
    }
    if (!rest || isDeniedReviewPath(rest)) continue;
    let status: ReviewFile["status"] = "modified";
    if (xy === "??") status = "untracked";
    else if (xy.includes("U") || xy === "AA" || xy === "DD") status = "conflict";
    else if (xy.includes("D") && !xy.includes("M") && !xy.includes("A"))
      status = "deleted";
    else if (xy.includes("A") && !xy.includes("M") && !xy.includes("D"))
      status = "added";
    entries.push({ path: rest, status });
  }
  return entries;
}
