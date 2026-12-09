import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

// Fixed OMP 18.4.3 hooks: native stream lifecycle/object identity joins the
// append result. Input origins never allocate execution identities.
const scope = new AsyncLocalStorage();
const records = new WeakMap();
const announced = new WeakSet();
const tickets = new WeakMap();
const settlers = new WeakMap();
let output;
const id = value => typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value) ? value : undefined;
const token = prefix => `${prefix}-${randomUUID()}`;
const causeKeys = ["rpcId", "runId", "queueId", "hostOperationId", "causeExecutionId", "causeToolCallId", "jobId"];

function safely(fn) {
  try { return fn(); } catch { return undefined; }
}
function emit(kind, source, fields = {}) {
  return safely(() => {
    if (!output) return false;
    output({ type: "bosagent_provenance", version: 1, kind, source, ...fields });
    return true;
  }) === true;
}
function backgroundCause(current, jobId) {
  const cause = { trigger: "background" };
  if (current?.source) {
    cause.causeExecutionId = current.source.executionId;
    for (const key of ["runId", "queueId", "hostOperationId"]) {
      if (current.source[key]) cause[key] = current.source[key];
    }
  }
  if (id(current?.toolCallId)) cause.causeToolCallId = current.toolCallId;
  if (id(jobId)) cause.jobId = jobId;
  return Object.freeze(cause);
}
function sourceFor(initialCause) {
  const source = { version: 1, executionId: token("exec"), trigger: initialCause?.trigger ?? "background" };
  // These fields describe the initial cause only. execution_input facts are
  // the authoritative, incrementally complete set of actually consumed input.
  for (const key of causeKeys) {
    if (key !== "jobId" && initialCause?.[key]) source[key] = initialCause[key];
  }
  return Object.freeze(source);
}
function remember(message, inputCause, requestScope) {
  let record = records.get(message);
  if (record) return record;
  record = { messageId: token("msg"), inputCause, requestScope };
  records.set(message, record);
  return record;
}
function decorate(event, record) {
  event.bosagentSource = record.source;
  if (record.inputCause) event.bosagentInputCause = record.inputCause;
  if (record.inputCauses) event.bosagentInputCauses = record.inputCauses;
  if (record.overflow) event.bosagentCauseOverflow = record.overflow;
  if (event.message) event.messageId = record.messageId;
}
function consume(current, record, role) {
  if (current.ledger.consumed.has(record)) return;
  current.ledger.consumed.add(record);
  if (record.requestScope) record.requestScope.executedSource ??= current.source;
  const consumeCause = inputCause => {
    current.ledger.inputCount++;
    if (!emit("execution_input", current.source, {
      phase: "consumed", messageId: record.messageId, inputCause,
    })) current.ledger.complete = false;
  };
  if (record.inputCauses) {
    for (const cause of record.inputCauses) consumeCause(cause);
    if (record.inputCauses.length === 0 || record.overflow) current.ledger.complete = false;
  } else if (record.inputCause) consumeCause(record.inputCause);
  else current.ledger.complete = false;
  if (role === "user" && record.inputCause) {
    if (!emit("input_consumed", current.source, {
      messageId: record.messageId, role: "user", inputCause: record.inputCause,
    })) current.ledger.complete = false;
  }
}

export function setOutput(write) { output = write; }

export function installMessageControl(session) {
  const steer = session.agent.steer.bind(session.agent);
  session.agent.steer = message => {
    queueInput(message);
    return steer(message);
  };
}

export function captureTicket(ticket) {
  safely(() => {
    const current = scope.getStore();
    if (current?.request) tickets.set(ticket, current);
  });
  return ticket;
}

export function ticketFrame(ticket, frame) {
  safely(() => {
    const source = tickets.get(ticket)?.executedSource;
    if (source && announced.has(source)) frame.bosagentSource = source;
  });
  return frame;
}

export function settleObserve(watcher, event) {
  safely(() => {
    if (event.type === "agent_end" && event.bosagentSource) settlers.set(watcher, event.bosagentSource);
  });
}

export function settledFrame(watcher, frame) {
  safely(() => {
    const source = settlers.get(watcher);
    if (source) frame.bosagentSource = source;
  });
  return frame;
}

export function rpcHandler(handler) {
  return command => {
    let context;
    safely(() => {
      if (!["prompt", "steer", "follow_up", "abort_and_prompt"].includes(command.type)) return;
      const host = command.bosagentContext?.version === 1 ? command.bosagentContext : {};
      const request = { trigger: "rpc" };
      for (const [key, value] of Object.entries({
        rpcId: command.id, runId: host.runId, queueId: host.queueId, hostOperationId: host.hostOperationId, jobId: host.jobId,
      })) if (id(value)) request[key] = value;
      context = { request: Object.freeze(request) };
    });
    return scope.run(context, () => handler(command));
  };
}

