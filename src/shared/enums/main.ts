// Main-owned application vocabulary, shared with preload/Renderer for IPC.
// This module must stay independent of Electron, Node and native SDK modules.
export const BindingPhase = {
  Unavailable: "unavailable",
  Initializing: "initializing",
  Unbound: "unbound",
  Creating: "creating",
  Waiting: "waiting",
  AwaitingConfirmation: "awaiting-confirmation",
  Confirming: "confirming",
  Recovering: "recovering",
  Syncing: "syncing",
  Bound: "bound",
  Unbinding: "unbinding",
} as const;

export const BindingError = {
  Unavailable: "unavailable",
  SdkFailed: "sdk-failed",
  DevicePending: "device-pending",
  RequestFailed: "request-failed",
  InvalidResponse: "invalid-response",
  ActiveRound: "active-round",
  Expired: "expired",
  AttemptsExhausted: "attempts-exhausted",
  AlreadyBound: "already-bound",
  CleanupPending: "cleanup-pending",
  Unsupported: "unsupported",
  AuthorizationChanged: "authorization-changed",
} as const;

export const BindingAction = {
  Start: "start",
  Confirm: "confirm",
  CancelRound: "cancel-round",
  Authorize: "authorize",
  Unbind: "unbind",
} as const;

export const SdkDevtoolsKind = {
  Call: "call",
  Push: "push",
  Command: "command",
} as const;
export type SdkDevtoolsKind =
  (typeof SdkDevtoolsKind)[keyof typeof SdkDevtoolsKind];
export const SdkDevtoolsStatus = {
  Pending: "pending",
  Ok: "ok",
  Error: "error",
  Received: "received",
} as const;
export const SdkDevtoolsAction = { Clear: "clear" } as const;

export const ProjectLoadStatus = {
  Loading: "loading",
  Ready: "ready",
  Error: "error",
} as const;

export const ProjectSource = { Local: "local", Sdk: "sdk" } as const;
