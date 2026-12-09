import { hasReadOnlyGitOptions } from "./git-readonly.js";
import { isGitHubCliRemoteWrite } from "./github-cli-approval.js";
import { parseBash } from "./bash-syntax.js";
import { isRemoteSshPath, ordinaryNetworkRead } from "./public-network-command";
import type { LocalToolRiskResult } from "../../shared/permissions.js";

/**
 * These are only read-only optimizations. Bash does not need to be added here
 * for Full access: commands which are not proven read-only fall through to
 * ordinary-mutation and are handled by the same approval/grant path.
 */
const READ_ONLY_BASH_COMMANDS = new Set([
  "cat",
  "cd",
  "cut",
  "echo",
  "find",
  "grep",
  "head",
  "ls",
  "mdfind",
  "pwd",
  "rg",
  "sed",
  "sort",
  "tail",
  "uniq",
  "which",
  "wc",
]);
const FIND_SIDE_EFFECT_OPTIONS = new Set([
  "-delete",
  "-exec",
  "-execdir",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-fls",
  "-ok",
  "-okdir",
]);

// This is deliberately a danger recognizer, not an allowlist of commands.
// Unknown executables and new package-manager/build-tool commands remain
// ordinary commands unless their structure matches one of these high-impact
// operations.
const DANGEROUS_COMMAND = /^(?:chmod|chown|chgrp|dd|diskutil|eval|exec|fdisk|halt|kill|killall|mkfs(?:\..*)?|mount|pkexec|pkill|poweroff|reboot|rm|rmdir|shred|shutdown|sudo|umount|unlink)$/u;
const NETWORK_COMMAND = /^(?:curl|fetch|ftp|nc|ncat|scp|sftp|ssh|telnet|wget)$/u;
const SHELL_INTERPRETER = /^(?:ash|bash|busybox|csh|dash|fish|ksh|sh|tcsh|zsh)$/u;
const SHELL_REINTERPRET_OPTION = /^(?:-[^-]*[ce]|--(?:command|eval)(?:=.*)?)$/u;
const SHELL_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/u;

type ParsedCommand = string[];

function hasRemoteSshOperand(words: ParsedCommand, start: { index: number; head: string }): boolean {
  // These commands print their operands without opening them as paths.
  return start.head !== "echo" && start.head !== "printf" &&
    words.slice(start.index + 1).some(isRemoteSshPath);
}

function commandName(value: string): string {
  return value.replace(/^.*[\\/]/u, "");
}

function commandStart(
  words: ParsedCommand,
): { index: number; head: string; uncertain?: boolean } | null {
  let index = 0;
  while (index < words.length && SHELL_ASSIGNMENT.test(words[index]!)) index++;
  if (index >= words.length) return null;

  while (
    index < words.length &&
    (words[index] === "command" || words[index] === "builtin")
  ) {
    const wrapper = words[index++];
    if (wrapper === "command") {
      while (words[index] === "-p" || words[index] === "--") index++;
      if (words[index]?.startsWith("-"))
        return { index, head: "", uncertain: true };
    }
  }
  if (index >= words.length) return null;

  if (words[index] === "env") {
    index++;
    while (index < words.length) {
      const word = words[index]!;
      if (SHELL_ASSIGNMENT.test(word)) {
        index++;
        continue;
      }
      if (word === "--") {
        index++;
        break;
      }
      if (["-u", "--unset", "-C", "--chdir"].includes(word)) {
        if (index + 1 >= words.length)
          return { index, head: "", uncertain: true };
        index += 2;
        continue;
      }
      if (
        /^(?:-u.+|-C.+|--unset=.+|--chdir=.+)$/u.test(word) ||
        ["-i", "-0", "-", "--ignore-environment", "--null"].includes(word)
      ) {
        index++;
        continue;
      }
      if (word.startsWith("-")) {
        return { index, head: "", uncertain: true };
      }
      break;
    }
  }
  if (index >= words.length) return null;
  return { index, head: commandName(words[index]!) };
}

function gitSubcommand(words: ParsedCommand, start: number): string | null {
  for (let index = start + 1; index < words.length; index++) {
    const word = words[index]!;
    if (word === "-C" || word === "--git-dir" || word === "--work-tree") {
      index++;
      continue;
    }
    if (word.startsWith("-") || word === "--") continue;
    return word;
  }
  return null;
}

