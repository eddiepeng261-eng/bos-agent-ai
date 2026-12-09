import { z } from "zod";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import {
  readOptionalText,
  writeAtomicFile,
} from "../../infrastructure/atomic-file";
import type { ParsedBrowseUrl } from "./policy";

const grantSchema = z
  .object({
    origin: z.string().min(1).max(4096),
    persist: z.boolean(),
    runId: z.string().uuid().nullable(),
    localhost: z.boolean(),
    grantedAt: z.string(),
  })
  .strict();
const recordSchema = z
  .object({
    profileId: z.string().uuid().optional(),
    grants: z.array(grantSchema).max(200),
  })
  .strict();
const fileSchema = z
  .object({
    sessions: z.record(z.string().uuid(), recordSchema),
    applicationOrigins: z.array(z.string().min(1).max(4096)).default([]),
    applicationProfileId: z.string().uuid().optional(),
  })
  .strict();
export type ComputerUseGrant = z.infer<typeof grantSchema>;
type GrantData = z.infer<typeof fileSchema>;

/** New OMP host storage only; publish memory only after an atomic disk commit. */
export class GrantStore {
  private data: GrantData = { sessions: {}, applicationOrigins: [] };
  constructor(private path: string) {
    const text = readOptionalText(path);
    if (!text) return;
    try {
      const loaded = fileSchema.parse(JSON.parse(text));
      for (const record of Object.values(loaded.sessions))
        record.grants = record.grants.filter((grant) => grant.persist);
      this.data = loaded;
    } catch {
      // Keep the empty state if the file cannot be decoded.
    }
  }
  private update(mutate: (draft: GrantData) => void): void {
    const draft = structuredClone(this.data);
    mutate(draft);
    fileSchema.parse(draft);
    writeAtomicFile(this.path, JSON.stringify(draft, null, 2));
    this.data = draft;
  }
  profileId(sessionId: string): string {
    z.string().uuid().parse(sessionId);
    const existing = this.peekProfileId(sessionId);
    if (existing) return existing;
    const profileId = randomUUID();
    this.update((draft) => {
      const record = draft.sessions[sessionId] ?? { grants: [] };
      draft.sessions[sessionId] = { ...record, profileId };
    });
    return profileId;
  }
  peekProfileId(sessionId: string): string | undefined {
    return this.data.sessions[sessionId]?.profileId;
  }
  peekApplicationProfileId(): string | undefined {
    return this.data.applicationProfileId;
  }
  applicationProfileId(preferredSessionId?: string, purging?: ReadonlySet<string>): string {
    if (this.data.applicationProfileId) return this.data.applicationProfileId;

    const preferred = preferredSessionId && this.peekProfileId(preferredSessionId);
    const legacy = Object.values(this.data.sessions).flatMap(({ profileId }) =>
      profileId && !purging?.has(profileId) ? [profileId] : [],
    );
    // Reuse the opened session or an unambiguous existing profile in place.
    // Cookies and site databases from different accounts cannot be merged.
    const profileId = preferred && !purging?.has(preferred)
      ? preferred
      : legacy.length === 1 ? legacy[0]! : randomUUID();
    this.update((draft) => {
      draft.applicationProfileId = profileId;
    });
    return profileId;
  }
  hasGrant(
    sessionId: string,
    target: ParsedBrowseUrl,
    runId: string | null,
  ): boolean {
    return (
      this.data.applicationOrigins.includes(target.origin) ||
      (this.data.sessions[sessionId]?.grants.some((grant) =>
        matchesGrant(grant, target, runId),
      ) ?? false)
    );
  }
  grant(
    sessionId: string,
    target: ParsedBrowseUrl,
    decision: "allow_run" | "allow_persist",
    runId: string | null,
  ): void {
    z.string().uuid().parse(sessionId);
    if (decision === "allow_persist") {
      if (!this.data.applicationOrigins.includes(target.origin))
        this.update((draft) => {
          draft.applicationOrigins.push(target.origin);
        });
      return;
    }
    this.grantSession(sessionId, target, z.string().uuid().parse(runId));
  }
  rememberManualVisit(sessionId: string, target: ParsedBrowseUrl): void {
    z.string().uuid().parse(sessionId);
    if (!this.hasGrant(sessionId, target, null))
      this.grantSession(sessionId, target, null);
  }
  private grantSession(
    sessionId: string,
    target: ParsedBrowseUrl,
    runId: string | null,
  ): void {
    this.update((draft) => {
      const record = draft.sessions[sessionId] ?? { grants: [] };
      record.grants = record.grants.filter(
        (grant) => !matchesGrant(grant, target, runId),
      );
      record.grants.push({
        origin: target.localhost
          ? `http://${target.hostname}:${target.port}`
          : target.origin,
        persist: runId === null,
        runId,
        localhost: target.localhost,
        grantedAt: new Date().toISOString(),
      });
      draft.sessions[sessionId] = record;
    });
  }
  clearRunGrants(sessionId: string, runId: string): void {
    if (!this.data.sessions[sessionId]) return;
    this.update((draft) => {
      draft.sessions[sessionId]!.grants = draft.sessions[
        sessionId
      ]!.grants.filter((grant) => grant.persist || grant.runId !== runId);
    });
  }
  revokeSession(sessionId: string): void {
    if (this.data.sessions[sessionId])
      this.update((draft) => {
        delete draft.sessions[sessionId];
      });
  }
}
function matchesGrant(
  grant: ComputerUseGrant,
  target: ParsedBrowseUrl,
  runId: string | null,
): boolean {
  if (!grant.persist && (!grant.runId || grant.runId !== runId)) return false;
  return grant.localhost
    ? target.localhost &&
        grant.origin === `http://${target.hostname}:${target.port}`
    : grant.origin === target.origin;
}
export function grantsPath(hostRoot: string): string {
  return join(hostRoot, "computer-use-grants.json");
}
