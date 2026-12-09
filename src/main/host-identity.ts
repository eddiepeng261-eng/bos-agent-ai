import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/**
 * A stable identity for this installation. A plan is bound to it when created so
 * a copy of the data on another machine does not quietly run it there
 * (optimization spec 7.3). It is not a login identity: scheduling still needs no
 * account, and nothing is synced between machines.
 */
export function loadHostIdentity(root: string): string {
  const file = join(root, "pc-id");
  try {
    const stored = readFileSync(file, "utf8").trim();
    if (stored) return stored;
  } catch {
    /* First run: create one below. */
  }
  const created = randomUUID();
  try {
    mkdirSync(root, { recursive: true });
    writeFileSync(file, created, { mode: 0o600 });
  } catch {
    // An unwritable root still gets an identity for this run; the next launch
    // will simply create a new one and bind new plans to it.
  }
  return created;
}