export function queueInput(message) {
  safely(() => {
    if (records.has(message)) return;
    const current = scope.getStore();
    if (!current) return;
    remember(message, current.request ?? backgroundCause(current), current.request ? current : undefined);
  });
}

export function markInput(message) {
  safely(() => {
    const current = scope.getStore();
    if (current?.source) remember(message).nativeInputSource = current.source;
  });
}

export function runExecution(agent, messages, run) {
  let context;
  safely(() => {
    const current = scope.getStore();
    let first;
    if (messages) for (const message of messages) {
      first = records.get(message);
      if (first?.inputCause || first?.inputCauses?.length) break;
    }
    const initialCause = first?.inputCause ?? first?.inputCauses?.[0] ?? current?.request ?? backgroundCause(current);
    const source = sourceFor(initialCause);
    context = { source, agent, open: [], ledger: {
      inputCount: 0, complete: true, ended: false, consumed: new WeakSet(),
    } };
    if (current?.request) current.executedSource ??= source;
    if (messages) for (const message of messages) {
      remember(message, initialCause, current?.request ? current : undefined);
    }
  });
  // Business exceptions propagate unchanged; the callback is never retried.
  return scope.run(context, run);
}

export function withTool(toolCallId, run) {
  const current = scope.getStore();
  return scope.run(current ? { ...current, toolCallId: id(toolCallId) } : undefined, run);
}

export function observe(event) {
  const current = scope.getStore();
  if (!current?.source) return event;
  try {
    if (event.type === "agent_start" && !announced.has(current.source)) {
      announced.add(current.source);
      if (!emit("execution", current.source)) current.ledger.complete = false;
    }
    if (!event.message || !["message_start", "message_update", "message_end"].includes(event.type)) {
      event.bosagentSource = current.source;
      if (event.type === "agent_end" && !current.ledger.ended) {
        current.ledger.ended = true;
        emit("execution_end", current.source, {
          inputCount: current.ledger.inputCount, inputCausesComplete: current.ledger.complete,
        });
      }
      return event;
    }
    const message = event.message;
    let record = records.get(message);
    if (event.type === "message_start") {
      record ??= remember(message);
      if (record.source && record.source !== current.source) {
        // A native replay can consume the same input object in a new loop.
        // It is a new stream lifecycle, not a mutation of the old identity.
        record = { ...record, messageId: token("msg"), source: current.source };
        records.set(message, record);
      }
      record.source ??= current.source;
      if (current.open.length === 64) {
        current.open.shift();
        current.ledger.complete = false;
        event.bosagentIdentityGap = "open-message-limit";
      }
      current.open.push({ role: message.role, record });
      if (record.nativeInputSource === current.source) {
        consume(current, record, message.role);
        if (!record.inputCause && !record.inputCauses?.length) event.bosagentIdentityGap = "input-cause-unavailable";
      }
    } else {
      const index = current.open.findLastIndex(entry => entry.role === message.role);
      record ??= index < 0 ? remember(message) : current.open[index].record;
      record.source ??= current.source;
      records.set(message, record);
      if (event.type === "message_end" && index >= 0) current.open.splice(index, 1);
    }
    decorate(event, record);
  } catch {
    current.ledger.complete = false;
  }
  return event;
}

export function appended(manager, message, entryId) {
  safely(() => {
    const record = records.get(message);
    if (!record?.source || !id(entryId)) return;
    const nativeSessionId = id(manager.getSessionId());
    emit("history_append", record.source, {
      messageId: record.messageId, entryId, ...(nativeSessionId ? { nativeSessionId } : {}),
      ...(["user", "assistant", "toolResult", "custom", "hookMessage"].includes(message.role)
        ? { role: message.role === "hookMessage" ? "custom" : message.role } : {}),
      ...(record.inputCause ? { inputCause: record.inputCause } : {}),
      ...(record.inputCauses ? { bosagentInputCauses: record.inputCauses } : {}),
    });
  });
}

export function captureJob(job) {
  safely(() => {
    const current = scope.getStore();
    // This is the real creator execution, not a new execution for a job row.
    if (current?.source) job.bosagentSource = current.source;
    job.bosagentInputCause = backgroundCause(current, job.id);
  });
  return job;
}

export function backgroundBatch(entries, build) {
  const message = build(entries);
  safely(() => {
    if (!message) return;
    const causes = [];
    let overflow = 0;
    for (const entry of entries) {
      const cause = entry.job?.bosagentInputCause;
      if (!cause) { overflow++; continue; }
      if (causes.length < 64) causes.push(cause);
      else overflow++;
    }
    const record = remember(message, causes.length === 1 && !overflow ? causes[0] : undefined);
    record.inputCauses = Object.freeze(causes);
    record.overflow = overflow;
  });
  return message;
}
