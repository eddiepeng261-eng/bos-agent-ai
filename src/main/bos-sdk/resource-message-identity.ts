import type { ResourcePart } from "./resource-journal";

function object(raw: unknown): Record<string, unknown> | undefined {
  try {
    const value = typeof raw === "string" ? JSON.parse(raw) : raw;
    return value && typeof value === "object" && !Array.isArray(value) ? value : undefined;
  } catch { return undefined; }
}

export function resourceClientId(row: Record<string, unknown>): string | undefined {
  const id = object(row.content)?.client_msg_id;
  return typeof id === "string" && id ? id : undefined;
}

export function hasResourceMarker(row: Record<string, unknown>, submission: string, part: ResourcePart): boolean {
  const marker = object(object(row.ext)?.bos_resource);
  return marker?.version === 1 && marker.submission_id === submission && marker.part_id === part.id;
}

/** SDK replaces the marked local row; the server row may retain only client_msg_id. */
export function ownsResourceMessage(row: Record<string, unknown>, submission: string, part: ResourcePart): boolean {
  return part.messageId === row.id || hasResourceMarker(row, submission, part) ||
    Boolean(part.clientId && (part.clientId === row.id || part.clientId === resourceClientId(row)));
}
