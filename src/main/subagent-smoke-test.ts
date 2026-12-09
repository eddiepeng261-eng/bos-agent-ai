import { app, type BrowserWindow } from "electron";
import { createServer, type Server } from "node:http";
import { access, mkdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { createOmpDataPaths } from "./omp/data-paths.js";
import { createLocalCredentialStore } from "./local-credential-store.js";
import { OmpDesktopProjection } from "./omp/desktop-projection.js";
import { CustomOpenAiCompatibleStore } from "./omp/custom-openai-compatible-store.js";

let fixture: Server | undefined;
let frames = 0,
  childCalls = 0;

/** Explicit developer check: isolated data, real OMP, controlled local model. */
export async function prepareSubagentSmoke(root: string): Promise<void> {
  fixture = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString()) as {
      tools?: Array<{
        function: {
          name: string;
          parameters?: { properties?: { tasks?: unknown } };
        };
      }>;
      messages?: Array<{ role: string; content?: unknown }>;
    };
    const tools = body.tools ?? [];
    const child = tools.some((tool) => tool.function?.name === "yield");
    const task = tools.find((tool) => tool.function?.name === "task");
    const messages = body.messages ?? [],
      text = JSON.stringify(messages);
    if (child) childCalls++;
    if (child && text.includes("CHILD_FAIL")) {
      response
        .writeHead(401, { "content-type": "application/json" })
        .end(
          JSON.stringify({
            error: {
              message: "Controlled child failure",
              type: "invalid_request_error",
            },
          }),
        );
      return;
    }
    if (child && text.includes("CHILD_HOLD")) return;
    const latest = messages.reduce(
      (latest, message, index) =>
        message.role === "user" &&
        /DESKTOP_DONE|DESKTOP_HOLD|DESKTOP_ALL|DESKTOP_FAIL|DESKTOP_WRITE/.test(
          JSON.stringify(message.content),
        ) ? index : latest,
      -1,
    );
    const finished = messages
      .slice(latest + 1)
      .some((message) => message.role === "tool");
    const current = JSON.stringify(messages[latest]?.content) ?? "";
    const assignment = {
      name: "Desktop native child",
      agent: "fixer",
      task: /DESKTOP_HOLD|DESKTOP_ALL/.test(current)
        ? "CHILD_HOLD"
        : current.includes("DESKTOP_WRITE_HOLD")
          ? "CHILD_WRITE_HOLD"
          : current.includes("DESKTOP_WRITE")
            ? "CHILD_WRITE"
            : current.includes("DESKTOP_FAIL")
              ? "CHILD_FAIL"
              : "CHILD_DONE",
      solutionSpace: "Bounded fixture",
    };
    const args = task?.function.parameters?.properties?.tasks
      ? { context: "Desktop fixture", tasks: [assignment] }
      : assignment;
    const tool =
      child && text.includes("CHILD_WRITE") && !finished
        ? {
            name: "write",
            arguments: JSON.stringify({
              path: text.includes("CHILD_WRITE_HOLD")
                ? "desktop-child-denied.txt"
                : "desktop-child-write.txt",
              content: "Approved desktop child",
            }),
          }
        : child
          ? {
              name: "yield",
              arguments: JSON.stringify({
                data: { summary: "Native desktop child completed" },
              }),
            }
          : !finished
            ? { name: "task", arguments: JSON.stringify(args) }
            : null;
    response.writeHead(200, { "content-type": "text/event-stream" });
    const chunk = (delta: unknown, finish_reason: string | null) =>
      "data: " +
      JSON.stringify({
        id: "fixture",
        object: "chat.completion.chunk",
        created: 1,
        model: "gpt-4o",
        choices: [{ index: 0, delta, finish_reason }],
      }) +
      "\n\n";
    const calls = tool
      ? Array.from(
          { length: !child && current.includes("DESKTOP_ALL") ? 2 : 1 },
          (_, index) => ({
            index,
            id: "desktop-call-" + ++frames,
            type: "function",
            function: tool,
          }),
        )
      : [];
    response.write(
      chunk(
        {
          role: "assistant",
          ...(tool ? { tool_calls: calls } : { content: "Done" }),
        },
        null,
      ),
    );
    response.write(chunk({}, tool ? "tool_calls" : "stop"));
    response.end("data: [DONE]\n\n");
  });
  await new Promise<void>((done) => fixture!.listen(0, "127.0.0.1", done));
  const address = fixture.address();
  if (!address || typeof address === "string")
    throw new Error("Desktop model fixture unavailable");
  const paths = await createOmpDataPaths(root);
  const vault = createLocalCredentialStore(
    join(paths.hostRoot, "secrets-v1"),
  );
  const store = new CustomOpenAiCompatibleStore(paths);
  await store.initialize();
  const connection = await store.create({
    label: "Desktop fixture",
    baseUrl: `http://127.0.0.1:${address.port}/v1`,
    api: "openai-completions",
    models: [{ id: "fixture", name: "Desktop fixture" }],
  });
  await vault.set(connection.credentialStoreKey, "local-desktop-fixture-only");
  const projection = new OmpDesktopProjection(paths);
  await projection.saveAuthCatalog(
    connection.providerId,
    connection.models,
    "fixture",
  );
  const config = await projection.modelConfig([connection.credentialStoreKey]);
  await projection.selectDefaultModel(
    connection.providerId,
    "fixture",
    config.revision,
    [connection.credentialStoreKey],
  );
  await mkdir(join(root, "workspace"), { recursive: true });
}