function interpreterPayload(words: ParsedCommand, start: number): string | null {
  for (let index = start + 1; index < words.length; index++) {
    const word = words[index]!;
    if (!SHELL_REINTERPRET_OPTION.test(word)) continue;
    const payload = words.slice(index + 1).join(" ").trim();
    return payload || null;
  }
  return null;
}

/** Extract xargs' utility argv, without interpreting its options as a shell command. */
function xargsCommand(words: ParsedCommand, start: number): ParsedCommand | null {
  const requiredLong = new Set(["arg-file", "delimiter", "max-args", "max-procs", "max-chars", "process-slot-var"]);
  const optionalLong = new Set(["eof", "replace", "max-lines"]);
  const flagsLong = new Set(["null", "no-run-if-empty", "verbose", "interactive", "exit", "open-tty", "help", "version"]);
  let replacement: string | undefined;
  let index = start + 1;
  for (; index < words.length; index++) {
    const word = words[index]!;
    if (/[$`]/u.test(word)) return null;
    if (word === "--") { index++; break; }
    if (word === "-" || !word.startsWith("-")) break;
    if (word.startsWith("--")) {
      const [name, ...values] = word.slice(2).split("=");
      if (name === "replace") replacement = values.length ? values.join("=") : "{}";
      if (requiredLong.has(name!)) {
        const value = values.length ? values.join("=") : words[++index];
        if (!value || /[$`]/u.test(value)) return null;
      } else if (!optionalLong.has(name!) && !(flagsLong.has(name!) && values.length === 0)) return null;
      continue;
    }
    for (let offset = 1; offset < word.length; offset++) {
      const option = word[offset]!;
      if ("0rptxo".includes(option)) continue;
      // GNU -e/-i/-l take an optional attached value. BSD/POSIX -E/-I/-L
      // and the other value options accept attached or separate arguments.
      if ("eil".includes(option)) {
        if (option === "i") replacement = word.slice(offset + 1) || "{}";
        break;
      }
      if (!"adEIJLnPRSs".includes(option)) return null;
      const value = word.slice(offset + 1) || words[++index];
      if (!value || /[$`]/u.test(value)) return null;
      if (option === "I" || option === "J") replacement = value;
      break;
    }
  }
  const command = words.slice(index);
  const utility = commandStart(command);
  if (/[$`]/u.test(utility?.head ?? "")) return null;
  if (replacement && utility &&
      (command[utility.index]!.includes(replacement) ||
       (SHELL_INTERPRETER.test(utility.head) && interpreterPayload(command, utility.index)?.includes(replacement)))) return null;
  return command.length ? command : ["echo"];
}

