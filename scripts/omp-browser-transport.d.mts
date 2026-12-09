import type { ZodType } from "zod";
import type { BrowserRunIdentity } from "../src/main/computer-use/identity";
export interface RelayConnection {
  identity: BrowserRunIdentity;
  endpoint: string;
  agentToken: string;
  peerToken: string;
}
export type RelayControl =
  | {
      type: "initialize";
      identity: BrowserRunIdentity;
      agentToken: string;
      peerToken: string;
    }
  | { type: "stop" };
export const relayControlSchema: ZodType<RelayControl>;
export const relayConnectionSchema: ZodType<RelayConnection>;
export function startWithPortRetries<T>(
  findPort: () => Promise<number>,
  start: (port: number) => T,
): Promise<T>;
export type BrowserContextCommand =
  | {
      action: "begin" | "resume";
      identity: BrowserRunIdentity;
      endpoint: string;
      agentToken: string;
    }
  | { action: "end" | "suspend"; identity: BrowserRunIdentity };
export function setBrowserContext(
  input: unknown,
  nativeOwnerId: string,
  releaseOwner: (owner: string) => Promise<unknown>,
): Promise<{ active: boolean }>;
export function enterBrowser(
  session: { getSessionId?: () => string },
  parameters: unknown,
  context: { signal?: AbortSignal },
): { signal: AbortSignal; finish: () => void };
export function managedBrowserKind(
  parameters: unknown,
  session: { getSessionId?: () => string },
): { kind: "relay"; cdpUrl: string };
export function managedHeaders(endpoint: string): { Authorization: string };
export function connectManagedBrowser(
  puppeteer: { connect: (options: unknown) => Promise<unknown> },
  kind: { kind: string; cdpUrl?: string },
  options: { signal?: AbortSignal },
): Promise<unknown>;

export function browserImageDigests(
  content: unknown[],
): Array<{ mimeType: string; sha256: string }>;
export function browserPresentationInput(
  output: unknown,
  displays: unknown[],
): boolean;
export function browserPresentationProof(
  output: unknown,
  image: unknown,
  displays: unknown[],
):
  | {
      op: string;
      detail: string;
      bosagentBrowserImages: Array<{ mimeType: string; sha256: string }>;
    }
  | undefined;
