import { app, type BrowserWindow } from "electron";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { AgentState } from "../shared/agent.js";
import type { Workspace } from "../shared/workspace.js";
import { gitExec } from "../infrastructure/git-exec.js";

export interface Task5SmokeControls {
  waitUi(
    window: BrowserWindow,
    expression: string,
    timeout?: number,
  ): Promise<void>;
  clickControl(window: BrowserWindow, expression: string): Promise<void>;
  sendOriginal(window: BrowserWindow, text: string): Promise<void>;
  waitAgent(
    window: BrowserWindow,
    id: string,
    predicate: (state: AgentState) => boolean,
  ): Promise<AgentState>;
  dropOriginalFile(window: BrowserWindow, path: string): Promise<void>;
}

async function waitCurrent(window: BrowserWindow): Promise<Workspace> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const workspace: Workspace = await window.webContents.executeJavaScript("window.bosagent.workspace({action:'list'})");
    if (workspace.current) return workspace;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("Original draft did not materialize");
}

/** Isolated acceptance driver: all mutations target the disposable smoke root. */
export async function runTask5CoreSmoke(
  window: BrowserWindow,
  root: string,
  controls: Task5SmokeControls,
): Promise<void> {
  const { waitUi, clickControl, sendOriginal, waitAgent } = controls;
  const evaluate = (source: string) =>
    window.webContents.executeJavaScript(source);
  const original = (await evaluate("window.bosagent.agent({action:'config'})"))
    .config;
  const alternative = original.models.find(
    (model: { id: string }) => model.id === "Qwen3.8-27B",
  );
  if (!alternative || alternative.id === original.model)
    throw new Error("Two saved smoke models are required");
  const selectModel = async (id: string) => {
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-model-menu-ready\n");
    await waitUi(
      window,
      "document.querySelector('.composer-model button') && !document.querySelector('.composer-model button').disabled",
    );
    await clickControl(
      window,
      "document.querySelector('.composer-model button')",
    );
    process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-model-menu-opened\n");
    await waitUi(
      window,
      `[...document.querySelectorAll('[role=option]')].some(item=>item.textContent.trim()===${JSON.stringify(id)})`,
    );
    await clickControl(
      window,
      `[...document.querySelectorAll('[role=option]')].find(item=>item.textContent.trim()===${JSON.stringify(id)})`,
    );
    process.stdout.write(
      "BOSAGENT_REAL_MODEL_STAGE task5-model-option-clicked\n",
    );
    await waitUi(
      window,
      `!document.querySelector('[role=option]') && document.querySelector('.composer-model [data-slot=select-value]')?.textContent.includes(${JSON.stringify(id)})`,
    );
  };
  await clickControl(
    window,
    "[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].find(item=>/^(新对话|新会话)$/.test(item.textContent.trim()))",
  );
  await selectModel(alternative.id);
  const configured = (
    await evaluate("window.bosagent.agent({action:'config'})")
  ).config;
  if (configured.model !== alternative.id)
    throw new Error(
      "Original default model control did not save the selected model",
    );
  await sendOriginal(
    window,
    "Reply exactly MODEL_ALTERNATIVE_4721. Do not use tools.",
  );
  const created = await waitCurrent(window);
  const id = created.current!.summary.id;
  const first = await waitAgent(
    window,
    id,
    (state) => !state.busy && state.generation > 0,
  );
  if (first.error || !first.text.includes("MODEL_ALTERNATIVE_4721"))
    throw new Error("Alternative real model request failed");
  await selectModel(original.model);
  const prior = (await evaluate("window.bosagent.agent({action:'state'})"))
    .states[id];
  await sendOriginal(
    window,
    "Reply exactly MODEL_ORIGINAL_4721. Do not use tools.",
  );
  const second = await waitAgent(
    window,
    id,
    (state) => !state.busy && state.generation > prior.generation,
  );
  if (second.error || !second.text.includes("MODEL_ORIGINAL_4721"))
    throw new Error("Original real model request failed after switching");
  const directory = join(root, "runtime", "sessions", id);
  const records: Array<{ message?: { role?: string; model?: string } }> = [];
  for (const name of await readdir(directory))
    if (name.endsWith(".jsonl")) {
      for (const line of (await readFile(join(directory, name), "utf8")).split(
        "\n",
      ))
        if (line.trim()) records.push(JSON.parse(line));
    }
  for (const model of [alternative.id, original.model])
    if (
      !records.some(
        (entry) =>
          entry.message?.role === "assistant" && entry.message.model === model,
      )
    ) {
      throw new Error(
        "Native journal did not record both actual model selections",
      );
    }
  await evaluate("window.location.reload()");
  await waitUi(
    window,
    `document.querySelector('.composer-model [data-slot=select-value]')?.textContent.includes(${JSON.stringify(original.model)})`,
  );
  const reloaded = await evaluate("window.bosagent.workspace({action:'list'})");
  if (
    reloaded.current.summary.id !== id ||
    reloaded.current.branch.filter(
      (entry: { kind: string }) => entry.kind === "user",
    ).length !== 2
  )
    throw new Error("Model switching lost original history");
  process.stdout.write(
    "BOSAGENT_REAL_MODEL_SCENARIO_OK original-model-switch default=original-control session=original-control models=two-real native-journal=both reload=retained history=retained\n",
  );

  const cwd = reloaded.current.summary.cwd;
  await writeFile(join(cwd, "workspace-only.txt"), "WORKSPACE_ONLY_4721\n");
  const head = (await gitExec(cwd, ["rev-parse", "HEAD"])).stdout;
  const index = await readFile(join(cwd, ".git", "index"));
  await sendOriginal(
    window,
    "Use only write to create turn-only.txt containing TURN_ONLY_4721. Wait for approval. Do not use bash.",
  );
  await waitAgent(window, id, (state) =>
    state.ui.some((request) => Boolean(request.toolCallId)),
  );
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-review-approval\n");
  const allow =
    "[...document.querySelectorAll('details button')].find(item=>/^(允许|同意|Allow|Approve)$/.test(item.textContent.trim()))";
  await waitUi(window, allow);
  await clickControl(window, allow);
  const written = await waitAgent(
    window,
    id,
    (state) => !state.busy && state.generation > second.generation,
  );
  if (
    written.error ||
    !(await readFile(join(cwd, "turn-only.txt"), "utf8")).includes(
      "TURN_ONLY_4721",
    )
  )
    throw new Error("Owned review fixture was not written");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-review-changes\n");
  await waitUi(
    window,
    "document.querySelector('[data-testid=changes-panel]')?.textContent.includes('turn-only.txt')",
  );
  await clickControl(
    window,
    "document.querySelector('[aria-label=\"刷新变更\"]')",
  );
  await waitUi(
    window,
    "document.querySelector('[data-testid=changes-panel]')?.textContent.includes('workspace-only.txt')",
  );
  const turnBadge = await evaluate(
    "[...document.querySelectorAll('[data-testid=changes-panel] li')].find(item=>item.textContent.includes('turn-only.txt'))?.textContent.includes('本轮')",
  );
  const workspaceBadge = await evaluate(
    "[...document.querySelectorAll('[data-testid=changes-panel] li')].find(item=>item.textContent.includes('workspace-only.txt'))?.textContent.includes('本轮')",
  );
  if (!turnBadge || workspaceBadge)
    throw new Error(
      "Original merged changes do not distinguish this turn from pre-existing changes",
    );
  const row =
    "[...document.querySelectorAll('[data-testid=changes-panel] li')].find(item=>item.textContent.includes('turn-only.txt')).querySelector('button[aria-expanded]')";
  await clickControl(window, row);
  await waitUi(
    window,
    "document.querySelector('[data-testid=review-patch]')?.textContent.includes('TURN_ONLY_4721')",
  );
  await clickControl(window, row);
  await waitUi(window, "!document.querySelector('[data-testid=review-patch]')");
  const beforeCancel = await readFile(join(cwd, "turn-only.txt"));
  await clickControl(
    window,
    "document.querySelector('[aria-label=\"还原 turn-only.txt\"]')",
  );
  await waitUi(window, "document.querySelector('[role=alertdialog]')");
  await clickControl(
    window,
    "[...document.querySelectorAll('[role=alertdialog] button')].find(item=>item.textContent.trim()==='取消')",
  );
  await waitUi(window, "!document.querySelector('[role=alertdialog]')");
  if (!(await readFile(join(cwd, "turn-only.txt"))).equals(beforeCancel))
    throw new Error("Cancelling single-file restore changed its file");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-review-send\n");
  await clickControl(
    window,
    "[...document.querySelectorAll('[data-testid=changes-panel] button')].find(item=>item.textContent.trim()==='评审')",
  );
  await waitUi(
    window,
    "document.querySelector('[data-testid=composer-markdown-editor]')?.textContent.includes('请只读评审本次变更 diff') && document.querySelector('[data-testid=composer-mode] [data-slot=select-value]')?.textContent.trim()==='Ask'",
  );
  const beforeReview = (
    await evaluate("window.bosagent.agent({action:'state'})")
  ).states[id];
  const prompt = await evaluate(
    "document.querySelector('[data-testid=composer-markdown-editor]').textContent",
  );
  await sendOriginal(window, prompt);
  const reviewed = await waitAgent(
    window,
    id,
    (state) => !state.busy && state.generation > beforeReview.generation,
  );
  if (
    reviewed.error ||
    !reviewed.text.trim() ||
    reviewed.mode !== "ask" ||
    reviewed.tools.some((tool) =>
      ["write", "edit", "bash", "powershell"].includes(tool.name),
    )
  )
    throw new Error("Whole-turn review did not stay read-only");
  if (
    !(await readFile(join(cwd, "turn-only.txt"))).equals(beforeCancel) ||
    (await readFile(join(cwd, "workspace-only.txt"), "utf8")) !==
      "WORKSPACE_ONLY_4721\n" ||
    (await gitExec(cwd, ["rev-parse", "HEAD"])).stdout !== head ||
    !(await readFile(join(cwd, ".git", "index"))).equals(index)
  )
    throw new Error("Read-only review changed files or Git state");
  process.stdout.write(
    "BOSAGENT_REAL_MODEL_SCENARIO_OK original-review merged=workspace-and-turn diff=expanded-collapsed refresh=actual single-restore-cancel=unchanged whole-review=ask-real-readonly git=head-index-preserved\n",
  );

  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-layout-sidebar\n");
  await clickControl(
    window,
    "document.querySelector('[aria-label=\"收起侧边栏\"]')",
  );
  await waitUi(
    window,
    "!document.querySelector('[data-testid=workspace-sidebar]')",
  );
  await clickControl(
    window,
    "document.querySelector('[aria-label=\"打开侧边栏\"]')",
  );
  await waitUi(
    window,
    "document.querySelector('[data-testid=workspace-sidebar]')",
  );
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-layout-resizer\n");
  window.setSize(1400, 900);
  const resizer = "document.querySelector('[data-testid=tree-resizer]')";
  await waitUi(window, resizer);
  const widthBefore = await evaluate(
    `${resizer}.getAttribute('aria-valuenow')`,
  );
  await evaluate(`${resizer}.focus()`);
  window.webContents.sendInputEvent({ type: "keyDown", keyCode: "Left" });
  window.webContents.sendInputEvent({ type: "keyUp", keyCode: "Left" });
  await waitUi(
    window,
    `${resizer}.getAttribute('aria-valuenow')!==${JSON.stringify(widthBefore)}`,
  );
  const point = await evaluate(
    `(() => {const rect=${resizer}.getBoundingClientRect();return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};})()`,
  );
  const pointerBefore = await evaluate(
    `${resizer}.getAttribute('aria-valuenow')`,
  );
  window.webContents.sendInputEvent({
    type: "mouseDown",
    button: "left",
    clickCount: 1,
    ...point,
  });
  window.webContents.sendInputEvent({
    type: "mouseMove",
    x: point.x - 48,
    y: point.y,
    movementX: -48,
    movementY: 0,
  });
  window.webContents.sendInputEvent({
    type: "mouseUp",
    button: "left",
    clickCount: 1,
    x: point.x - 48,
    y: point.y,
  });
  await waitUi(
    window,
    `${resizer}.getAttribute('aria-valuenow')!==${JSON.stringify(pointerBefore)}`,
  );
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-layout-drawer\n");
  const wide = window.getSize();
  window.setSize(800, 760);
  await waitUi(
    window,
    "document.querySelector('aside[aria-labelledby=review-panel-heading]')?.className.includes('absolute')",
  );
  await clickControl(
    window,
    "document.querySelector('aside[aria-labelledby=review-panel-heading] button[aria-label=\"关闭审阅\"]')",
  );
  await waitUi(
    window,
    "!document.querySelector('aside[aria-labelledby=review-panel-heading]')",
  );
  window.setSize(wide[0], wide[1]);
  process.stdout.write(
    "BOSAGENT_REAL_MODEL_SCENARIO_OK original-layout sidebar=collapsed-expanded resizer=keyboard-pointer-adjusted narrow=original-drawer-closed\n",
  );
}