function dangerousTextPattern(command: string): LocalToolRiskResult | null {
  if (/:(?:\(\))\s*\{\s*:\s*\|\s*:/iu.test(command))
    return { risk: "critical", rememberable: false, reason: "fork bomb" };
  if (
    /(?:^|[\s;|&])(?:>|>>)[\s]*(?:\/dev\/(?:sd[a-z]|nvme\d+n\d+)|\/etc\/(?:passwd|shadow|sudoers))\b/iu.test(
      command,
    )
  )
    return {
      risk: "critical",
      rememberable: false,
      reason: "destructive system redirection",
    };
  return null;
}

function classifyParsedBashCommands(
  command: string,
  parsed: ParsedCommand[],
  redirects: string[],
): LocalToolRiskResult {
  const textRisk = dangerousTextPattern(command);
  if (textRisk) return textRisk;

  let network = false;
  let remoteSsh = redirects.some(isRemoteSshPath);
  const heads: string[] = [];
  for (const words of parsed) {
    const start = commandStart(words);
    if (!start) continue;
    if (start.uncertain)
      return {
        risk: "critical",
        rememberable: false,
        reason: "unclassified command wrapper",
      };
    heads.push(start.head);

    if (DANGEROUS_COMMAND.test(start.head))
      return {
        risk: "critical",
        rememberable: false,
        reason: "critical shell command",
      };

    if (NETWORK_COMMAND.test(start.head) ||
        (/^gh(?:\.exe)?$/iu.test(start.head) && isGitHubCliRemoteWrite(words.slice(start.index + 1))))
      network = true;
    if (hasRemoteSshOperand(words, start)) remoteSsh = true;

    if (start.head === "git") {
      const subcommand = gitSubcommand(words, start.index);
      if (subcommand === "clean" || (subcommand === "reset" && words.includes("--hard")))
        return { risk: "critical", rememberable: false, reasonCode: "critical", reason: "discarding project contents" };
      if (/^(?:clone|fetch|pull|push)$/u.test(subcommand ?? ""))
        network = true;
    }

    if (SHELL_INTERPRETER.test(start.head)) {
      const payload = interpreterPayload(words, start.index);
      if (payload) {
        const payloadRisk = bashRisk(payload);
        if (payloadRisk.risk === "critical" || payloadRisk.risk === "sensitive" || payloadRisk.risk === "unclassified")
          return payloadRisk;
      }
    }

    if (start.head === "find") {
      for (const option of FIND_SIDE_EFFECT_OPTIONS) {
        const optionIndex = words.indexOf(option);
        if (optionIndex === -1) continue;
        const payload = words.slice(optionIndex + 1).join(" ");
        if (option.startsWith("-exec") || option.startsWith("-ok")) {
          const payloadRisk = bashRisk(payload.replace(/\\;$/u, "").trim());
          if (payloadRisk.risk === "critical" || payloadRisk.risk === "sensitive" || payloadRisk.risk === "unclassified")
            return payloadRisk;
        } else {
          return {
            risk: "critical",
            rememberable: false,
            reason: "filesystem mutation through find",
          };
        }
      }
    }

    if (start.head === "xargs") {
      const payload = xargsCommand(words, start.index);
      if (!payload) return { risk: "unclassified", rememberable: false, reasonCode: "analysis-unavailable", reason: "xargs execution target could not be analysed" };
      // Preserve argv boundaries; a quoted semicolon in an argument is data.
      const payloadRisk = bashRisk(payload.map(word => `'${word.replace(/'/gu, "'\\''")}'`).join(" "));
      if (payloadRisk.risk === "critical" || payloadRisk.risk === "sensitive" || payloadRisk.risk === "unclassified")
        return payloadRisk;
    }
  }

  // A remote fetch piped directly into an interpreter is qualitatively
  // different from an ordinary download and stays behind a one-time prompt.
  for (let index = 0; index + 1 < heads.length; index++) {
    if (
      NETWORK_COMMAND.test(heads[index]!) &&
      SHELL_INTERPRETER.test(heads[index + 1]!)
    )
      return {
        risk: "critical",
        rememberable: false,
        reason: "remote script execution",
      };
  }

  if (remoteSsh || (network && !ordinaryNetworkRead(parsed)))
    return {
      risk: "sensitive",
      rememberable: false,
      reason: "network-capable shell command",
      reasonCode: "network",
    };
  return {
    risk: "ordinary-mutation",
    rememberable: true,
    reason: "ordinary shell command",
    ...(network ? { reasonCode: "network" as const } : {}),
  };
}

function harmlessRedirect(word: string): boolean {
  return /^(?:2>&1|2>\/dev\/null)$/u.test(word);
}

function hasReadOnlyEvaluation(command: string): boolean {
  let quote: "'" | '"' | null = null;
  for (let index = 0; index < command.length; index++) {
    const character = command[index]!;
    if (quote === "'") {
      if (character === "'") quote = null;
      continue;
    }
    if (quote === '"') {
      if (character === '"') quote = null;
      else if (character === "$" || character === "`") return true;
      else if (character === "\\") index++;
      continue;
    }
    if (character === "'") {
      quote = character;
      continue;
    }
    if (character === '"') {
      quote = character;
      continue;
    }
    if (character === "\\") {
      index++;
      continue;
    }
    if (character === "$" || character === "`") return true;
    if (character === ">" || character === "<") {
      // Discarding output and duplicating stderr do not write user files.
      // The parsed targets below independently reject every other redirect.
      const redirect = command.slice(index).match(/^>(?:\s*\/dev\/null|&1)(?=$|[\s;|&])/u);
      if (!redirect) return true;
      index += redirect[0].length - 1;
    }
  }
  return quote !== null;
}


function hasReadOnlyUniqOptions(words: ParsedCommand): boolean {
  let index = 1;
  for (; index < words.length; index++) {
    const word = words[index]!;
    if (word === "--") { index++; break; }
    if (word === "-" || !word.startsWith("-")) break;
    if (/^--(?:count|repeated|ignore-case|unique|zero-terminated|help|version)$/u.test(word) ||
        /^--(?:all-repeated|group)(?:=.*)?$/u.test(word) || /^-\d+$/u.test(word)) continue;
    if (word.startsWith("--")) {
      const valueOption = word.match(/^--(?:skip-fields|skip-chars|check-chars)(?:=(.*))?$/u);
      if (!valueOption || !/^\d+$/u.test(valueOption[1] ?? words[++index] ?? "")) return false;
      continue;
    }
    for (let offset = 1; offset < word.length; offset++) {
      const option = word[offset]!;
      if ("cdiuDz".includes(option)) continue;
      if (!"fsw".includes(option)) return false;
      const value = word.slice(offset + 1) || words[++index] || "";
      if (!/^\d+$/u.test(value)) return false;
      break;
    }
  }
  // Stop at the first operand conservatively across BSD/GNU. A second
  // operand writes a file; macOS even treats output '-' as a literal filename.
  const operands = words.slice(index);
  return operands.length <= 1;
}

/** Only sed's explicit numeric print form is proven read-only. Scripts can
 * otherwise execute commands, read extra files or write even without -i. */
function hasReadOnlySedOptions(words: ParsedCommand): boolean {
  let index = 1;
  if (words[index++] !== "-n") return false;
  if (words[index] === "-e") index++;
  if (!/^[1-9]\d*(?:,[1-9]\d*)?p$/u.test(words[index++] ?? "")) return false;
  if (words[index] === "--") return true;
  // GNU sed still parses options after file operands; never allow another
  // script, script file or in-place flag to hide behind a valid print script.
  return words.slice(index).every(word => word === "-" || !word.startsWith("-"));
}

function isSafeReadOnlyWords(words: ParsedCommand): boolean {
  const start = commandStart(words);
  if (!start) return false;
  if (start.index !== 0 || !/^(?:(?:\/usr)?\/bin\/)?[^/]+$/u.test(words[start.index]!)) return false;
  if (hasRemoteSshOperand(words, start)) return false;
  if (start.head === "git") return hasReadOnlyGitOptions(words, start.index);
  if (!READ_ONLY_BASH_COMMANDS.has(start.head)) return false;
  if (start.head === "sed" && !hasReadOnlySedOptions(words)) return false;
  // ripgrep can launch preprocessors and hostname helpers. Reject executable
  // options (including long-option abbreviations) on the read-only fast path.
  if (start.head === "rg") {
    for (const word of words.slice(1)) {
      if (word === "--") break;
      const option = word.split("=", 1)[0]!;
      if (option.startsWith("--") && option.length > 2 &&
          ["--pre", "--hostname-bin"].some(name => name.startsWith(option) || option === name)) return false;
    }
  }
  if (start.head === "sort") {
    for (const word of words.slice(1)) {
      if (word === "--") break;
      const option = word.split("=", 1)[0]!;
      if (word.startsWith("--output") || (option.startsWith("--") && "--output".startsWith(option)) || /^-[^-]*o/u.test(word)) return false;
    }
  }
  if (start.head === "uniq" && !hasReadOnlyUniqOptions(words)) return false;
  if (
    start.head === "find" &&
    words.some((word) => FIND_SIDE_EFFECT_OPTIONS.has(word))
  )
    return false;
  return words.slice(start.index + 1).every(
    (word) => harmlessRedirect(word) || !/[\0\r\n]/u.test(word),
  );
}

export function isSafeReadOnlyBashCommand(command: string): boolean {
  const structure = parseBash(command);
  return (
    structure !== null && !structure.uncertain &&
    structure.redirects.every(target => target === "/dev/null") &&
    !hasReadOnlyEvaluation(command) &&
    structure.commands.every(isSafeReadOnlyWords)
  );
}

export function bashRisk(command: string): LocalToolRiskResult {
  const structure = parseBash(command);
  if (!structure)
    return { risk: "unclassified", rememberable: false, reasonCode: "analysis-unavailable", reason: "Shell syntax could not be analysed" };
  const parsed = structure.commands;
  const classified = classifyParsedBashCommands(command, parsed, structure.redirects);
  if (classified.risk !== "ordinary-mutation") return classified;
  if (structure.uncertain)
    return { risk: "unclassified", rememberable: false, reasonCode: "analysis-unavailable", reason: "Shell target could not be analysed" };
  if (parsed.some(words => {
    const start = commandStart(words);
    return start && /^(?:node|bun|python[0-9.]*|ruby|perl)$/u.test(start.head) && words.slice(start.index + 1).some(word => /^(?:-e|-c|--eval)(?:=|$)/u.test(word));
  })) return { risk: "unclassified", rememberable: false, reasonCode: "inline-code", reason: "Inline code requires a bounded execution policy" };
  if (!hasReadOnlyEvaluation(command) && structure.redirects.every(target => target === "/dev/null") && parsed.every(isSafeReadOnlyWords))
    return { risk: "read-only", rememberable: false };
  return classified;
}
