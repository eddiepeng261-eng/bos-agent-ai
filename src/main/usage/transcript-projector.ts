/** Incremental JSONL projection. Only usage metadata survives a chunk/checkpoint. */
type Frame = {
  object: boolean;
  path: string | null;
  phase: "keyOrEnd" | "key" | "colon" | "value" | "valueOrEnd" | "commaOrEnd";
  key?: string;
};
type Token = {
  string: boolean;
  key: boolean;
  path: string | null;
  raw: string | null;
  escape: boolean;
  unicode: number;
};
type State = {
  frames: Frame[];
  token?: Token;
  value: Record<string, unknown>;
  started: boolean;
  done: boolean;
  invalid: boolean;
};
const objects = new Set(["", "message", "usage", "message.usage", "data", "data.usage"]);
const fields = new Set([
  "id",
  "type",
  "customType", "data.provider", "data.model", "data.timestamp", "data.stopReason",
  "timestamp",
  "provider",
  "model",
  "stopReason",
  "message.role",
  "message.provider",
  "message.model",
  "message.timestamp",
  "message.stopReason",
  ...["usage", "message.usage", "data.usage"].flatMap((prefix) =>
    ["totalTokens", "input", "output", "cacheRead", "cacheWrite"].map(
      (key) => `${prefix}.${key}`,
    ),
  ),
]);
const fresh = (): State => ({
  frames: [],
  value: {},
  started: false,
  done: false,
  invalid: false,
});

export class TranscriptProjector {
  private state: State;
  constructor(saved?: string | null) {
    this.state = saved ? (JSON.parse(saved) as State) : fresh();
  }

  checkpoint() {
    return JSON.stringify(this.state);
  }

  private assign(path: string | null, value: unknown) {
    if (!path || (!fields.has(path) && !objects.has(path))) return;
    const keys = path.split(".");
    let target = this.state.value;
    for (const key of keys.slice(0, -1)) {
      const next = target[key];
      if (!next || typeof next !== "object" || Array.isArray(next)) return;
      target = next as Record<string, unknown>;
    }
    target[keys[keys.length - 1]] = value;
  }

  private finishToken() {
    const { token, frames } = this.state;
    if (!token) return;
    try {
      const value: unknown = token.raw === null ? null : JSON.parse(token.raw);
      if (token.key) {
        const frame = frames[frames.length - 1];
        frame.key = typeof value === "string" ? value : undefined;
        frame.phase = "colon";
      } else this.assign(token.path, value);
    } catch {
      this.state.invalid = true;
    }
    this.state.token = undefined;
    if (!frames.length) this.state.done = true;
  }

  private append(text: string) {
    const token = this.state.token!;
    if (token.raw !== null)
      token.raw =
        token.raw.length + text.length > 8192 ? null : token.raw + text;
  }

  feed(text: string, consume: (line: string) => void) {
    // Jump through ordinary string spans in native regexp code, including huge bodies.
    const special = /["\\\x00-\x1f]/g;
    for (let i = 0; i < text.length; i++) {
      const char = text[i];
      if (char === "\n") {
        if (this.state.token && !this.state.token.string) this.finishToken();
        if (
          !this.state.invalid &&
          this.state.done &&
          !this.state.frames.length &&
          !this.state.token
        )
          consume(JSON.stringify(this.state.value));
        this.state = fresh();
        continue;
      }
      if (this.state.invalid) continue;
      const token = this.state.token;
      if (token?.string) {
        if (token.unicode) {
          if (!/[0-9a-f]/i.test(char)) this.state.invalid = true;
          token.unicode--;
          this.append(char);
        } else if (token.escape) {
          if (char === "u") token.unicode = 4;
          else if (!'"\\/bfnrt'.includes(char)) this.state.invalid = true;
          token.escape = false;
          this.append(char);
        } else if (char === '"') {
          this.append(char);
          this.finishToken();
        } else if (char === "\\") {
          token.escape = true;
          this.append(char);
        } else if (char.charCodeAt(0) < 32) this.state.invalid = true;
        else {
          special.lastIndex = i;
          const end = special.exec(text)?.index ?? text.length;
          if (token.raw !== null) this.append(text.slice(i, end));
          i = end - 1;
        }
        continue;
      }
      if (token) {
        if (!/[\s,\]}]/.test(char)) {
          this.append(char);
          continue;
        }
        this.finishToken();
        if (this.state.invalid) continue;
      }
      if (char === " " || char === "\r" || char === "\t") continue;
      const frames = this.state.frames;
      const frame = frames[frames.length - 1];
      if (char === "}" || char === "]") {
        if (
          !frame ||
          frame.object !== (char === "}") ||
          !["keyOrEnd", "valueOrEnd", "commaOrEnd"].includes(frame.phase)
        ) {
          this.state.invalid = true;
          continue;
        }
        frames.pop();
        if (!frames.length) this.state.done = true;
        continue;
      }
      if (char === ",") {
        if (frame?.phase !== "commaOrEnd") this.state.invalid = true;
        else frame.phase = frame.object ? "key" : "value";
        continue;
      }
      if (char === ":") {
        if (frame?.phase !== "colon") this.state.invalid = true;
        else frame.phase = "value";
        continue;
      }
      const key = frame?.phase === "keyOrEnd" || frame?.phase === "key";
      if (key) {
        if (char !== '"') this.state.invalid = true;
        else
          this.state.token = {
            string: true,
            key: true,
            path: null,
            raw: frame.path === null ? null : '"',
            escape: false,
            unicode: 0,
          };
        continue;
      }
      if (
        (frame && frame.phase !== "value" && frame.phase !== "valueOrEnd") ||
        (!frame && this.state.started)
      ) {
        this.state.invalid = true;
        continue;
      }
      const path = !frame
        ? ""
        : frame.path === null || !frame.object || frame.key === undefined
          ? null
          : [frame.path, frame.key].filter(Boolean).join(".");
      if (frame) frame.phase = "commaOrEnd";
      this.state.started = true;
      if (char === "{" || char === "[") {
        if (frames.length >= 128) {
          this.state.invalid = true;
          continue;
        }
        const selected =
          char === "{" && path !== null && objects.has(path) ? path : null;
        if (path === "" && selected === null) {
          this.state.invalid = true;
          continue;
        }
        if (selected) this.assign(selected, {});
        else this.assign(path, null);
        frames.push({
          object: char === "{",
          path: selected,
          phase: char === "{" ? "keyOrEnd" : "valueOrEnd",
        });
      } else {
        if (path === "") {
          this.state.invalid = true;
          continue;
        }
        this.state.token = {
          string: char === '"',
          key: false,
          path,
          raw:
            path !== null && fields.has(path)
              ? char
              : char === '"'
                ? null
                : char,
          escape: false,
          unicode: 0,
        };
      }
    }
  }
}
