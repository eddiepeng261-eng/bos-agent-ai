import type { TurnPart } from "../../shared/agent.js";

export function sameTurnParts(left: TurnPart[], right: TurnPart[]): boolean {
  if (left.length !== right.length) return false;
  return left.every((part, index) => {
    const other = right[index];
    if (!other || part.type !== other.type) return false;
    if (part.type === "text" && other.type === "text")
      return (!part.messageKey || !other.messageKey || part.messageKey === other.messageKey) &&
        part.text === other.text && part.thinking === other.thinking;
    return (
      part.type === "tools" &&
      other.type === "tools" &&
      part.ids.length === other.ids.length &&
      part.ids.every((id, toolIndex) => id === other.ids[toolIndex])
    );
  });
}

/** Compare only content that can create a duplicate visible assistant item.
 * Thinking metadata can be redacted or arrive in a different frame while the
 * rendered reply text and tool sequence are the same. */
export function sameVisibleTurnParts(left: TurnPart[], right: TurnPart[]): boolean {
  // Ordered content now represents reasoning as its own part. A replay can
  // omit that metadata while carrying exactly the same reply and tool calls.
  const visibleLeft = left.filter((part) => part.type === "tools" || part.text.trim().length > 0);
  const visibleRight = right.filter((part) => part.type === "tools" || part.text.trim().length > 0);
  if (!visibleLeft.length || !visibleRight.length) return sameTurnParts(left, right);
  left = visibleLeft;
  right = visibleRight;
  if (left.length !== right.length) return false;
  return left.every((part, index) => {
    const other = right[index];
    if (!other || part.type !== other.type) return false;
    if (part.type === "text" && other.type === "text")
      return (!part.messageKey || !other.messageKey || part.messageKey === other.messageKey) &&
        part.text === other.text;
    return (
      part.type === "tools" &&
      other.type === "tools" &&
      part.ids.length === other.ids.length &&
      part.ids.every((id, toolIndex) => id === other.ids[toolIndex])
    );
  });
}