import { reloadWindow, waitForDom } from "./smoke-harness.js";

const wait = (window: BrowserWindow, expression: string) =>
  waitForDom(window, expression, {
    timeoutMs: 20000,
    errorPrefix: "Original Task control did not settle",
  });
const reload = reloadWindow;
async function send(window: BrowserWindow, text: string): Promise<void> {
  await wait(
    window,
    "document.querySelector('[data-testid=composer-markdown-editor]')?.getAttribute('contenteditable')==='true'",
  );
  await window.webContents.executeJavaScript(
    `(()=>{const editor=document.querySelector('[data-testid=composer-markdown-editor]');editor.textContent=${JSON.stringify(text)};editor.dispatchEvent(new InputEvent('input',{bubbles:true,inputType:'insertText'}))})()`,
  );
  await wait(
    window,
    "[...document.querySelectorAll('button')].some(item=>/发送指令|Send instruction/.test(item.getAttribute('aria-label')??'')&&!item.disabled)",
  );
  await window.webContents.executeJavaScript(
    "[...document.querySelectorAll('button')].find(item=>/发送指令|Send instruction/.test(item.getAttribute('aria-label')??'')&&!item.disabled).click()",
  );
}

export async function runSubagentSmoke(
  window: BrowserWindow,
  options: { root: string; shutdown(): Promise<void> },
): Promise<void> {
  let status = 1;
  try {
    const sessionId = await window.webContents.executeJavaScript(
      `(async()=>{await window.bosagent.workspace({action:'setOnboarding',onboarding:{completed:true,step:'done'}});return (await window.bosagent.workspace({action:'create',cwd:${JSON.stringify(join(options.root, "workspace"))}})).current.summary.id})()`,
    );
    await reload(window);
    // Approvals use the original controls and remain visible in the page.
    let automatic = true;
    const allow =
      "[...document.querySelectorAll('button')].find(item=>/^(同意|允许|允许本次|Allow|Allow once)$/.test(item.textContent?.trim()??''))";
    const approvals = setInterval(() => {
      if (!automatic) return;
      void window.webContents
        .executeJavaScript(
          "[...document.querySelectorAll('button')].find(item=>/^(同意|允许|允许本次|Allow|Allow once)$/.test(item.textContent?.trim()??''))?.click()",
        )
        .catch(() => undefined);
    }, 100);
    try {
      await send(window, "DESKTOP_DONE");
      const expandActivity =
        "[...document.querySelectorAll('[data-testid=agent-activity-block]')].forEach(item=>{ if(!item.open) item.querySelector('summary')?.click(); })";
      const activityDetails =
        "[...document.querySelectorAll('[data-testid=agent-activity-block] [data-testid=agent-activity-detail] button')].filter(item=>/查看详情|View details/.test(item.textContent??''))";
      const waitForActivityDetails = `(()=>{${expandActivity}; return ${activityDetails}.length > 0})()`;
      const stopVisibleTasks =
        "[...document.querySelectorAll('[data-testid=agent-activity-stop]')].at(-1)?.click()";
      await wait(
        window,
        "document.querySelector('[data-testid=agent-activity-block]')?.textContent?.match(/完成|Done/)",
      );
      if (!childCalls)
        throw new Error("Native child never called the model fixture");
      const launchLatestDetails =
        `${activityDetails}.at(-1)?.click()`;
      await window.webContents.executeJavaScript(expandActivity);
      await wait(window, waitForActivityDetails);
      await window.webContents.executeJavaScript(launchLatestDetails);
      await wait(
        window,
        "document.querySelector('[data-testid=right-panel] [role=tab][data-panel-kind=worker][aria-selected=true]')",
      );
      await wait(
        window,
        "document.querySelector('[data-testid=agent-details-panel]') && document.querySelector('[data-testid=agent-details-stream]')",
      );
      await wait(
        window,
        "document.querySelector('[data-testid=agent-details-panel]')?.textContent?.match(/CHILD_DONE/)",
      );
      await wait(window, "document.querySelector('.agent-details-result')?.textContent?.includes('Native desktop child completed')");
      if (await window.webContents.executeJavaScript("/已停止|Stopped/.test(document.querySelector('[data-testid=agent-details-panel]')?.textContent ?? '')"))
        throw new Error("Completed child detail incorrectly reports a stop");
      const launcherSemantics = await window.webContents.executeJavaScript(
        `(()=>{const item=${activityDetails}.at(-1);return item ? {expanded:item.hasAttribute('aria-expanded'),label:item.getAttribute('aria-label')??item.textContent?.trim()} : null})()`,
      );
      if (
        !launcherSemantics ||
        launcherSemantics.expanded ||
        !/详情|details/i.test(launcherSemantics.label ?? "")
      )
        throw new Error(
          "Agent details launcher exposes disclosure semantics instead of an open-details action",
        );
      if (
        await window.webContents.executeJavaScript(
          "Boolean(document.querySelector('.agent-details-current-tool'))",
        )
      )
        throw new Error("Completed Agent still displays a stale current tool");
      await window.webContents.executeJavaScript(
        "document.querySelector('.right-panel-tab-close')?.click()",
      );
      await wait(
        window,
        "[...document.querySelectorAll('button')].some(item=>/发送指令|Send instruction/.test(item.getAttribute('aria-label')??''))",
      );
      await reload(window);
      await wait(
        window,
        "document.querySelector('[data-testid=agent-activity-block]')?.textContent?.match(/完成|Done/)",
      );
      await send(window, "DESKTOP_HOLD");
      await wait(window, "(()=>{ " + expandActivity + "; return Boolean(document.querySelector('[data-testid=agent-activity-stop]')) })()");
      await wait(window, waitForActivityDetails);
      await window.webContents.executeJavaScript(`(()=>{${expandActivity}; ${launchLatestDetails}})()`);
      await wait(
        window,
        "document.querySelector('[data-testid=agent-details-stop]')",
      );
      const invalidStop = await window.webContents.executeJavaScript(
        `(async()=>{const snapshots=(await window.bosagent.orchestration({action:'list'})).snapshots;const workflow=snapshots.find(item=>item.workflow.rootSessionId===${JSON.stringify(sessionId)}&&item.tasks.some(task=>task.status==='running'));try{await window.bosagent.orchestration({action:'stopTask',workflowId:workflow.workflow.id,taskId:'00000000-0000-4000-8000-000000000000'});return 'unexpected success';}catch(error){return String(error)}})()`,
      );
      if (!invalidStop.includes("找不到任务"))
        throw new Error(
          "Invalid Task identity stopped the owning root instead of being rejected",
        );
      await window.webContents.executeJavaScript(
        "document.querySelector('.right-panel-tab-close')?.click()",
      );
      await wait(window, waitForActivityDetails);
      await window.webContents.executeJavaScript(`(()=>{${expandActivity}; ${launchLatestDetails}})()`);
      await window.webContents.executeJavaScript(
        "document.querySelector('[data-testid=agent-details-stop]')?.click()",
      );
      await wait(
        window,
        "[...document.querySelectorAll('[data-testid=agent-activity-block]')].some(item=>/已停止|Stopped/.test(item.textContent??''))",
      );
      await reload(window);
      await wait(
        window,
        "[...document.querySelectorAll('[data-testid=agent-activity-block]')].some(item=>/已停止|Stopped/.test(item.textContent??''))",
      );
      await send(window, "DESKTOP_ALL");
      await wait(
        window,
        "(()=>{const blocks=[...document.querySelectorAll('[data-testid=agent-activity-block]')];blocks.forEach(item=>{if(!item.open)item.querySelector('summary')?.click()});return blocks.flatMap(item=>[...item.querySelectorAll('[data-testid=agent-activity-stop]')]).length===2})()",
      );
      await wait(
        window,
        "[...document.querySelectorAll('[data-testid=agent-activity-block] button')].some(item=>/停止全部|Stop all/.test(item.textContent??''))",
      );
      await window.webContents.executeJavaScript(
        "[...document.querySelectorAll('[data-testid=agent-activity-block] button')].find(item=>/停止全部|Stop all/.test(item.textContent??''))?.click()",
      );
      await wait(
        window,
        "[...document.querySelectorAll('[data-testid=agent-activity-stop]')].length===0",
      );
      await send(window, "DESKTOP_FAIL");
      await wait(
        window,
        "[...document.querySelectorAll('[data-testid=agent-activity-block]')].some(item=>/失败|Failed/.test(item.textContent??''))",
      );
      await reload(window);
      await wait(
        window,
        "[...document.querySelectorAll('[data-testid=agent-activity-block]')].some(item=>/失败|Failed/.test(item.textContent??''))",
      );
      automatic = false;
      await send(window, "DESKTOP_WRITE");
      await wait(window, allow);
      await window.webContents.executeJavaScript(allow + ".click()");
      await wait(
        window,
        "document.body.textContent.includes('desktop-child-write.txt')",
      );
      const written = join(
        options.root,
        "workspace",
        "desktop-child-write.txt",
      );
      await access(written).then(
        () => {
          throw new Error("Child wrote before its original approval");
        },
        (error) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      await wait(window, allow);
      await window.webContents.executeJavaScript(allow + ".click()");
      let content: string | undefined;
      for (let count = 0; count < 100; count++) {
        content = await readFile(written, "utf8").catch(() => undefined);
        if (content) break;
        await new Promise((done) => setTimeout(done, 100));
      }
      if (content !== "Approved desktop child")
        throw new Error("Native child did not execute after approval");
      const review = await window.webContents.executeJavaScript(
        `window.bosagent.review({action:'turnDiff',sessionId:${JSON.stringify(sessionId)}})`,
      );
      if (
        review.kind !== "turn" ||
        !review.files.some(
          (file: { path: string }) => file.path === "desktop-child-write.txt",
        )
      )
        throw new Error(
          "Native child write was not captured by the original turn checkpoint",
        );
      await wait(
        window,
        "[...document.querySelectorAll('button')].some(item=>/发送指令|Send instruction/.test(item.getAttribute('aria-label')??''))",
      );
      await send(window, "DESKTOP_WRITE_HOLD");
      await wait(window, allow);
      await window.webContents.executeJavaScript(allow + ".click()");
      await wait(
        window,
        "document.body.textContent.includes('desktop-child-denied.txt')",
      );
      await window.webContents.executeJavaScript(
        `(()=>{${expandActivity}; [...document.querySelectorAll('[data-testid=agent-activity-block] [data-testid=agent-activity-detail] button')].at(-1)?.click()})()`,
      );
      await wait(window, waitForActivityDetails);
      await window.webContents.executeJavaScript(
        `(()=>{${expandActivity}; ${stopVisibleTasks}})()`,
      );
      await wait(
        window,
        "[...document.querySelectorAll('[data-testid=agent-activity-stop]')].length===0",
      );
      await access(
        join(options.root, "workspace", "desktop-child-denied.txt"),
      ).then(
        () => {
          throw new Error("Stop approved the pending child write");
        },
        (error) => {
          if (error.code !== "ENOENT") throw error;
        },
      );
      automatic = true;
      await send(window, "DESKTOP_HOLD");
      await wait(window, waitForActivityDetails);
      const paths = await createOmpDataPaths(options.root);
      const stateFile = join(paths.hostRoot, "subagents.json");
      await rm(stateFile);
      await mkdir(stateFile);
      await window.webContents.executeJavaScript(
        `${expandActivity}; ${stopVisibleTasks}`,
      );
      await wait(
        window,
        "[...document.querySelectorAll('[data-testid=agent-activity-stop]')].length===0",
      );
    } finally {
      clearInterval(approvals);
    }
    process.stdout.write(
      "BOSAGENT_SUBAGENT_SMOKE_OK original-controls=cards,agent-details,timeline,approval,child-approval,checkpoint,stop-pending-child,stop-one,stop-all,failure,reload,storage-failure native=OMP-18.4.3 model=local-fixture cloud=unverified\n",
    );
    status = 0;
  } catch (error) {
    process.stderr.write(
      `BOSAGENT_SUBAGENT_SMOKE_FAIL ${error instanceof Error ? error.message : "Unknown failure"}\n`,
    );
    const page = await window.webContents
      .executeJavaScript("document.body.innerText")
      .catch(() => "unavailable");
    process.stderr.write(
      String(page).replaceAll(options.root, "[fixture]").slice(-4000) + "\n",
    );
  } finally {
    await options.shutdown();
    fixture?.closeAllConnections();
    await new Promise<void>((done) =>
      fixture ? fixture.close(() => done()) : done(),
    );
    app.exit(status);
  }
}
