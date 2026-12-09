import { spawn } from "node:child_process";
import { FileOperationError } from "./paths.js";

// Run synchronous SQLite outside Main so the deadline can kill native queries.
// Bound SQLite allocations and reject oversized scalar results before truncation.
// Read-only open + query_only protect writes; extensions remain disabled.
const source = `
let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
const workerData = JSON.parse(input);
const { DatabaseSync } = require('node:sqlite');
try {
  const db = new DatabaseSync(workerData.path, { readOnly: true, enableExtensions: false });
  try {
    db.exec('PRAGMA hard_heap_limit=33554432; PRAGMA query_only=ON; PRAGMA trusted_schema=OFF;');
    const statement = db.prepare(workerData.query);
    statement.setReadBigInts(true);
    statement.setReturnArrays(true);
    const columns = statement.columns().map(c => c.name);
    if (columns.length > 100) throw new Error('limit');
    const rows = [];
    let truncated = false;
    const maximumCellBytes = 1_000_000;
    for (const row of statement.iterate()) {
      if (rows.length >= 200) { truncated = true; break; }
      rows.push(row.map(cell => {
        if (cell == null) return 'NULL';
        if (cell instanceof Uint8Array) {
          if (cell.byteLength > maximumCellBytes) throw new Error('limit');
          return '[BLOB]';
        }
        if (typeof cell === 'string') {
          if (Buffer.byteLength(cell, 'utf8') > maximumCellBytes) throw new Error('limit');
          return cell.slice(0, 1000);
        }
        return String(cell).slice(0, 1000);
      }));
    }
    process.stdout.write(JSON.stringify({ columns, rows, truncated }));
  } finally { db.close(); }
} catch { process.stdout.write(JSON.stringify({ failed: true })); }
});
`;
let activeQueries = 0;
export async function querySqlite(
  path: string,
  query: string,
): Promise<{ columns: string[]; rows: string[][]; truncated: boolean }> {
  if (!/^\s*(select|with|explain)\b/i.test(query) || query.includes(";"))
    throw new FileOperationError(
      "invalid",
      "fileWorkbench.errors.readOnlyQuery",
    );
  if (activeQueries >= 2)
    throw new FileOperationError("limit", "fileWorkbench.errors.queriesBusy");
  activeQueries++;
  try {
    return await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--max-old-space-size=48", "-e", source],
        {
          env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true,
        },
      );
      let output = "";
      let bytes = 0;
      let failure: Error | undefined;
      const stop = (error: Error) => {
        failure ??= error;
        child.kill("SIGKILL");
      };
      const timer = setTimeout(
        () =>
          stop(
            new FileOperationError(
              "limit",
              "fileWorkbench.errors.queryTimeout",
            ),
          ),
        2000,
      );
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        bytes += Buffer.byteLength(chunk);
        if (bytes > 8 * 1024 * 1024)
          stop(
            new FileOperationError(
              "limit",
              "fileWorkbench.errors.querySizeLimit",
            ),
          );
        else output += chunk;
      });
      child.once("error", () => {
        failure = new FileOperationError(
          "invalid",
          "fileWorkbench.errors.sqliteUnavailable",
        );
      });
      child.stdin.on("error", () => {
        /* A killed or failed child may close stdin first. */
      });
      child.once("close", (code) => {
        clearTimeout(timer);
        if (failure) return reject(failure);
        try {
          const result = JSON.parse(output);
          if (code !== 0 || result.failed) throw new Error("query");
          resolve(result);
        } catch {
          reject(
            new FileOperationError(
              "invalid",
              "fileWorkbench.errors.queryFailed",
            ),
          );
        }
      });
      child.stdin.end(JSON.stringify({ path, query }));
    });
  } finally {
    activeQueries--;
  }
}
