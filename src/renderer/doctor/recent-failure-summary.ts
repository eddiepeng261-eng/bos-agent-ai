import type { DiagnosticsEvent, DiagnosticsFields } from "../../shared/diagnostics";
import type { doctorRecentFailuresZh } from "../../shared/locales/doctor-recent-failures";

type Area = keyof typeof doctorRecentFailuresZh.area;
type Status = keyof typeof doctorRecentFailuresZh.status;

const hostAreas: Record<DiagnosticsFields["host.failure"]["boundary"], Area> = {
  renderer: "interface",
  ipc: "desktop",
  preload: "desktop",
  session_start: "sessionStart",
  projection: "sessionUpdate",
  cleanup: "cleanup",
  sdk_initialize: "serviceStart",
  sdk_release: "service",
  sdk_projects: "projects",
  sdk_device_settings: "phoneSettings",
  browser_cleanup: "browser",
  computer_control: "computer",
  doctor_upload: "feedback",
  resource_prepare: "attachments",
  sdk_delivery: "sync",
};

const runtimeAreas: Record<DiagnosticsFields["runtime.failure"]["boundary"], Area> = {
  model: "model",
  tool: "tool",
  subagent: "subagent",
  transport: "connection",
  process: "runtime",
};

const eventAreas: Partial<Record<DiagnosticsEvent["name"], Area>> = {
  "host.startup": "startup",
  "host.resolver": "runtimeSetup",
  "session.lifecycle": "session",
  "host.auth_model": "account",
  "host.credential_storage": "credentials",
  "host.sandbox": "access",
  "host.approval": "approval",
  "prompt.admission": "message",
  "prompt.config": "messageSettings",
  "host.message_queue": "queue",
  "host.event_queue": "sessionUpdate",
  "gateway.request": "model",
  "rpc.command": "runtimeRequest",
  "process.lifecycle": "runtime",
  "host.app_notification": "notification",
  "host.worktree": "worktree",
  "host.scheduled": "scheduled",
  "computer.operation": "computer",
  "file.operation": "files",
  "host.remote_command": "phone",
  "host.figma": "figma",
};

const outcomeStatuses: Partial<Record<string, Status>> = {
  outcome_unknown: "unconfirmed",
  rejected: "rejected",
  native_rejected: "rejected",
  timeout: "timeout",
  unavailable: "unavailable",
  invalid: "invalid",
  process_lost: "interrupted",
  not_accepted: "notAccepted",
};

export function summarizeRecentFailure(event: DiagnosticsEvent) {
  const { name, fields } = event;
  const area = event.name === "host.failure" ? hostAreas[event.fields.boundary]
    : event.name === "runtime.failure" ? runtimeAreas[event.fields.boundary]
    : eventAreas[name] ?? "application";
  const outcome = "outcome" in fields ? fields.outcome : undefined;
  const status = (outcome && outcomeStatuses[outcome]) || "failed";
  const reason = "reasonCode" in fields ? fields.reasonCode : undefined;
  const phase = "phase" in fields ? fields.phase : undefined;
  const explanation = name === "rpc.command" && phase === "timeout" ? "rpcTimeout"
    : name === "rpc.command" && phase === "transport_lost" ? "rpcDisconnected"
    : status === "unconfirmed" ? "noConfirmation" : "noReason";
  const details = {
    name,
    eventId: event.eventId,
    outcome,
    reasonCode: reason,
    boundary: "boundary" in fields ? fields.boundary : undefined,
    stage: "stage" in fields ? fields.stage : undefined,
    phase,
    command: "command" in fields ? fields.command : undefined,
    httpStatus: "httpStatus" in fields ? fields.httpStatus : undefined,
  };
  return { area, status, reason, explanation, details };
}
