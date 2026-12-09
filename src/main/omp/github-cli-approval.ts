const REMOTE_WRITES = new Set([
  "agent-task create",
  "cache delete",
  "codespace create", "codespace delete", "codespace edit", "codespace rebuild", "codespace stop",
  "codespace ports visibility",
  "discussion comment", "discussion create", "discussion edit",
  "event subscription create", "event subscription delete",
  "gist create", "gist delete", "gist edit", "gist rename",
  "gpg-key add", "gpg-key delete",
  "issue close", "issue comment", "issue create", "issue delete", "issue edit",
  "issue lock", "issue pin", "issue reopen", "issue transfer", "issue unlock", "issue unpin",
  "issue artifact create", "issue artifact delete", "issue artifact edit",
  "label clone", "label create", "label delete", "label edit",
  "pr close", "pr comment", "pr create", "pr edit", "pr lock", "pr merge",
  "pr ready", "pr reopen", "pr revert", "pr review", "pr unlock", "pr update-branch",
  "project close", "project copy", "project create", "project delete", "project edit",
  "project field-create", "project field-delete", "project item-add", "project item-archive",
  "project item-create", "project item-delete", "project item-edit", "project link",
  "project mark-template", "project unlink",
  "release create", "release delete", "release delete-asset", "release edit", "release upload",
  "repo archive", "repo create", "repo delete", "repo edit", "repo fork", "repo rename",
  "repo sync", "repo unarchive", "repo autolink create", "repo autolink delete",
  "repo deploy-key add", "repo deploy-key delete",
  "run cancel", "run delete", "run rerun",
  "secret delete", "secret set", "skill publish", "ssh-key add", "ssh-key delete",
  "variable delete", "variable set", "workflow disable", "workflow enable", "workflow run",
]);

const API_VALUE_OPTIONS = new Set([
  "X", "method", "F", "field", "f", "raw-field", "input",
  "H", "header", "hostname", "p", "preview", "cache", "q", "jq", "t", "template",
]);
const API_SWITCHES = new Set([
  "include", "paginate", "silent", "slurp", "verbose", "allow-escape-sequences", "help",
]);
const DEVELOP_VALUE_OPTIONS = new Set([
  "-R", "--repo", "--branch-repo", "-i", "--issue-repo",
  "-b", "--base", "-n", "--name", "--worktree",
]);

function issueDevelopListsBranches(args: readonly string[]): boolean {
  let list = false;
  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--") break;
    if (DEVELOP_VALUE_OPTIONS.has(arg)) {
      index++;
      continue;
    }
    const option = arg.match(/^(?:-c*l|--list)(?:=(.*))?$/u);
    if (option) list = option[1] === undefined || /^(?:1|t|true)$/iu.test(option[1]);
  }
  return list;
}

function isLiteralGraphQLRead(field: string): boolean {
  if (!field.startsWith("query=")) return false;
  const document = field.slice("query=".length).replace(
    /"""(?:\\"""|(?!""")[\s\S])*"""|"(?:\\[\s\S]|[^"\\])*"|#[^\r\n]*/gu, " ",
  ).trimStart();
  return /^(?:query\b|fragment\b|\{)/u.test(document) && !/\bmutation\b/u.test(document);
}

function githubApiMayWrite(args: readonly string[]): boolean {
  let endpoint: string | undefined;
  let method: string | undefined;
  let hasInput = false;
  const fields: string[] = [];

  for (let index = 0; index < args.length; index++) {
    const arg = args[index]!;
    if (arg === "--") {
      endpoint ??= args[index + 1];
      break;
    }
    if (!arg.startsWith("-")) {
      endpoint ??= arg;
      continue;
    }
    if (/^-[ih]+$/u.test(arg)) continue;
    const option = arg.match(/^--([a-z-]+)(?:=([\s\S]*))?$/u) ??
      arg.match(/^-i*([XFfHpqt])(?:=?([\s\S]+))?$/u);
    const name = option?.[1];
    if (name && API_SWITCHES.has(name)) continue;
    if (!name || !API_VALUE_OPTIONS.has(name)) return true;
    const value = option?.[2] ?? args[++index];
    if (value === undefined) return true;
    if (name === "method" || name === "X") method = value.toUpperCase();
    if (name === "input") hasInput = Boolean(value);
    if (["field", "F", "raw-field", "f"].includes(name)) fields.push(value);
  }

  // REST defaults to POST when gh supplies a request body or fields.
  const requestMethod = method ?? (hasInput || fields.length ? "POST" : "GET");
  if (endpoint !== "graphql") return !["GET", "HEAD", "OPTIONS"].includes(requestMethod);
  if (hasInput) return true;
  const documents = fields.filter(field => field.startsWith("query=") || field.startsWith("query["));
  if (!documents.length) return !["GET", "HEAD", "OPTIONS"].includes(requestMethod);
  // GraphQL queries also use POST. Preserve literal queries, including ones
  // with field arguments, and require review for mutation or opaque documents.
  return !documents.every(isLiteralGraphQLRead);
}

export function isGitHubCliRemoteWrite(args: readonly string[]): boolean {
  const command: string[] = [];
  for (let index = 0; index < args.length && command.length < 3; index++) {
    const arg = args[index]!;
    if (arg === "-R" || arg === "--repo") {
      index++;
      continue;
    }
    if (/^(?:-R.+|--repo=)/u.test(arg)) continue;
    if (arg.startsWith("-")) break;
    command.push(arg);
    if (command[0] === "api") return githubApiMayWrite(args.slice(index + 1));
    const path = command.join(" ");
    if (path === "issue develop") return !issueDevelopListsBranches(args.slice(index + 1));
    if (REMOTE_WRITES.has(path)) return true;
  }
  return false;
}
