/** Type-only companion for the unchanged native diagnostics identity helper. */
export function setOutput(write: ((frame: Record<string, unknown>) => unknown) | undefined): void;
export function installMessageControl<Message, Result>(session: {
  agent: { steer(message: Message): Result };
}): void;
export function captureTicket<T>(ticket: T): T;
export function ticketFrame<T>(ticket: unknown, frame: T): T;
export function settleObserve(watcher: object, event: { type?: unknown; bosagentSource?: unknown }): void;
export function settledFrame<T>(watcher: object, frame: T): T;
export function rpcHandler<Command, Result>(handler: (command: Command) => Result): (command: Command) => Result;
export function queueInput(message: object): void;
export function markInput(message: object): void;
export function runExecution<Result>(agent: unknown, messages: Iterable<object> | null | undefined, run: () => Result): Result;
export function withTool<Result>(toolCallId: unknown, run: () => Result): Result;
export function observe<Event extends object>(event: Event): Event;
export function appended(manager: { getSessionId(): unknown }, message: object, entryId: unknown): void;
export function captureJob<Job>(job: Job): Job;
export function backgroundBatch<Entries extends Iterable<unknown>, Message>(entries: Entries, build: (entries: Entries) => Message): Message;
