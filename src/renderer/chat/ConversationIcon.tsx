/** Cube glyphs inherit the message action's theme color through a mask. */
export function ConversationIcon({
  name,
}: {
  name: "copy" | "check" | "code" | "curly-brackets" | "terminal-line";
}) {
  return (
    <span
      className={`conversation-icon conversation-icon-${name}`}
      aria-hidden="true"
    />
  );
}
