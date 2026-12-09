/** Turn native async delivery prompts into display text without changing the
 * stored message or the content OMP delivers to the model. */
export function customMessageDisplayText(
  text: string,
  customType: unknown,
): string {
  if (customType !== "async-result") return text;
  // Only unwrap OMP's complete outer envelope. Job-controlled harness tags are
  // escaped by the native producer; ordinary HTML still follows Markdown policy.
  const trimmed = text.trim();
  const envelope = trimmed.match(
    /^<system-notice>\r?\n([\s\S]*?)\r?\n<\/system-notice>(?=\r?\n|$)/,
  );
  const body = envelope
    ? envelope[1]!.replace(
        /^(?:Background job \S+ has completed\. Resume your work using the result below\.|\d+ background jobs have completed\. Resume your work using the results below\.)\r?\n+/,
        "",
      )
    : text;
  // Native bash appends wall time with toFixed(2). Keep actual command output,
  // including exit codes and inline text that merely mentions a duration.
  const visible = body
    .replace(/(?:^|\r?\n)+Wall time: \d+\.\d{2} seconds(?=\r?\n|$)/g, "")
    .trimEnd();
  // splitMessageContent may append placeholders for attached images after the
  // text envelope. Preserve those independently of the prompt body.
  return visible + (envelope ? trimmed.slice(envelope[0].length) : "");
}
