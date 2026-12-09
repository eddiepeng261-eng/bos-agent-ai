import type { CuaComputerParams } from "../../shared/cua-computer";
import type { CuaDriverClient } from "./cua-driver";
import type { WindowEntry } from "./cua-catalog";

type GestureObservation = { driverSession: string; elements: Set<string>; width: number; height: number; captureId: string | null; delivery?: "background" | "foreground"; query?: string };

/**
 * Every input is followed by a full `get_window_state` in the same tool call,
 * so the Driver's own post-action window watch (up to 300 ms on macOS) only
 * adds latency. `none` skips it; the watch keeps running detached and its focus
 * protection is unchanged. `move_cursor` has no such report to skip.
 */
const NO_POST_ACTION_WAIT = { post_action_wait: "none" } as const;

export function mapCuaGesture(
  target: WindowEntry,
  observation: GestureObservation,
  gesture: Extract<CuaComputerParams, { action: "act" }>["gesture"],
): { tool: Parameters<CuaDriverClient["invoke"]>[0]; args: Record<string, unknown> } | null {
  // The Driver addresses a window flatly: `pid` + `window_id` + `session`.
  const base = {
    session: observation.driverSession,
    pid: target.pid,
    window_id: target.windowId.toString(),
  };
  const token = (ref: string): string | null => (observation.elements.has(ref) ? ref : null);
  // Coordinates are pixels of the exact image the model saw; a point outside
  // it cannot be mapped to that frame and must not be sent as a guess.
  const inside = (point: { x: number; y: number }): boolean =>
    observation.width > 0 &&
    observation.height > 0 &&
    point.x >= 0 &&
    point.y >= 0 &&
    point.x < observation.width &&
    point.y < observation.height;
  // Bind the exact capture when the Driver provides one; otherwise pass the
  // window and screenshot coordinates and let the Driver decide availability.
  const capture = observation.captureId ? { capture_id: observation.captureId } : {};
  switch (gesture.type) {
    case "click":
    case "double_click": {
      const tool = gesture.type === "click" ? "click" : "double_click";
      if ("elementRef" in gesture.at) {
        const elementToken = token(gesture.at.elementRef);
        return elementToken
          ? { tool, args: { ...base, element_token: elementToken, delivery_mode: observation.delivery ?? "background", ...NO_POST_ACTION_WAIT } }
          : null;
      }
      // Main must resolve an exact observed label before reaching the Driver.
      if ("label" in gesture.at) return null;
      if (!inside(gesture.at)) return null;
      return {
        tool,
        args: {
          ...base,
          ...capture,
          x: gesture.at.x,
          y: gesture.at.y,
          delivery_mode: observation.delivery ?? "background",
          ...NO_POST_ACTION_WAIT,
        },
      };
    }
    case "move":
      if (!inside(gesture.at)) return null;
      return {
        tool: "move_cursor",
        args: { ...base, ...capture, x: gesture.at.x, y: gesture.at.y },
      };
    case "type": {
      // Typing always binds the observed window; the Driver resolves focus.
      if (!gesture.elementRef)
        return { tool: "type_text", args: { ...base, text: gesture.text, delivery_mode: observation.delivery ?? "background", ...NO_POST_ACTION_WAIT } };
      const elementToken = token(gesture.elementRef);
      return elementToken
        ? { tool: "type_text", args: { ...base, text: gesture.text, element_token: elementToken, delivery_mode: observation.delivery ?? "background", ...NO_POST_ACTION_WAIT } }
        : null;
    }
    case "key":
      return gesture.keys.length === 1
        ? { tool: "press_key", args: { ...base, key: gesture.keys[0], delivery_mode: observation.delivery ?? "background", ...NO_POST_ACTION_WAIT } }
        : {
            tool: "press_key",
            args: { ...base, key: gesture.keys.at(-1), modifiers: gesture.keys.slice(0, -1), delivery_mode: observation.delivery ?? "background", ...NO_POST_ACTION_WAIT },
          };
    case "scroll": {
      const at = gesture.at ?? {
        x: Math.floor(observation.width / 2),
        y: Math.floor(observation.height / 2),
      };
      if (!inside(at)) return null;
      return {
        tool: "scroll",
        args: {
          ...base,
          ...capture,
          x: at.x,
          y: at.y,
          direction: gesture.direction,
          amount: gesture.amount,
          delivery_mode: observation.delivery ?? "background",
          ...NO_POST_ACTION_WAIT,
        },
      };
    }
    case "drag":
      if (!inside(gesture.from) || !inside(gesture.to)) return null;
      return {
        tool: "drag",
        args: {
          ...base,
          ...capture,
          from_x: gesture.from.x,
          from_y: gesture.from.y,
          to_x: gesture.to.x,
          to_y: gesture.to.y,
          delivery_mode: observation.delivery ?? "background",
          ...NO_POST_ACTION_WAIT,
        },
      };
  }
}

