import sh from "mvdan-sh";

type Node = sh.SyntaxNode;
const { syntax } = sh;

function literal(node: Node): string | null {
  switch (syntax.NodeType(node)) {
    case "Lit":
      return typeof node.Value === "string"
        ? node.Value.replace(/\\(.)/gsu, "$1")
        : null;
    case "SglQuoted":
      return !node.Dollar && typeof node.Value === "string" ? node.Value : null;
    case "Word":
    case "DblQuoted": {
      const values = (node.Parts ?? []).map(literal);
      return values.some((value) => value === null) ? null : values.join("");
    }
    default:
      return null;
  }
}

/** Parse syntax only. Never expands words, invokes a shell, or evaluates code. */
export function parseBash(command: string): {
  commands: string[][];
  redirects: string[];
  uncertain: boolean;
} | null {
  if (!command.trim() || command.includes("\0") || command.length > 100_000)
    return null;
  try {
    const file = syntax.NewParser().Parse(command, "approval.sh");
    const commands: string[][] = [],
      redirects: string[] = [];
    const source = Buffer.from(command);
    const raw = (node: Node) =>
      source
        .subarray(node.Pos().Offset(), node.End().Offset())
        .toString("utf8");
    let uncertain = false;
    syntax.Walk(file, (node) => {
      if (!node) return true;
      const type = syntax.NodeType(node);
      if (["FuncDecl", "ProcSubst", "CoprocClause"].includes(type))
        uncertain = true;
      if (type === "CallExpr") {
        const args = node.Args ?? [];
        if (args.length && literal(args[0]!) === null) uncertain = true;
        commands.push([
          ...(node.Assigns ?? []).map(
            (assign) =>
              `${assign.Name?.Value ?? ""}=${assign.Value && typeof assign.Value !== "string" ? (literal(assign.Value) ?? raw(assign.Value)) : ""}`,
          ),
          ...args.map((arg) => literal(arg) ?? raw(arg)),
        ]);
      }
      if (type === "Redirect") {
        const text = raw(node).replace(/\s/gu, "");
        if (!/^(?:2>&1|2>\/dev\/null)$/u.test(text)) {
          const target = node.Word && literal(node.Word);
          if (target) redirects.push(target);
          else uncertain = true;
        }
      }
      return true;
    });
    return { commands, redirects, uncertain };
  } catch {
    return null;
  }
}