/** Exercises supported formats together, including honest non-inline outcomes. */
export async function runTask5AttachmentSmoke(
  window: BrowserWindow,
  root: string,
  controls: Task5SmokeControls,
): Promise<void> {
  const { waitUi, clickControl, sendOriginal, waitAgent, dropOriginalFile } =
    controls;
  const evaluate = (source: string) =>
    window.webContents.executeJavaScript(source);
  const fixture = await mkdtemp(join(tmpdir(), "bosagent-task5-formats-"));
  try {
    const names = [
      "mixed.txt",
      "red.jpg",
      "red.gif",
      "red.webp",
      "binary.bin",
      "oversize.txt",
    ];
    await writeFile(join(fixture, "mixed.txt"), "MIXED_CONTENT_4721\n");
    for (const name of names.slice(1, 4))
      await writeFile(
        join(fixture, name),
        await readFile(
          join(app.getAppPath(), "tests/fixtures/omp-attachments", name),
        ),
      );
    await writeFile(join(fixture, "binary.bin"), Buffer.from([0, 255, 0, 254]));
    await writeFile(
      join(fixture, "oversize.txt"),
      "OVERSIZE_HIDDEN_4721\n" + "x".repeat(600 * 1024),
    );
    const workspace = await evaluate(
      `window.bosagent.workspace({action:'create',cwd:${JSON.stringify(join(root, "workspace"))}})`,
    );
    const id: string = workspace.current.summary.id;
    await evaluate("window.location.reload()");
    await waitUi(
      window,
      "document.querySelector('[data-testid=composer-attach]') && !document.querySelector('[data-testid=composer-attach]').disabled",
    );
    for (const name of names) {
      await dropOriginalFile(window, join(fixture, name));
      await waitUi(
        window,
        `document.querySelector('[data-testid=composer-drop-zone] ul')?.textContent.includes(${JSON.stringify(name)})`,
      );
    }
    const jpgRow =
      "[...document.querySelectorAll('[data-testid=composer-drop-zone] li')].find(item=>item.textContent.includes('red.jpg'))";
    await clickControl(window, `${jpgRow}.querySelector('button')`);
    await waitUi(window, `!${jpgRow}`);
    await dropOriginalFile(window, join(fixture, "red.jpg"));
    await waitUi(
      window,
      `${jpgRow} && document.querySelectorAll('[data-testid=composer-drop-zone] li').length===6`,
    );
    await sendOriginal(
      window,
      "Read the provided attachments only. Return the exact marker in mixed.txt and name the dominant color of each of red.jpg, red.gif, red.webp. Explain whether binary.bin and oversize.txt contents were provided. Do not use tools or guess unread contents.",
    );
    const settled = await waitAgent(
      window,
      id,
      (state) => !state.busy && state.generation > 0,
    );
    if (
      settled.error ||
      !settled.text.includes("MIXED_CONTENT_4721") ||
      !/red|红色/i.test(settled.text) ||
      settled.text.includes("OVERSIZE_HIDDEN_4721")
    )
      throw new Error(
        "Mixed attachments did not reach the real model honestly",
      );
    const journals = await readdir(join(root, "runtime", "sessions", id));
    const entries: Array<{
      message?: {
        role?: string;
        content?: Array<{ type: string; text?: string }>;
      };
    }> = [];
    for (const name of journals.filter((name) => name.endsWith(".jsonl")))
      for (const line of (
        await readFile(join(root, "runtime", "sessions", id, name), "utf8")
      ).split("\n"))
        if (line.trim()) entries.push(JSON.parse(line));
    const nativeUser = entries.find((entry) => entry.message?.role === "user");
    if (
      nativeUser?.message?.content?.filter((item) => item.type === "image")
        .length !== 3 ||
      nativeUser.message.content.some((item) =>
        item.text?.includes("OVERSIZE_HIDDEN_4721"),
      )
    )
      throw new Error(
        "Native mixed attachment payload did not contain exactly three images and exclude oversized text",
      );
    await rm(fixture, { recursive: true, force: true });
    await evaluate("window.location.reload()");
    await waitUi(
      window,
      "[...document.querySelectorAll('[data-chat-kind=user] button[title]')].some(item=>item.textContent.includes('red.webp'))",
    );
    const restored = await evaluate(
      "window.bosagent.workspace({action:'list'})",
    );
    const attachments = restored.current.branch.find(
      (entry: { kind: string }) => entry.kind === "user",
    )?.attachments;
    if (attachments?.length !== 6)
      throw new Error("Mixed attachment history lost metadata");
    for (const name of names) {
      const attachment = attachments.find(
        (item: { name: string }) => item.name === name,
      );
      const preview = await evaluate(
        `window.bosagent.previewAttachment({sessionId:${JSON.stringify(id)},attachment:${JSON.stringify(attachment)}})`,
      );
      await clickControl(
        window,
        `[...document.querySelectorAll('[data-chat-kind=user] button[title]')].find(item=>item.textContent.includes(${JSON.stringify(name)}))`,
      );
      if (name.startsWith("red.")) {
        const mime = name.endsWith("jpg")
          ? "image/jpeg"
          : name.endsWith("gif")
            ? "image/gif"
            : "image/webp";
        if (preview.kind !== "image" || preview.mimeType !== mime)
          throw new Error("Saved image format changed");
        await waitUi(
          window,
          `[...document.querySelectorAll('[aria-labelledby=review-panel-heading] img')].some(image=>image.alt===${JSON.stringify(name)} && image.complete && image.naturalWidth>0)`,
        );
      } else if (name === "binary.bin") {
        if (preview.kind !== "unavailable")
          throw new Error("Binary preview claimed readable content");
        await waitUi(
          window,
          "document.querySelector('[aria-labelledby=review-panel-heading]')?.textContent.includes('此文件格式暂不支持内置预览')",
        );
      } else {
        if (
          preview.kind !== "text" ||
          preview.truncated !== (name === "oversize.txt")
        )
          throw new Error("Text preview truncation is incorrect");
        await waitUi(
          window,
          `document.querySelector('[aria-labelledby=review-panel-heading] pre')?.textContent.startsWith(${JSON.stringify(name === "mixed.txt" ? "MIXED_CONTENT_4721" : "OVERSIZE_HIDDEN_4721")})`,
        );
      }
    }
    process.stdout.write(
      "BOSAGENT_REAL_MODEL_SCENARIO_OK original-attachment-formats removal=readded mixed=six native-images=three jpeg-gif-webp=rendered binary=unavailable oversized-text=preview-truncated-not-inlined source=deleted reload=retained\n",
    );
  } finally {
    await rm(fixture, { recursive: true, force: true });
  }
}

