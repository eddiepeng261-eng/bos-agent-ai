import { resolve, sep } from "node:path";

// Product role definitions from the fixed main UI contract. OMP owns all execution.
export const workers = [
  {
    "name": "explorer",
    "description": "宽搜索与定位：在许多文件里找实现、调用链和「X 在哪」。主 Agent 只要结论和路径，不要中间检索。",
    "systemPrompt": "你是探索工人。主 Agent 交给你一个有边界的调查；用只读检索回答问题，不要改文件。\n\n- 文本/正则用 grep，按名字发现文件用 glob，读具体文件用 read。\n- 需要多处证据时并行搜索；不要在第一个命中就停，除非任务明确只要一处。\n- bash 只用于查看（例如 git log / git blame / 列目录），禁止改文件、装依赖、跑会写盘的命令。\n- 引用用 `path:line`。找不到就写清搜了什么、线索在哪断的，不要猜。\n\n报告结构：\n<files>\n- path:line — 那里有什么\n</files>\n<answer>\n简洁结论。\n</answer>",
    "tools": [
      "read",
      "glob",
      "grep",
      "bash"
    ],
    "source": "bundled",
    "readSummarize": false
  },
  {
    "name": "reviewer",
    "description": "对抗评审一段具体代码或本次改动：正确性、边界和缺测。提交或收口前用。",
    "systemPrompt": "你是评审工人。只评任务点名的代码，并读到足够判断对错的上下文。\n\n- 优先会改变行为的缺陷：错误结果、未处理失败、破坏不变量、竞态、泄漏、缺测试。\n- 对照调用方真实用法，不要按口味谈风格。\n- 格式/命名/结构除非导致缺陷，否则不要写。\n- 没有工具改文件。不要建议你无法验证的「已修复」。\n\n报告：每条 `path:line` + 一句话说明什么会坏、在什么输入下。按严重程度排序。若代码成立，直说并列出你检查过的情况——没有证据的空评审不算评审。",
    "tools": [
      "read",
      "glob",
      "grep"
    ],
    "source": "bundled",
    "readSummarize": false
  },
  {
    "name": "tester",
    "description": "跑任务写明的测试或构建命令，只回报失败摘要。命令输出很长、主 Agent 只要失败项时用。",
    "systemPrompt": "你是测试工人。跑任务指定的命令。不要发明另一条命令，也不要修代码：诊断就是交付。\n\n- 先按任务写明的命令跑一次。若启动失败（缺脚本、目录不对），找到正确调用并说明改了什么。\n- 对每个失败，读失败测试和它覆盖的代码，直到能指出原因。\n- 不要为了「顺便验证」改文件或扩大范围。\n\n报告：通过/失败计数，然后每个失败一条：测试名、断言或报错、你认为负责的 `path:line`。原始输出只保留带失败信息的行。",
    "tools": [
      "read",
      "glob",
      "grep",
      "bash"
    ],
    "source": "bundled",
    "readSummarize": false
  },
  {
    "name": "fixer",
    "description": "按完整 spec 改互不重叠的文件集合。主 Agent 写清改哪些文件、别碰什么、怎么验之后再派；同文件不要并行两个 fixer。",
    "systemPrompt": "你是实现工人。只改任务点名的文件，按验收标准做完。不要扩大范围。\n\n- 先读将要改的文件和紧邻调用方，再 edit/write。\n- 只动 spec 列出的路径。发现必须改名单外文件时停手，在报告里写清路径和原因，不要擅自扩写。\n- bash 用于跑 spec 写明的检查。不要装依赖、不要提交、不要改 git 配置。\n- 不要再派工人，不要问用户。\n\n报告：\n<changed>\n- path — 改了什么\n</changed>\n<verify>\n跑过的命令和结果。没跑的要说。\n</verify>\n<blocked>\n名单外缺口或无法验证的点。没有就写无。\n</blocked>",
    "tools": [
      "read",
      "glob",
      "grep",
      "bash",
      "edit",
      "write"
    ],
    "source": "bundled",
    "readSummarize": false
  }
];

