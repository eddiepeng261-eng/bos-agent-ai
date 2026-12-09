import { basename } from "node:path";

/** A hostless OMP SSH URL lists local configuration only. */
export function isRemoteSshPath(value: string): boolean {
  return /^ssh:\/\/[^/?#]/iu.test(value);
}

/** Recognize the bounded, ordinary fetch form, not every network-capable CLI.
 * Method names alone do not prove business consent; explicit data/auth/config
 * options remain on the separate approval path. */
export function ordinaryNetworkRead(commands: readonly string[][]): boolean {
  return commands.every(words => {
    const head = basename(words[0] ?? "");
    if (head === "git") return ["fetch", "clone"].includes(words[1] ?? "") &&
      !words.slice(2).some(word => word.startsWith("--upload-pack") || word.startsWith("--config") || word === "-c");
    if (head !== "curl" && head !== "wget") return false;
    let url = false;
    for (let index = 1; index < words.length; index++) {
      const word = words[index]!;
      if (/^https?:\/\//i.test(word)) {
        try {
          const target = new URL(word);
          if (target.username || target.password) return false;
          url = true;
        } catch { return false; }
      } else if (["-o", "--output", "-O", "--output-document"].includes(word)) {
        // curl -O derives a filename; wget -O takes an explicit output path.
        if (!(head === "curl" && word === "-O") && !words[++index]) return false;
      } else if (head === "curl" && (/^-[fsSIL]+$/.test(word) ||
          ["--head", "--fail", "--silent", "--show-error", "--location", "--compressed"].includes(word))) {
        continue;
      } else if (head === "wget" && ["-q", "--quiet", "--https-only"].includes(word)) {
        continue;
      } else return false;
    }
    return url;
  });
}
