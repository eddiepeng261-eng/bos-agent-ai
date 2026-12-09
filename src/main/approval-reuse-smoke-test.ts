import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { app, type BrowserWindow } from "electron";
import { resolveOmpDataPaths } from "./omp/data-paths";
import { OmpDesktopProjection } from "./omp/desktop-projection";

type Step = { name: string; args: Record<string, unknown> };

/** Local provider fixture; production Renderer/preload/Main/OMP and Seatbelt. */
export async function runApprovalReuseSmoke(window: BrowserWindow): Promise<void> {
  const root = await realpath(await mkdtemp(join(tmpdir(), "bosagent-approval-desktop-")));
  const cwd = join(root, "project");
  await mkdir(cwd);
  let steps: Step[] = [], next = 0, round = "", requests = 0, reviews = 0;
  const server = createServer(async (request, response) => {
    if (request.method === "GET" && /^\/public\/[a-z]+$/.test(request.url ?? "")) {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end(request.url!.split("/").pop()!.toUpperCase()); return;
    }
    if (request.method !== "POST" || !request.url?.endsWith("/chat/completions")) {
      response.writeHead(404); response.end(); return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const review = body.messages?.some((item: { role: string; content: unknown }) => item.role === "system" &&
      JSON.stringify(item.content).includes("independent approval reviewer"));
    requests++;
    if (review) reviews++;
    const step = review ? undefined : steps[next++];
    const action = review ? JSON.stringify(body.messages) : "";
    const decision = action.includes("review-uncertain.txt") ? "ask" : action.includes("review-denied.txt") ? "deny" : "allow";
    const delta = review ? { role: "assistant", content: JSON.stringify({ decision, reason: decision === "ask" ? "需要确认删除目标" : decision === "deny" ? "未授权的删除操作" : "已授权的项目清理" }) } : step ? { role: "assistant", tool_calls: [{ index: 0,
      id: `reuse-${round}-${next}`, type: "function",
      function: { name: step.name, arguments: JSON.stringify(step.args) },
    }] } : { role: "assistant", content: `${round}_COMPLETE` };
    const chunk = (value: object, finish: string | null) => `data: ${JSON.stringify({
      id: "reuse-fixture", object: "chat.completion.chunk", created: 1, model: "reuse-fixture",
      choices: [{ index: 0, delta: value, finish_reason: finish }],
    })}`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.end([chunk(delta, null), chunk({}, step ? "tool_calls" : "stop"), "data: [DONE]", ""].join("\n\n"));
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("Approval fixture address missing");
  const download = (name: string, path: string) => ({ name: "bash", args: { command: `curl -fsS http://127.0.0.1:${address.port}/public/${name} > ./${path}` } });
  const evaluate = (code: string) => window.webContents.executeJavaScript(code, true);
  const wait = async (expression: string) => {
    const passed = await evaluate(`new Promise(resolve=>{const until=Date.now()+20000;const poll=async()=>{try{if(await (${expression}))return resolve(true)}catch{}if(Date.now()>until)return resolve(false);setTimeout(poll,30)};poll()})`);
    if (!passed) throw new Error(`Approval desktop condition failed: ${expression}`);
  };
  const buttonReady = (selector: string) => `(()=>{const button=document.querySelector(${JSON.stringify(selector)});if(!button||button.disabled)return false;const r=button.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.bottom<=innerHeight&&button.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2))})()`;
  const click = async (selector: string) => {
    await wait(buttonReady(selector));
    await evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
  };
  const editor = "document.querySelector('[data-testid=composer-markdown-editor]')";
  let id = "", stage = "setup";
  const state = () => `window.bosagent.agent({action:'state'}).then(r=>r.states[${JSON.stringify(id)}])`;
  const start = async (name: string, plan: Step[]) => {
    round = name; steps = plan; next = 0;
    await evaluate(`(()=>{const el=${editor};el.focus();el.textContent=${JSON.stringify(name)};el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))})()`);
    await click(".workspace-send");
  };
  const finish = async () => {
    await wait(`${state()}.then(s=>!s.busy&&s.finalReplyReceived)`);
    await wait(`document.body.innerText.includes(${JSON.stringify(round + "_COMPLETE")})`);
    assert.equal(next, steps.length + 1, "Each step and final reply must be delivered once");
  };
  const onceOnly = async () => {
    await click("[data-testid=approval-scope-trigger]");
    await click("[data-testid=approval-scope-option-allow-once]");
  };
  try {
    window.setContentSize(1440, 920);
    await wait("window.bosagent&&document.body");
    await evaluate("window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}})");
    await evaluate("window.bosagent.workspace({action:'setLocale',locale:'zh-CN'})");
    await evaluate("window.bosagent.workspace({action:'setTheme',theme:'light'})");
    const paths = resolveOmpDataPaths(app.getPath("userData"));
    await mkdir(paths.ompConfigDirectory, { recursive: true });
    await writeFile(join(paths.ompConfigDirectory, "config.yml"), "edit:\n  mode: replace\n");
    const created = await evaluate(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(cwd)}})`);
    id = created.current.summary.id;
    await evaluate(`window.bosagent.auth({action:'saveCustomProvider',input:{baseUrl:'http://127.0.0.1:${address.port}/v1',api:'openai-completions',apiKey:'local-fixture-only',model:'reuse-fixture',models:[{id:'reuse-fixture',name:'Reuse fixture'},{id:'reuse-fixture-2',name:'Second fixture'}]}})`);
    await evaluate(`(async()=>{const {config}=await window.bosagent.agent({action:'config'});await window.bosagent.agent({action:'saveConfig',config:{provider:config.provider,model:config.model,thinking:'off',tools:['read','ls','find','grep'],compaction:false,retry:false,revision:config.revision}})})()`);
    const loaded = once(window.webContents, "did-finish-load"); window.webContents.reload(); await loaded;
    await wait(editor);
    stage = "file-group";
    await start("FILES", [
      { name: "write", args: { path: "a.txt", content: "one\n" } },
      { name: "edit", args: { path: "a.txt", old_string: "one", new_string: "two" } },
    ]);
    await finish();
    assert.equal(await readFile(join(cwd, "a.txt"), "utf8"), "two\n");
    const summary = await evaluate("window.bosagent.workspace({action:'list'}).then(r=>r.current.summary.rememberedApprovals)");
    assert.deepEqual(summary.session, [], "Routine workspace work needs no grant");
    stage = "command-group";
    await start("COMMANDS", [
      download("one", "first.txt"),
      { name: "bash", args: { command: "printf TWO > ./second.txt" } },
    ]);
    await wait("document.querySelector('[data-testid=approval-allow-once]')?.textContent.includes('本会话允许代码执行与文件修改')");
    const screenshots = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
    if (screenshots) {
      await wait(buttonReady("[data-testid=approval-allow-once]"));
      await mkdir(screenshots, { recursive: true });
      await writeFile(join(screenshots, "shared-execution-scope.png"), (await window.webContents.capturePage()).toPNG());
    }
    await click("[data-testid=approval-allow-once]");
    await finish();
    assert.equal(await readFile(join(cwd, "second.txt"), "utf8"), "TWO");
    stage = "maintenance-restart";
    await evaluate(`(async()=>{const {config}=await window.bosagent.agent({action:'config'});await window.bosagent.agent({action:'selectModel',sessionId:${JSON.stringify(id)},provider:config.provider,model:'reuse-fixture-2',revision:config.revision})})()`);
    await start("MAINTENANCE", [
      { name: "write", args: { path: "after-restart.txt", content: "RETAINED" } },
      { name: "bash", args: { command: "printf RETAINED > ./after-restart-shell.txt" } },
    ]);
    await finish();
    assert.equal(await readFile(join(cwd, "after-restart.txt"), "utf8"), "RETAINED");
    assert.equal(await readFile(join(cwd, "after-restart-shell.txt"), "utf8"), "RETAINED");
    stage = "code-group";
    await start("CODE", [
      { name: "eval", args: { language: "js", code: "console.log('CELL_ONE')" } },
      { name: "eval", args: { language: "js", code: "console.log('CELL_TWO')" } },
    ]);
    await finish();
    await wait(`${state()}.then(s=>s.tools.filter(t=>t.name==='eval').every(t=>t.status==='done'))`);
    stage = "stop-retains-consent";
    await start("STOP_WORK", [{ name: "bash", args: { command: "sleep 20" } }]);
    await wait(`${state()}.then(s=>s.busy&&s.tools.some(t=>t.name==='bash'&&t.status==='running'))`);
    await evaluate(`(async()=>{const s=await ${state()};await window.bosagent.agent({action:'stop',sessionId:${JSON.stringify(id)},runId:s.runId})})()`);
    const retained = await evaluate("window.bosagent.workspace({action:'list'}).then(r=>r.current.summary.rememberedApprovals)");
    assert.ok(!retained.session.includes("eval"), "Inactive execution grants wait for a verified fresh process");
    // Inactive eval is hidden until the fresh process verifies its boundary.
    await start("AFTER_STOP", [{ name: "eval", args: { language: "js", code: "console.log('AFTER_STOP')" } }]);
    await finish();
    stage = "critical";
    await start("CRITICAL", [{ name: "bash", args: { command: "rm -f ./first.txt" } }]);
    await wait(`${state()}.then(s=>s.ui.some(r=>r.approvalPolicy?.reasonCode==='critical'))`);
    assert.equal(await evaluate("!!document.querySelector('[data-testid=approval-scope-trigger]')"), false);
    await click(".approval-bar-deny");
    await finish();
    assert.equal(await readFile(join(cwd, "first.txt"), "utf8"), "ONE");
    stage = "one-shot";
    await evaluate(`window.bosagent.workspace({action:'revokeToolApprovals',sessionId:${JSON.stringify(id)},scope:'session'})`);
    await start("ONCE", [
      download("three", "third.txt"),
      download("four", "fourth.txt"),
    ]);
    await onceOnly();
    await wait(`${state()}.then(s=>s.ui.some(r=>r.toolArgs?.includes('fourth.txt')))`);
    await onceOnly();
    await finish();
    stage = "eval-to-shell-and-file";
    await start("EXECUTION_SCOPE", [
      { name: "eval", args: { language: "js", code: "console.log('EXECUTION_SCOPE')" } },
      { name: "bash", args: { command: "printf SHARED > ./shared-shell.txt" } },
      { name: "write", args: { path: "shared-write.txt", content: "SHARED" } },
    ]);
    await finish();
    assert.equal(await readFile(join(cwd, "shared-shell.txt"), "utf8"), "SHARED");
    assert.equal(await readFile(join(cwd, "shared-write.txt"), "utf8"), "SHARED");
    await evaluate(`window.bosagent.workspace({action:'revokeToolApprovals',sessionId:${JSON.stringify(id)},scope:'session'})`);
    stage = "trusted-code";
    const trust = new OmpDesktopProjection(paths).folderTrust;
    const selected = await trust.prepare(cwd);
    if (selected.status !== "confirmation-required") throw new Error("Trust confirmation missing");
    await trust.respond(selected.id, true);
    await start("TRUSTED_CODE", [
      { name: "eval", args: { language: "js", code: "console.log('TRUSTED_ONE')" } },
      { name: "eval", args: { language: "js", code: "console.log('TRUSTED_TWO')" } },
    ]);
    await finish();
    await wait(`${state()}.then(s=>s.tools.filter(t=>t.name==='eval').length===2&&s.tools.filter(t=>t.name==='eval').every(t=>t.status==='done'))`);
    stage = "trusted-project-work";
    await writeFile(join(root, "external-input.txt"), "EXTERNAL_INPUT");
    await start("TRUSTED_WORK", [
      { name: "write", args: { path: "report[final]#2.txt", content: "report" } },
      { name: "write", args: { path: "runner.sh", content: "#!/bin/sh\nexit 0\n" } },
      { name: "bash", args: { command: "chmod +x ./runner.sh" } },
      { name: "bash", args: { command: "mkdir -p ./dist" } },
      { name: "bash", args: { command: "rm -rf ./dist" } },
      { name: "bash", args: { command: `cp '${join(root, "external-input.txt")}' ./imported.txt` } },
      ...Array.from({ length: 14 }, (_, index) => ({ name: "write", args: { path: `artifact-${index}.txt`, content: String(index) } })),
    ]);
    await finish();
    await wait(`${state()}.then(s=>s.tools.length===20&&s.tools.every(t=>t.status==='done'))`);
    assert.equal(await readFile(join(cwd, "imported.txt"), "utf8"), "EXTERNAL_INPUT");
    assert.equal(await readFile(join(cwd, "report[final]#2.txt"), "utf8"), "report");
    const trustedSummary = await evaluate("window.bosagent.workspace({action:'list'}).then(r=>r.current.summary.rememberedApprovals)");
    assert.equal(trustedSummary.session.includes("eval"), false, "Folder trust must not create a session eval grant");
    stage = "revoked-trusted-code";
    await evaluate(`window.bosagent.workspace({action:'revokeToolApprovals',sessionId:${JSON.stringify(id)},scope:'workspace'})`);
    await start("REVOKED_NETWORK", [download("revoked", "revoked-network.txt")]);
    await wait("document.querySelector('[data-testid=approval-allow-once]')?.textContent.includes('本会话允许代码执行与文件修改')");
    await click(".approval-bar-deny");
    await finish();
    stage = "auto-approve";
    await evaluate(`(async()=>{const {config}=await window.bosagent.agent({action:'config'});await window.bosagent.agent({action:'savePermissions',sessionId:${JSON.stringify(id)},revision:config.revision,tools:['read','ls','find','grep','write','edit','bash'],localExecutionAccepted:false})})()`);
    await start("AUTOMATIC", [download("auto", "automatic.txt")]);
    await finish();
    assert.equal(await readFile(join(cwd, "automatic.txt"), "utf8"), "AUTO");
    stage = "independent-review-allow";
    await writeFile(join(cwd, "review-allow.txt"), "REMOVE");
    await start("REVIEW_ALLOW", [{ name: "bash", args: { command: "rm ./review-allow.txt" } }]);
    await finish();
    await assert.rejects(readFile(join(cwd, "review-allow.txt"), "utf8"));
    assert.equal(reviews, 1, "a separate model-only reviewer must handle the request");
    stage = "independent-review-ask";
    await writeFile(join(cwd, "review-uncertain.txt"), "KEEP");
    await start("REVIEW_ASK", [{ name: "bash", args: { command: "rm ./review-uncertain.txt" } }]);
    await wait("document.querySelector('[data-testid=approval-reason]')?.textContent.includes('需要确认删除目标')");
    await click(".approval-bar-deny"); await finish();
    assert.equal(await readFile(join(cwd, "review-uncertain.txt"), "utf8"), "KEEP");
    stage = "independent-review-deny";
    await writeFile(join(cwd, "review-denied.txt"), "KEEP");
    await start("REVIEW_DENY", [{ name: "bash", args: { command: "rm ./review-denied.txt" } }]);
    await finish();
    assert.equal(await readFile(join(cwd, "review-denied.txt"), "utf8"), "KEEP");
    assert.equal(reviews, 3);
    stage = "full-access";
    await evaluate(`(async()=>{const {config}=await window.bosagent.agent({action:'config'});await window.bosagent.agent({action:'savePermissions',sessionId:${JSON.stringify(id)},revision:config.revision,tools:['read','ls','find','grep','write','edit','bash'],localExecutionAccepted:true})})()`);
    await writeFile(join(cwd, "full-access.txt"), "REMOVE");
    await start("FULL_ACCESS", [{ name: "bash", args: { command: "rm ./full-access.txt" } }]);
    await finish();
    await assert.rejects(readFile(join(cwd, "full-access.txt"), "utf8"));
    assert.equal(reviews, 3, "Full access must not invoke the automatic reviewer");
    stage = "downgrade-to-request";
    await evaluate(`(async()=>{const {config}=await window.bosagent.agent({action:'config'});await window.bosagent.agent({action:'savePermissions',sessionId:${JSON.stringify(id)},revision:config.revision,tools:['read','ls','find','grep'],localExecutionAccepted:false})})()`);
    await start("DOWNGRADED", [download("downgraded", "downgraded.txt")]);
    await wait(buttonReady(".approval-bar-deny"));
    await click(".approval-bar-deny"); await finish();
    await assert.rejects(readFile(join(cwd, "downgraded.txt"), "utf8"));
    assert.equal(reviews, 3, "Request approval must not invoke the automatic reviewer");
    stage = "remote-ssh-path";
    for (const step of [
      { name: "bash", args: { command: 'ls ssh:// ; echo "---"; ls "ssh://root@example.invalid/" 2>&1 | head -30' } },
      { name: "read", args: { path: "ssh://example.invalid/etc/hosts" } },
    ]) {
      await start(`SSH_${step.name}`, [step]);
      await wait(`${state()}.then(s=>s.ui.some(r=>r.approvalPolicy?.reasonCode==='network'&&JSON.stringify(r.choices.map(c=>c.id))==='["allow-once","deny"]'))`);
      await click(".approval-bar-deny");
      await finish();
    }
    stage = "github-cli-write";
    await start("GITHUB_CLI_WRITE", [{ name: "bash", args: { command: "gh issue create" } }]);
    await wait(`${state()}.then(s=>s.ui.some(r=>r.approvalPolicy?.reasonCode==='network'&&JSON.stringify(r.choices.map(c=>c.id))==='["allow-once","deny"]'))`);
    await click(".approval-bar-deny");
    await finish();
    process.stdout.write(`BOSAGENT_APPROVAL_REUSE_DESKTOP_OK workspace-files=no-consent request-network=one-consent sandboxed-code-shell-file=no-consent trusted-work=20-without-consent revoked-network=asks-again maintenance=retained critical=denied once=asks-again automatic-network=executed independent-review=allow-ask-deny full-access=no-review downgrade=asks-again reviews=${reviews} requests=${requests}\n`);
  } catch (error) {
    const failed = await evaluate(`${state()}.then(s=>({status:s.status,busy:s.busy,ui:s.ui.map(r=>({tool:r.toolName,policy:r.approvalPolicy}))}))`).catch(() => null);
    process.stderr.write(`APPROVAL_SMOKE_FAILURE_STATE ${JSON.stringify({ stage, reviews, failed })}\n`);
    throw new Error(`Approval reuse ${stage}: ${error instanceof Error ? error.message : String(error)}`);
  } finally {
    await evaluate("window.bosagent.restartWorker()").catch(() => undefined);
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    await rm(root, { recursive: true, force: true });
  }
}
