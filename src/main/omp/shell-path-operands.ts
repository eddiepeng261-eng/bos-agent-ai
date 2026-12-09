import { basename } from "node:path";

/** Known input operands are ordinary reads. Unknown forms retain the original
 * conservative target check; a parser never grants outside writes. */
export function shellPathOperands(words: string[]): string[] {
  const head = basename(words[0] ?? "");
  const args = words.slice(1);
  if (head === "cp" && args.length >= 2 &&
      args.filter(word => word.startsWith("-") && word !== "--").every(word => /^-[aafinprRvHL]+$/.test(word)))
    return args.slice(-1);
  if (head === "sed" && args[0] === "-n" && args.length === 3 &&
      /^(?:\d+(?:,\d+)?|\$)p$/.test(args[1]!)) return [];
  return args;
}
