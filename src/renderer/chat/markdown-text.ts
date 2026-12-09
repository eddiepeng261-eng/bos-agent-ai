export function normalizeWrappedUrls(text: string): string {
  return text.replace(
    /\[(https?:\/\/[^\s\]]+)\](?!\s*\()/g,
    (_match, url: string) => `[${url}](${url})`,
  );
}

/** 只有绝对 http(s) 链接才允许交给系统打开；其余（相对路径、@提及等）忽略点击。 */
export function isHttpUrl(href: string): boolean {
  return /^https?:\/\//iu.test(href);
}
