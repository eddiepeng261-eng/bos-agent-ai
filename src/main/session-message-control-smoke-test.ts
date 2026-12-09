import { type BrowserWindow } from "electron";
import { createServer, type ServerResponse } from "node:http";
import { once } from "node:events";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { concurrentSessionLimit, replyErrorsZh } from "../shared/locales/reply-errors";

/** Disposable local model, production Renderer/preload/Main/OMP throughout. */
export async function runSessionMessageControlSmoke(window: BrowserWindow): Promise<void> {
  // Keep fixture workspaces separate from application state and user projects.
  const workspaceRoot = await realpath(await mkdtemp(join(tmpdir(), "bosagent-queue-workspaces-")));
  const requests: string[] = [];
  const responses: ServerResponse[] = [];
  const server = createServer(async (request, response) => {
    // Model discovery is not a conversation request and must not advance the
    // fixture's prompt order or leave an unrelated HTTP request hanging.
    if (request.method !== "POST" || !request.url?.endsWith("/chat/completions")) {
      response.writeHead(404); response.end(); return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    requests.push(Buffer.concat(chunks).toString()); responses.push(response);
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  const address = server.address();
  if (!address || typeof address !== "object") throw new Error("Queue fixture address missing");
  const evaluate = (code: string) => window.webContents.executeJavaScript(code, true);
  const wait = async (expression: string) => {
    const result = await evaluate(`new Promise(resolve=>{const deadline=Date.now()+15000;const check=async()=>{if(await (${expression}))return resolve(true);if(Date.now()>deadline)return resolve(false);setTimeout(check,30)};check()})`);
    if (!result) throw new Error(`Queue UI condition failed: ${expression}`);
  };
  const waitRequests = async (count: number) => {
    const deadline = Date.now() + 15000;
    while (requests.length < count) {
      if (Date.now() > deadline) throw new Error(`Queue fixture expected request ${count}, got ${requests.length}`);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  };
  const click = async (expression: string) => {
    await wait(`(${expression}) && !(${expression}).disabled`);
    await evaluate(`(${expression}).click()`);
  };
  const editor = "document.querySelector('[data-testid=composer-markdown-editor]')";
  // Plain fixture markers avoid Markdown escapes introduced by the rich editor.
  const fill = async (value: string) => {
    await wait(editor);
    await evaluate(`(()=>{const el=${editor};el.focus();el.textContent=${JSON.stringify(value)};el.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))})()`);
  };
  const send = async (text: string) => {
    await fill(text);
    if (await evaluate("!!document.querySelector('button[aria-label=\"停止执行\"]')")) {
      // Running conversations show Stop in this slot; Enter is the existing
      // production path for appending a normal follow-up while they run.
      await evaluate(`(${editor}).dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',code:'Enter',bubbles:true,cancelable:true}))`);
    } else await click("document.querySelector('.workspace-send:not([aria-label=\"停止执行\"])')");
    await wait(`(${editor}).textContent===''`);
  };
  const dialogButton = (label: string) => `[...document.querySelectorAll('[role=alertdialog] button')].find(button=>button.textContent.trim()===${JSON.stringify(label)})`;
  const queueRow = (text: string) => `[...document.querySelectorAll('[data-testid=message-queue-item]')].find(row=>row.textContent.includes(${JSON.stringify(text)}))`;
  const captureQueue = async (name: string, count: number, dark = false) => {
    await wait(`document.querySelectorAll('[data-testid=message-queue-item]').length===${count}`);
    await wait("[...document.querySelectorAll('.workspace-message-queue img')].every(image=>image.complete&&image.naturalWidth===16)");
    const geometry = await evaluate(`(()=>{
      const queue=document.querySelector('.workspace-message-queue'), editor=document.querySelector('[data-testid=composer-drop-zone]');
      const q=queue.getBoundingClientRect(), e=editor.getBoundingClientRect(), style=getComputedStyle(queue);
      return {inset:q.left-e.left,width:e.width-q.width,height:q.height,overlap:q.bottom-e.top,
        font:style.fontSize,radius:style.borderTopLeftRadius,background:style.backgroundColor,
        border:style.borderTopColor,steer:[...queue.querySelectorAll('.workspace-queue-steer')].map(button=>button.getBoundingClientRect().width),
        icons:[...queue.querySelectorAll('img')].map(image=>({width:image.getBoundingClientRect().width,height:image.getBoundingClientRect().height})),
        crop:{x:Math.floor(e.left)-12,y:Math.floor(q.top)-12,width:Math.ceil(e.width)+24,height:Math.ceil(e.bottom-q.top)+24}};
    })()`);
    if (Math.abs(geometry.inset - 24) > 1 || Math.abs(geometry.width - 48) > 1 ||
        Math.abs(geometry.height - (45 + (count - 1) * 38)) > 1 || Math.abs(geometry.overlap) > 1 ||
        geometry.font !== "14px" || geometry.radius !== "16px" ||
        geometry.background !== (dark ? "rgb(41, 41, 41)" : "rgb(235, 235, 235)") ||
        geometry.border !== (dark ? "rgba(250, 250, 250, 0.08)" : "rgb(236, 236, 240)") ||
        geometry.steer.some((width: number) => width !== 76) ||
        geometry.icons.some((icon: { width: number; height: number }) => icon.width !== 16 || icon.height !== 16))
      throw new Error(`Queue design geometry mismatch: ${JSON.stringify(geometry)}`);
    const directory = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
    if (directory) {
      await evaluate("document.fonts.ready.then(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(resolve,250)))))");
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, `${name}.png`), (await window.webContents.capturePage()).toPNG());
      await writeFile(join(directory, `${name}-composer.png`), (await window.webContents.capturePage(geometry.crop)).toPNG());
    }
  };
  const release = (index: number, text: string) => {
    const response = responses[index];
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: "queue-fixture", object: "chat.completion.chunk", created: 1, model: "queue-fixture", choices: [{ index: 0, delta, finish_reason }] })}`;
    response.end([chunk({ role: "assistant", content: text }, null), chunk({}, "stop"), "data: [DONE]", ""].join("\n\n"));
  };
  let stage = "setup";
  const directory = process.env.BOSAGENT_UI_SCREENSHOTS_DIR;
  const checkCapacity = async () => {
    stage = "concurrent-session-limit";
    const concurrentSessions: string[] = [];
    const openConcurrentSession = async (id: string) => {
      await evaluate(`window.bosagent.workspace({action:'open',sessionId:${JSON.stringify(id)}})`);
      const reloaded = once(window.webContents, "did-finish-load");
      window.webContents.reload();
      await reloaded;
      await wait(editor);
    };
    const createConcurrentSession = async (index: number): Promise<string> => {
      const folder = join(workspaceRoot, `concurrent-${index}`);
      await mkdir(folder);
      const snapshot = await evaluate(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(folder)}})`);
      return snapshot.createdSessionId;
    };
    const firstRequest = requests.length;
    const limit = concurrentSessionLimit;
    for (let index = 0; index < limit; index++) {
      const id = await createConcurrentSession(index);
      concurrentSessions.push(id);
      await openConcurrentSession(id);
      await send(`CONCURRENT-ROOT-${index}`);
      await waitRequests(firstRequest + index + 1);
    }
    await wait(`window.bosagent.agent({action:'state'}).then(r=>${JSON.stringify(concurrentSessions)}.every(id=>r.states[id]?.busy && !r.states[id]?.admission))`);
    const queuedId = concurrentSessions.at(-1)!;
    if (limit > 1) {
      await send("CONCURRENT-FOLLOW-UP");
      await wait(queueRow("CONCURRENT-FOLLOW-UP"));
    }
    const rejected = ["CONCURRENT-OVERFLOW-A", "CONCURRENT-OVERFLOW-B", "CONCURRENT-OVERFLOW-C"];
    const reply = `[...document.querySelectorAll('main .conversation-assistant-message')].filter(message=>message.textContent.includes(${JSON.stringify(replyErrorsZh.concurrent_session_limit)})).length===1`;
    const clickSession = async (title: string) => {
      await click(`[...document.querySelectorAll('.workspace-session-row > button')].find(button=>button.textContent.trim()===${JSON.stringify(title)})`);
      await wait(`[...document.querySelectorAll('main .conversation-user-message')].some(message=>message.textContent.includes(${JSON.stringify(title)}))`);
    };
    for (const marker of rejected) {
      await click("document.querySelector('[data-testid=new-work]')");
      await send(marker);
      await wait(reply);
    }
    for (const marker of rejected) {
      await clickSession(marker);
      await wait(reply);
    }
    if (requests.length !== firstRequest + limit)
      throw new Error("An excess session reached the model while every slot was occupied");
    if (directory) {
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "concurrent-limit.png"), (await window.webContents.capturePage()).toPNG());
    }
    await openConcurrentSession(concurrentSessions[0]);
    await click("document.querySelector('[aria-label=停止执行]')");
    await wait(`window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(concurrentSessions[0])}]?.busy && ${JSON.stringify(concurrentSessions.slice(1))}.every(id=>r.states[id]?.busy))`);
    await clickSession(rejected[0]);
    await send(rejected[0]);
    const retriedRequest = firstRequest + limit;
    await waitRequests(retriedRequest + 1);
    if (!requests[retriedRequest].includes(rejected[0]))
      throw new Error("Retry did not reach the model after a slot opened");
    release(retriedRequest, "CONCURRENT-OVERFLOW-DONE");
    if (limit > 1) {
      await openConcurrentSession(queuedId);
      await wait(queueRow("CONCURRENT-FOLLOW-UP"));
      release(retriedRequest - 1, "CONCURRENT-ROOT-LAST-DONE");
      await waitRequests(retriedRequest + 2);
      if (!requests[retriedRequest + 1].includes("CONCURRENT-FOLLOW-UP"))
        throw new Error("The same-session follow-up was not delivered after its root");
      release(retriedRequest + 1, "CONCURRENT-FOLLOW-UP-DONE");
    }
    for (let index = 1; index < limit - 1; index++) release(firstRequest + index, `CONCURRENT-ROOT-${index}-DONE`);
    await wait("window.bosagent.agent({action:'state'}).then(r=>Object.values(r.states).every(state=>!state.busy && !state.admission))");
    if (requests.length !== retriedRequest + (limit > 1 ? 2 : 1)) throw new Error("Duplicate root or follow-up delivery");
    process.stdout.write(`BOSAGENT_CONCURRENT_UI_SMOKE_OK roots=${limit} overflow=3 sidebar-switch manual-retry\n`);
  };
  try {
    window.setContentSize(1440, 920);
    await wait("window.bosagent && document.body");
    await evaluate("window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}})");
    await evaluate("window.bosagent.workspace({action:'setLocale',locale:'zh-CN'})");
    await evaluate("window.bosagent.workspace({action:'setTheme',theme:'light'})");
    const cwd = join(workspaceRoot, "queue-project"); await mkdir(cwd);
    const created = await evaluate(`window.bosagent.workspace({action:'create',cwd:${JSON.stringify(cwd)}})`);
    if ("maxConcurrentAgents" in created.preferences) throw new Error("Fresh preferences must not include a concurrency limit");
    const sessionId: string = created.current.summary.id;
    await evaluate(`window.bosagent.auth({action:'saveCustomProvider',input:{baseUrl:'http://127.0.0.1:${address.port}/v1',api:'openai-completions',apiKey:'fixture-only',model:'queue-fixture',models:[{id:'queue-fixture',name:'Queue fixture'}]}})`);
    await evaluate(`(async()=>{const {config}=await window.bosagent.agent({action:'config'});await window.bosagent.agent({action:'saveConfig',config:{provider:config.provider,model:config.model,thinking:'off',tools:['read','ls','find','grep'],compaction:false,retry:false,revision:config.revision}})})()`);
    const loaded = once(window.webContents, "did-finish-load"); window.webContents.reload(); await loaded;
    await wait(editor);
    if (process.env.BOSAGENT_QUEUE_CAPACITY_SMOKE === "1") {
      await checkCapacity();
      return;
    }
    stage = "queue-withdraw-interject";
    await send("QUEUE-A"); await waitRequests(1);
    for (const text of ["QUEUE-B", "QUEUE-C", "QUEUE-D"]) { await send(text); await wait(queueRow(text)); }
    await captureQueue("queue-three-light", 3);
    await click(`(${queueRow("QUEUE-B")}).querySelector('button[aria-label="撤回这条排队消息"]')`);
    await wait(`(${editor}).textContent.includes('QUEUE-B')`);
    await fill("");
    await click(`(${queueRow("QUEUE-C")}).querySelector('button[aria-label="插话"]')`);
    await waitRequests(2); // The original request stays blocked: clicking must interrupt it.
    if (!requests[1].includes("QUEUE-C") || requests[1].includes("QUEUE-D")) throw new Error("Interjection request order incorrect");
    await evaluate("window.bosagent.workspace({action:'setLocale',locale:'en-US'})");
    await wait("document.querySelector('.workspace-queue-steer')?.textContent.trim()==='Steer'");
    await captureQueue("queue-single-light", 1);
    await evaluate("window.bosagent.workspace({action:'setLocale',locale:'zh-CN'})");
    await wait("document.querySelector('.workspace-queue-steer')?.textContent.trim()==='插话'");
    stage = "stop-cancel-keep";
    await click(`document.querySelector('button[aria-label="停止执行"]')`);
    await wait(`window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(sessionId)}].busy)`);
    await wait(queueRow("QUEUE-D"));
    await captureQueue("queue-paused-light", 1);
    await evaluate("window.bosagent.workspace({action:'setTheme',theme:'dark'})");
    await wait("document.documentElement.dataset.theme==='dark'");
    await captureQueue("queue-paused-dark", 1, true);
    await evaluate("window.bosagent.workspace({action:'setTheme',theme:'light'})");
    await wait("document.documentElement.dataset.theme==='light'");
    if (await evaluate(`(${editor}).innerText.trim()!==''`)) throw new Error("Stop restored queued content into composer");
    if (await evaluate("!!document.querySelector('[data-testid=work-delivery]')"))
      throw new Error("Stop displayed a delivery card");
    if (requests.at(2) !== undefined) throw new Error("Stop sent a new model request");
    await fill("QUEUE-E"); await click("document.querySelector('.workspace-send')");
    await click(dialogButton("取消"));
    await wait(`!document.querySelector('[role=alertdialog]') && (${editor}).innerText.trim()==='QUEUE-E'`);
    await click("document.querySelector('.workspace-send')"); await click(dialogButton("直接发送"));
    await waitRequests(3);
    if (!requests[2].includes("QUEUE-E") || requests[2].includes("QUEUE-D")) throw new Error("New prompt did not run ahead of queue");
    release(2, "QUEUE-E-DONE"); await waitRequests(4);
    if (!requests[3].includes("QUEUE-D")) throw new Error("Preserved queue did not resume");
    release(3, "QUEUE-D-DONE");
    await wait(`window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(sessionId)}].busy)`);
    stage = "stop-clear";
    await send("QUEUE-F"); await waitRequests(5);
    await send("QUEUE-G"); await wait(queueRow("QUEUE-G"));
    await click(`document.querySelector('button[aria-label="停止执行"]')`);
    await wait(`window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(sessionId)}].busy)`);
    await fill("QUEUE-H"); await click("document.querySelector('.workspace-send')");
    await wait("document.querySelector('[role=alertdialog]')");
    if (directory) {
      // Portal DOM may exist before Electron's compositor paints its opening
      // transition. Capture the visible confirmation, not the preceding frame.
      await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(resolve,250))))");
      await mkdir(directory, { recursive: true });
      await writeFile(join(directory, "queue-send-confirm.png"), (await window.webContents.capturePage()).toPNG());
    }
    await click(dialogButton("清空队列并发送")); await waitRequests(6);
    if (requests[5].includes("QUEUE-G") || !requests[5].includes("QUEUE-H")) throw new Error("Clear queue did not remove waiting content");
    release(5, "QUEUE-H-DONE");
    await wait(`window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(sessionId)}].busy && r.states[${JSON.stringify(sessionId)}].queuedMessages.length===0)`);
    if (requests.length !== 6) throw new Error(`Unexpected queued model requests: ${requests.length}`);
    process.stdout.write("BOSAGENT_QUEUE_UI_SMOKE_OK queue withdraw interject stop no-draft-restore cancel keep clear\n");
    stage = "long-shell-approval";
    for (let round = 0; round < 5; round++) {
      const index = 6 + round * 2;
      const marker = `LONG-APPROVAL-OK-${round}`;
      const tail = `LONG-COMMAND-TAIL-${round}`;
      const command = `printf '%s\\n' '${marker}'; ${round === 2 ? "printf '%s\\n' ./approval-owned-missing-file | xargs -n1 rm -f;" : ""} # ${"x".repeat(600)} ${tail}`;
      if (round === 3) {
        // The current permission menu does not render grant/revoke controls.
        // Assert the real host projection and revoke through typed preload;
        // this verifies the approval contract, not the missing UI controls.
        await wait(`window.bosagent.workspace({action:'list'}).then(r=>r.current.summary.rememberedApprovals?.session.includes('bash'))`);
        await evaluate(`window.bosagent.workspace({action:'revokeToolApprovals',sessionId:${JSON.stringify(sessionId)},scope:'session'})`);
        await wait(`window.bosagent.workspace({action:'list'}).then(r=>r.current.summary.rememberedApprovals?.session.length===0)`);
      }
      await send(`LONG-APPROVAL-${round}`); await waitRequests(index + 1);
      const calls = [{ index: 0, id: `long-shell-${round}`, type: "function", function: { name: "bash", arguments: JSON.stringify({ command }) } }];
      const response = responses[index];
      response.writeHead(200, { "content-type": "text/event-stream" });
      const chunk = (delta: unknown, finish_reason: string | null) => `data: ${JSON.stringify({ id: "approval-fixture", object: "chat.completion.chunk", created: 1, model: "queue-fixture", choices: [{ index: 0, delta, finish_reason }] })}`;
      response.end([chunk({ role: "assistant", tool_calls: calls }, null), chunk({}, "tool_calls"), "data: [DONE]", ""].join("\n\n"));
      if (round !== 4) {
        await wait(`window.bosagent.agent({action:'state'}).then(r=>r.states[${JSON.stringify(sessionId)}].status==='waiting_input')`);
        await wait(`document.body.innerText.includes(${JSON.stringify(tail)})`);
        if (round === 2) {
          // Critical commands deliberately expose only one-shot approval. Inspect
          // the host choices too, so a hidden persistent grant cannot pass.
          await wait(`!document.querySelector('[data-testid=approval-scope-trigger]') && window.bosagent.agent({action:'state'}).then(r=>r.states[${JSON.stringify(sessionId)}].ui.some(ui=>ui.approvalPolicy?.reasonCode==='critical' && JSON.stringify(ui.choices.map(choice=>choice.id))==='["allow-once","deny"]'))`);
          if (directory) await writeFile(join(directory, "approval-critical-once-only.png"), (await window.webContents.capturePage()).toPNG());
          await click("document.querySelector('[data-testid=approval-allow-once]')");
        } else {
          await click("document.querySelector('[data-testid=approval-scope-trigger]')");
          await wait("document.querySelector('[data-testid=approval-scope-popover]')");
          if (directory) await evaluate("new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>setTimeout(resolve,250))))");
          if (directory) await writeFile(join(directory, "approval-scopes.png"), (await window.webContents.capturePage()).toPNG());
          const choice = round === 1 ? "allow-session" : round === 3 ? "allow-workspace" : "allow-once";
          await click(`document.querySelector('[data-testid=approval-scope-option-${choice}]')`);
        }
      }
      await waitRequests(index + 2);
      await wait(`window.bosagent.agent({action:'state'}).then(r=>r.states[${JSON.stringify(sessionId)}].tools.some(tool=>tool.id===${JSON.stringify(`long-shell-${round}`)} && tool.status==='done'))`);
      if (!requests[index + 1].includes(marker) || !requests[index + 1].includes('"role":"tool"'))
        throw new Error("Long approved command did not reach the next model request");
      release(index + 1, `${marker}_COMPLETE`);
      await wait(`window.bosagent.agent({action:'state'}).then(r=>r.states[${JSON.stringify(sessionId)}].status==='settled' && r.states[${JSON.stringify(sessionId)}].finalReplyReceived)`);
      await wait(`document.body.innerText.includes(${JSON.stringify(marker + "_COMPLETE")})`);
    }
    await wait("window.bosagent.workspace({action:'list'}).then(r=>r.current.summary.rememberedApprovals?.workspace.includes('bash'))");
    await evaluate(`window.bosagent.workspace({action:'revokeToolApprovals',sessionId:${JSON.stringify(sessionId)},scope:'workspace'})`);
    await wait("window.bosagent.workspace({action:'list'}).then(r=>r.current.summary.rememberedApprovals?.workspace.length===0)");
    process.stdout.write("BOSAGENT_APPROVAL_REVOKE_UI_UNAVAILABLE existing permission menu lacks grant/revoke controls; host verified through preload\n");
    process.stdout.write("BOSAGENT_APPROVAL_FLOW_SMOKE_OK full-command scopes critical-once-only session-grant workspace-grant host-revoke tool-result final-reply\n");
    stage = "stopped-queue-buttons";
    const stoppedBase = requests.length;
    await send("RESUME-ACTIVE"); await waitRequests(stoppedBase + 1);
    for (const text of ["RESUME-FIRST", "RESUME-SELECTED", "RESUME-WITHDRAW"])
      await send(text);
    await click(`document.querySelector('button[aria-label="停止执行"]')`);
    await wait(`window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(sessionId)}].busy && r.states[${JSON.stringify(sessionId)}].queuePaused)`);
    await click(`(${queueRow("RESUME-WITHDRAW")}).querySelector('button[aria-label="撤回这条排队消息"]')`);
    await wait(`(${editor}).innerText.includes('RESUME-WITHDRAW')`);
    await fill("");
    await wait("document.querySelector('.workspace-send')?.getAttribute('aria-label')==='发送下一条排队消息' && !document.querySelector('.workspace-send').disabled");
    await captureQueue("queue-stopped-actions", 2);
    await fill("UNSENT-NEW-DRAFT");
    await click(`(${queueRow("RESUME-SELECTED")}).querySelector('button[aria-label="发送"]')`);
    await waitRequests(stoppedBase + 2);
    if (!requests[stoppedBase + 1].includes("RESUME-SELECTED") || requests[stoppedBase + 1].includes("RESUME-FIRST"))
      throw new Error("Stopped selected message did not start ahead of the remaining queue");
    await wait(`(${editor}).innerText==='UNSENT-NEW-DRAFT'`);
    release(stoppedBase + 1, "RESUME-SELECTED-DONE"); await waitRequests(stoppedBase + 3);
    if (!requests[stoppedBase + 2].includes("RESUME-FIRST") || requests[stoppedBase + 2].includes("RESUME-WITHDRAW"))
      throw new Error("Stopped queue lost FIFO or replayed a withdrawn item");
    release(stoppedBase + 2, "RESUME-FIRST-DONE");
    await wait(`window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(sessionId)}].busy)`);
    await fill("");
    const emptyBase = requests.length;
    await send("EMPTY-ACTIVE"); await waitRequests(emptyBase + 1);
    await send("EMPTY-FIRST"); await send("EMPTY-SECOND");
    await click(`document.querySelector('button[aria-label="停止执行"]')`);
    await wait(`window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(sessionId)}].busy && r.states[${JSON.stringify(sessionId)}].queuePaused)`);
    if (await evaluate(`(${editor}).innerText.trim()!==''`)) throw new Error("Stopped queue unexpectedly filled the draft");
    await click("document.querySelector('.workspace-send')"); await waitRequests(emptyBase + 2);
    if (!requests[emptyBase + 1].includes("EMPTY-FIRST") || requests[emptyBase + 1].includes("EMPTY-SECOND") ||
        await evaluate("!!document.querySelector('[role=alertdialog]')"))
      throw new Error("Empty composer did not send the saved queue head directly");
    release(emptyBase + 1, "EMPTY-FIRST-DONE"); await waitRequests(emptyBase + 3);
    if (!requests[emptyBase + 2].includes("EMPTY-SECOND")) throw new Error("Resumed queue did not continue");
    release(emptyBase + 2, "EMPTY-SECOND-DONE");
    await wait(`window.bosagent.agent({action:'state'}).then(r=>!r.states[${JSON.stringify(sessionId)}].busy && r.states[${JSON.stringify(sessionId)}].queuedMessages.length===0)`);
    process.stdout.write("BOSAGENT_STOPPED_QUEUE_UI_SMOKE_OK selected-send empty-composer-send withdrawal preserved-draft FIFO\n");
    await checkCapacity();
  } catch (error) {
    process.stderr.write("QUEUE_UI_STATE " + JSON.stringify(await evaluate(`(async()=>({editor:(${editor})?.innerText,text:(${editor})?.textContent,dialog:document.querySelector('[role=alertdialog]')?.innerText,body:document.body.innerText,state:(await window.bosagent.agent({action:'state'})).states}))()`)) + "\n");
    throw new Error(`Queue smoke ${stage}: ${error instanceof Error ? error.message : String(error)}`); }
  finally {
    await evaluate("window.bosagent.restartWorker()").catch(() => undefined);
    server.closeAllConnections(); await new Promise<void>(done => server.close(() => done()));
    await rm(workspaceRoot, { recursive: true, force: true });
  }
}
