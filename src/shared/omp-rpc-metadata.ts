// Finite names used by production RPC callers; unrecognised native commands never
// become diagnostic labels. OmpRpcCommand itself remains an open wire protocol.
export const RPC_COMMAND_NAMES = Object.freeze([
  "negotiate_protocol", "open_session", "get_state", "get_session_stats", "get_subagents",
  "get_messages", "get_messages_page", "get_tree", "prompt", "abort_and_prompt", "abort",
  "steer", "follow_up", "compact", "branch", "set_model", "set_thinking_level",
  "set_auto_compaction", "set_auto_retry", "set_subagent_subscription", "set_ask_dialog", "bosagent_move_cwd",
  "bosagent_workspace_state", "bosagent_navigate", "bosagent_fork", "bosagent_browser_context",
  "bosagent_computer_context", "bosagent_computer_status", "bosagent_computer_probe", "bosagent_computer_preview",
  "bosagent_stop_subagent", "bosagent_memory_status", "other",
] as const);
export type RpcCommandName = typeof RPC_COMMAND_NAMES[number];
export function rpcCommandName(command: string): RpcCommandName {
  return RPC_COMMAND_NAMES.includes(command as RpcCommandName) ? command as RpcCommandName : "other";
}
export const RPC_PHASES = Object.freeze([
  "accepted", "dispatched", "response", "local_rejected", "timeout", "cancelled", "transport_lost", "protocol_failed",
] as const);
export type RpcPhase = typeof RPC_PHASES[number];
export const RPC_OUTCOMES = Object.freeze(["pending", "succeeded", "native_rejected", "not_started", "outcome_unknown"] as const);
export type RpcOutcome = typeof RPC_OUTCOMES[number];