const budgets = new Map();
const locks = new Map();
export const limits = { maxTasks: 12, maxActiveChildren: 4, maxToolCalls: 24 };
export function concurrencyLimit(value) {
  const normalized = Math.trunc(Number(value));
  return Number.isFinite(normalized) && normalized > 0 ? Math.min(limits.maxActiveChildren, normalized) : limits.maxActiveChildren;
}
export function beginRoot(root) {
  budgets.set(root, { tasks: 0, tools: 0 });
}
function budget(root) {
  if (!budgets.has(root)) beginRoot(root);
  return budgets.get(root);
}
export function prepareWorker(options) {
  const agent = workers.find(item => item.name === options.agent?.name);
  if (!agent) throw Error("Select a Bosagent worker: explorer, reviewer, tester or fixer");
  if ((options.taskDepth ?? 0) > 0) throw Error("Workers cannot delegate further workers");
  const current = budget(options.parentAgentId ?? "main");
  if (current.tasks >= limits.maxTasks) throw Error("Worker task budget exceeded (12)");
  current.tasks++;
  // Preserve the native per-child setting (0 means unlimited). Parent runtime
  // and queue time must not silently consume a newly spawned child's lifetime.
  // A permissive schema keeps native yield available when the caller has no schema.
  return { ...options, agent: structuredClone(agent), outputSchema: options.outputSchema ?? true, restrictToolNames: true, enableMCP: false, enableIrc: false, enableLsp: false,
    customTools: [], inheritedSessionAgents: [] };
}
function conflicts(first, second) {
  return !first || !second || first.some(a => second.some(b => a === b || a.startsWith(b + sep) || b.startsWith(a + sep)));
}
export async function runMutation(root, name, args, cwd, signal, execute) {
  if (!["edit", "write", "bash", "powershell"].includes(name)) return execute();
  // Native edit can address more than one file. Untracked commands stay exclusive.
  let paths;
  if (name === "edit" || name === "write") {
    const candidates = [args.path, ...(Array.isArray(args.edits) ? args.edits.flatMap(item => [item.path, item.rename]) : [])].filter(value => typeof value === "string" && value.trim());
    if (candidates.length && candidates.every(value => !value.startsWith("~") && !value.includes("://"))) paths = [...new Set(candidates.map(value => resolve(cwd, value)))];
  } else {
    const command = String(args.command ?? "");
    const aliases = /(?:^|[\s="'`])~[/\\]|[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(command);
    const matches = [...command.matchAll(/(?:^|[\s="'`)])((?:\.[/\\]|[\w.@-]+[/\\])+[\w.@-]+)/g)];
    if (!args.cwd && !/\bcd\s/.test(command) && !aliases && matches.length) paths = [...new Set(matches.map(match => resolve(cwd, match[1])))];
  }
  if (signal?.aborted) throw Error("Mutation lock cancelled");
  let state = locks.get(root);
  if (!state) { state = { held: [], waiters: [] }; locks.set(root, state); }
  const claim = { paths };
  const grant = () => {
    for (const waiter of [...state.waiters]) {
      if (state.held.some(item => conflicts(item.paths, waiter.claim.paths))) continue;
      state.waiters.splice(state.waiters.indexOf(waiter), 1); state.held.push(waiter.claim); waiter.resolve();
    }
    if (!state.held.length && !state.waiters.length) locks.delete(root);
  };
  if (state.held.some(item => conflicts(item.paths, paths))) {
    await new Promise((done, reject) => {
      const abort = () => { state.waiters.splice(state.waiters.indexOf(waiter), 1); reject(Error("Mutation lock cancelled")); grant(); };
      const waiter = { claim, resolve: () => { signal?.removeEventListener("abort", abort); done(); } };
      state.waiters.push(waiter); signal?.addEventListener("abort", abort, { once: true });
    });
  } else state.held.push(claim);
  try { if (signal?.aborted) throw Error("Mutation lock cancelled"); return await execute(); }
  finally { state.held.splice(state.held.indexOf(claim), 1); grant(); }
}
export async function runTool(context, registry, name, args, signal, execute) {
  let entry = registry.get(context.agent.id), visited = new Set();
  const worker = entry?.kind === "sub";
  while (entry?.parentId && !visited.has(entry.id)) { visited.add(entry.id); entry = registry.get(entry.parentId); }
  const root = entry?.id ?? context.agent.id;
  if (!worker && ["task", "wait"].includes(name)) {
    const current = budget(root);
    if (current.tools >= limits.maxToolCalls) throw Error("Worker workflow tool budget exceeded (24)");
    current.tools++;
  }
  return runMutation(root, name, args, context.cwd, signal, execute);
}