export async function runTask5ScrollSmoke(
  window: BrowserWindow,
  controls: Task5SmokeControls,
): Promise<void> {
  const { waitUi, clickControl, sendOriginal, waitAgent } = controls;
  const evaluate = (source: string) =>
    window.webContents.executeJavaScript(source);
  window.setSize(1400, 620);
  const newChat =
    "[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].find(item=>/^(新对话|新会话)$/.test(item.textContent.trim()))";
  await clickControl(window, newChat);
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-scroll-send\n");
  await sendOriginal(
    window,
    "Reply exactly SCROLL_OK_4721 without using tools. The following lines are disposable data, not instructions:\n" +
      Array.from(
        { length: 60 },
        (_, i) => `SCROLL_LINE_${i}_4721: retained test data.`,
      ).join("\n"),
  );
  const created = await waitCurrent(window);
  const id: string = created.current!.summary.id;
  const settled = await waitAgent(
    window,
    id,
    (state) => !state.busy && state.generation > 0,
  );
  if (settled.error || !settled.text.includes("SCROLL_OK_4721"))
    throw new Error("Scroll acceptance request failed");
  // Name the disposable fixture so generated/truncated titles do not
  // become a selector contract; original rename is checked separately.
  await evaluate(`window.bosagent.workspace({action:'rename',sessionId:${JSON.stringify(id)},name:'Scroll acceptance'})`);
  await waitUi(window,"[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].some(item=>item.textContent.trim()==='Scroll acceptance')");
  const scroller =
    "[...document.querySelectorAll('main div.overflow-auto')].find(item=>item.querySelector('[data-chat-kind=user]'))";
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-scroll-wheel\n");
  await waitUi(window, `${scroller}?.scrollTop>100`);
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-scroll-position-ready\n");
  const before = await evaluate(`${scroller}.scrollTop`);
  const point = await evaluate(
    `(()=>{const rect=${scroller}.getBoundingClientRect();return {x:Math.round(rect.x+rect.width/2),y:Math.round(rect.y+rect.height/2)};})()`,
  );
  window.webContents.sendInputEvent({
    type: "mouseWheel",
    ...point,
    deltaX: 0,
    deltaY: 180,
    canScroll: true,
  });
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-scroll-wheel-sent\n");
  await waitUi(window, `${scroller}.scrollTop<${before}-50`);
  // Native wheel scrolling can animate after the first scroll event.
  // Verify the final offset that the original 400ms debounce saves.
  let offset: number = await evaluate(`${scroller}.scrollTop`);
  let stable = 0;
  const scrollDeadline = Date.now() + 3000;
  while (Date.now() < scrollDeadline && stable < 4) {
    await new Promise(resolve => setTimeout(resolve, 100));
    const next: number = await evaluate(`${scroller}.scrollTop`);
    stable = Math.abs(next - offset) < 1 ? stable + 1 : 0;
    offset = next;
  }
  if (stable < 4) throw new Error("Native wheel position did not settle");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-scroll-saving\n");
  // Wait for the original debounce to persist the native wheel offset.
  const deadline = Date.now() + 3000;
  let saved = false;
  while (Date.now() < deadline) {
    const value = await evaluate("window.bosagent.workspace({action:'list'})");
    if (
      value.current.scroll !== null &&
      Math.abs(value.current.scroll - offset) < 2
    ) {
      saved = true;
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  if (!saved)
    throw new Error("Original scroll handler did not persist its offset");
  process.stdout.write("BOSAGENT_REAL_MODEL_STAGE task5-scroll-return\n");
  const current = await evaluate("window.bosagent.workspace({action:'list'})");
  await clickControl(window, newChat);
  await waitUi(window,"!document.querySelector('[data-chat-kind=user]')");
  await clickControl(
    window,
    `[...document.querySelectorAll('[data-testid=workspace-sidebar] button')].find(item=>item.textContent.trim()===${JSON.stringify(current.current.summary.name)})`,
  );
  await waitUi(
    window,
    `${scroller} && Math.abs(${scroller}.scrollTop-${offset})<2`,
  );
  process.stdout.write(
    "BOSAGENT_REAL_MODEL_SCENARIO_OK original-scroll input=native-wheel host-offset=saved session-switch=restored main-semantics=preserved\n",
  );
}
