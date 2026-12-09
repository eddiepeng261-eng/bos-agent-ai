/** Native sendText may promote Text to Rich after detecting tag-like prose. */
export function isSdkTextMessageType(type: unknown): boolean {
  return type === 0 || type === 8;
}
