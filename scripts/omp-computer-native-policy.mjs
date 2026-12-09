export function appKey(name) {
  const key = String(name ?? "").trim().toLocaleLowerCase();
  if (!key || key.length > 200) return null;
  return key;
}

const nativeGuards = new WeakMap();

const revisionOf = policy => policy ? `${policy.sessionId}:${policy.runId}:${policy.generation}` : "none";

/** A projection of native observations, never script-returned or guessed window identities. */
export function nativeComputerObservation(native, policy) {
  const state = nativeGuards.get(native);
  if (!state || observePolicyDenial(policy) || policy.authorized !== true || state.policyRevision !== revisionOf(policy)) return null;
  return {
    sessionId: policy.sessionId, runId: policy.runId, generation: policy.generation,
    windows: [...state.windows.values()].slice(0, 200).map(({ id, app, title, pid }) => ({
      id: String(id), app: String(app).slice(0, 200), title: String(title ?? "").slice(0, 300), pid,
    })),
    targetId: state.targetId,
  };
}

const WORKER_DENIAL = {
  unavailable: "电脑控制当前不可用（未启用、平台不支持或正在由用户控制）。",
  desktop: "不能对整个桌面截图或输入，请先用 computer.window(id) 选择具体窗口。",
  window: "窗口不在当前观察中，请先调用 computer.windows() 重新列出窗口。",
  input: "电脑输入已关闭（只读调用、用户接管、等待用户或任务已停止）。",
  ref: "辅助功能引用不属于已授权窗口的当前观察，请重新读取 ax() 或 find()。",
  focused: "不能读取当前焦点元素，请在具体窗口中使用 ax() 或 find()。",
};

function observePolicyDenial(policy) {
  return !policy?.enabled || !policy.acceptedPlatform || !policy.observeAllowed ? WORKER_DENIAL.unavailable : null;
}

function windowPolicyDenial(policy, window, input) {
  const unavailable = observePolicyDenial(policy);
  if (unavailable) return unavailable;
  const key = appKey(window?.app);
  if (!key || policy.authorized !== true)
    return "Computer Use 未授权或已关闭，请在应用设置中开启后重试。";
  if (input && (policy.readOnly || !policy.inputAllowed || ["user_control", "stopping", "waiting_user", "idle", "disconnected"].includes(policy.phase)))
    return WORKER_DENIAL.input;
  return null;
}

/**
 * Guard the actual native object used by ComputerWorkerCore. This runs in the
 * worker thread, immediately above the native addon, so run()/__omp_fn cannot
 * bypass the same checks applied to call().
 */
export function bindNativeComputerSession(native, policyForRun, platform = process.platform) {
  if (!native || typeof native !== "object" || typeof policyForRun !== "function")
    throw new Error("computer worker policy is unavailable");
  let state = nativeGuards.get(native);
  if (state) {
    state.policyForRun = policyForRun;
    return native;
  }
  state = { policyForRun, windows: new Map(), apps: [], refs: new Map(), policyRevision: "", targetId: null };
  nativeGuards.set(native, state);
  const original = {};
  for (const name of [
    "listDisplays", "listWindows", "capture", "captureRegion", "observe", "click", "moveMouse", "drag", "scroll", "typeText", "keyChord",
    "raiseWindow", "axSnapshot", "axQuery", "axElementAt", "axFocused", "axNode", "axAttributes", "axChildren",
    "axParent", "axPerform", "axSetValue", "axFocus", "axClick", "axType", "axKeyChord", "listApplications", "openApplication",
  ]) original[name] = native[name]?.bind(native);
  const deny = (message) => { throw new Error(message); };
  const getPolicy = () => {
    const policy = state.policyForRun();
    // readOnly flips per call; observations stay valid until the run or generation changes.
    const revision = revisionOf(policy);
    if (state.policyRevision && state.policyRevision !== revision) {
      state.windows.clear();
      state.apps = [];
      state.refs.clear();
      state.targetId = null;
    }
    state.policyRevision = revision;
    return policy;
  };
  const confirmObservation = revision => {
    // A late callback may still run under its old AsyncLocalStorage policy.
    // Reject it before getPolicy() could reset a newer observation to that policy.
    if (revision !== state.policyRevision) deny("电脑观察已过期，请重新观察目标。");
    const policy = getPolicy();
    if (revision !== state.policyRevision) deny("电脑观察已过期，请重新观察目标。");
    const denial = observePolicyDenial(policy);
    if (denial) deny(denial);
  };
  const rememberRefs = (windowId, value) => {
    const visit = (item) => {
      if (typeof item === "string") {
        for (const match of item.matchAll(/\[ref=([A-Za-z0-9_-]{1,32})\]/g))
          state.refs.set(match[1], windowId);
        return;
      }
      if (!item || typeof item !== "object") return;
      if (typeof item.ref === "string") state.refs.set(item.ref, windowId);
      for (const child of Array.isArray(item) ? item : Object.values(item)) visit(child);
    };
    visit(value);
  };
  const ownerForRef = (ref) => {
    const windowId = state.refs.get(String(ref));
    return windowId ? state.windows.get(windowId) : null;
  };
  const requireTarget = (target, input = false) => {
    if (target === "desktop") deny(WORKER_DENIAL.desktop);
    const policy = getPolicy();
    const window = state.windows.get(String(target));
    if (!window) deny(observePolicyDenial(policy) ?? WORKER_DENIAL.window);
    const denial = windowPolicyDenial(policy, window, input);
    if (denial) deny(denial);
    state.targetId = String(window.id);
    return window;
  };
  native.listDisplays = async (...args) => {
    const denial = observePolicyDenial(getPolicy());
    if (denial) deny(denial);
    return original.listDisplays(...args);
  };
  native.listWindows = async (...args) => {
    const denial = observePolicyDenial(getPolicy());
    if (denial) deny(denial);
    const revision = state.policyRevision;
    const result = await original.listWindows(...args);
    confirmObservation(revision);
    state.windows = new Map(result.map((window) => [String(window.id), { ...window }]));
    if (!state.windows.has(state.targetId)) state.targetId = null;
    for (const [ref, windowId] of state.refs) if (!state.windows.has(windowId)) state.refs.delete(ref);
    return result;
  };
  native.listApplications = async (...args) => {
    const policy = getPolicy();
    const denial = observePolicyDenial(policy);
    if (denial) deny(denial);
    if (policy.authorized !== true) deny("Computer Use 未授权或已关闭。");
    const revision = state.policyRevision;
    const result = await original.listApplications(...args);
    confirmObservation(revision);
    // Keep our own identity records: the script can mutate its returned data.
    state.apps = result.map(app => ({ ...app }));
    return result;
  };
  native.openApplication = async (selector, options) => {
    if (options != null && (typeof options !== "object" || Array.isArray(options) ||
        Object.keys(options).some(key => key !== "activate") ||
        (options.activate !== undefined && typeof options.activate !== "boolean")))
      deny("应用打开参数无效；仅支持 activate 布尔值。");
    const policy = getPolicy();
    const denial = observePolicyDenial(policy);
    if (denial) deny(denial);
    if (!state.apps.length) deny("请先调用 computer.apps.list() 发现应用，再使用返回的精确 id。");
    if (typeof selector !== "string" || !selector.trim()) deny("应用 id 无效。");
    const exact = state.apps.filter(app => app.id === selector || app.path === selector);
    const matches = exact.length ? exact : state.apps.filter(app => app.name.toLowerCase() === selector.toLowerCase());
    if (matches.length !== 1) deny("应用不在当前目录中或存在多个匹配，请用 computer.apps.list() 返回的精确 id。");
    const app = matches[0];
    const inputDenial = windowPolicyDenial(policy, { app: app.name }, true);
    if (inputDenial) deny(inputDenial);
    if (options?.activate === true && !policy.foregroundAllowed) deny("当前不能激活应用，请保持后台操作。");
    const revision = state.policyRevision;
    if (platform === "win32" && app.running) {
      // ShellExecute may start another instance instead of restoring one.
      // Never reopen a running Windows app whose exact window is unavailable.
      if (!Number.isInteger(app.pid) || app.pid <= 0) deny("无法验证正在运行应用的进程，请先恢复窗口并重新观察。");
      const candidates = (await native.listWindows()).filter(window => window.pid === app.pid);
      getPolicy();
      if (revision !== state.policyRevision) deny("应用目录已过期，请重新观察。");
      if (candidates.length !== 1)
        deny("已找到正在运行的应用，但窗口可能已最小化或存在多个窗口。请恢复目标窗口，再用 computer.windows() 选择精确 id；不会另开实例。");
      if (options?.activate === true) await native.raiseWindow(candidates[0].id);
      state.targetId = String(candidates[0].id);
      return { ...app, window: candidates[0] };
    }
    const result = await original.openApplication(app.path, options);
    if (revision !== state.policyRevision) deny("应用操作的控制代次已过期，请重新观察；不要重复打开应用。");
    getPolicy();
    if (revision !== state.policyRevision) deny("应用操作的控制代次已过期，请重新观察；不要重复打开应用。");
    // Only the actual returned window may be used; a missing window is not success.
    if (result.window) {
      if (!Number.isInteger(result.pid) || result.pid <= 0 || result.window.pid !== result.pid)
        deny("无法确认返回窗口所属的应用进程。请重新观察；不要重复启动应用。");
      state.windows.set(String(result.window.id), { ...result.window });
      state.targetId = String(result.window.id);
    }
    return result;
  };
  // Full-screen observation is separate from desktop input and window AX.
  // Resolve the default to one actual primary display, never the virtual desktop.
  native.capture = async (target, ...args) => {
    if (target !== "desktop" && !String(target).startsWith("display:")) {
      requireTarget(target);
    } else {
      const policy = getPolicy();
      const denial = observePolicyDenial(policy);
      if (denial) deny(denial);
      if (policy.authorized !== true) deny("Computer Use 未授权或已关闭。");
      const revision = state.policyRevision;
      const displays = await original.listDisplays();
      confirmObservation(revision);
      if (getPolicy().authorized !== true) deny("Computer Use 未授权或已关闭。");
      const selector = target === "desktop" ? null : String(target).slice(8);
      const matches = selector === null
        ? displays.filter(display => display.isPrimary === true)
        : displays.filter(display => display.id === selector);
      const display = matches.length === 1 ? matches[0] : selector === null && displays.length === 1 ? displays[0] : null;
      if (!display) deny("无法确定目标显示器，请读取 computer.displays() 并选择具体显示器。");
      target = `display:${display.id}`;
      state.targetId = null;
    }
    const revision = state.policyRevision;
    const result = await original.capture(target, ...args);
    confirmObservation(revision);
    if (getPolicy().authorized !== true) deny("Computer Use 授权已撤销。");
    return result;
  };
  for (const method of ["captureRegion", "observe"]) {
    native[method] = async (target, ...args) => {
      requireTarget(target);
      const revision = state.policyRevision;
      const result = await original[method](target, ...args);
      confirmObservation(revision);
      if (method === "observe") rememberRefs(target, result);
      return result;
    };
  }
  // Upstream added these APIs in 18.12.5. Keep them closed until their product
  // permission, cancellation and UI contracts are deliberately introduced.
  for (const method of ["menuItems", "menuSelect", "holdKeys", "holdMouse",
    "acquireControl", "bringToCurrentSpace", "axSelectText"]) {
    native[method] = async () => deny("本版本尚未开放此电脑控制接口。");
  }
  for (const method of ["click", "moveMouse", "drag", "scroll", "typeText", "keyChord"]) {
    native[method] = async (target, ...args) => {
      requireTarget(target, true);
      try {
        return await original[method](target, ...args);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (["typeText", "keyChord"].includes(method) && message.startsWith("InputFailed") && message.includes("frontmost key window"))
          throw new Error(`${message} 前台控制没有确认到目标窗口。请让用户手动输入，或让用户关闭该应用的其他窗口后重试；不要重复尝试。`);
        throw error;
      }
    };
  }
  native.raiseWindow = async (target, ...args) => {
    requireTarget(target, true);
    return original.raiseWindow(target, ...args);
  };
  for (const method of ["axSnapshot", "axQuery", "axElementAt"]) {
    native[method] = async (target, ...args) => {
      requireTarget(target);
      const revision = state.policyRevision;
      const result = await original[method](target, ...args);
      confirmObservation(revision);
      rememberRefs(target, result);
      return result;
    };
  }
  native.axFocused = async () => deny(WORKER_DENIAL.focused);
  for (const method of ["axNode", "axAttributes", "axChildren", "axParent", "axPerform", "axSetValue", "axType", "axKeyChord", "axFocus", "axClick"]) {
    native[method] = async (ref, ...args) => {
      const policy = getPolicy();
      const window = ownerForRef(ref);
      if (!window) deny(observePolicyDenial(policy) ?? WORKER_DENIAL.ref);
      requireTarget(window.id, ["axPerform", "axSetValue", "axType", "axKeyChord", "axFocus", "axClick"].includes(method));
      const revision = state.policyRevision;
      if (method === "axPerform" && args[1] != null) deny("本版本尚未开放原生菜单路径控制。");
      if (method === "axPerform" && args[0] === "AXPress") {
        try {
          const attributes = await original.axAttributes(ref);
          const names = Array.isArray(attributes)
            ? attributes.flatMap((item) => Array.isArray(item) && typeof item[0] === "string"
              ? [item[0]]
              : item && typeof item === "object" && typeof item.name === "string" ? [item.name] : [])
            : attributes && typeof attributes === "object" ? Object.keys(attributes) : [];
          if (names.some((name) => name === "AXDOMIdentifier" || name === "AXDOMClassList"))
            deny('网页元素不响应 press()。请改用 click()，例如 (await win.find({ role: "button", title: "…" }))[0].click()；没有辅助功能节点时，按最新截图做像素点击。');
        } catch (error) {
          if (error instanceof Error && error.message.startsWith("网页元素不响应 press()")) throw error;
          // Attribute reads are best-effort; preserve OMP's native error behavior.
        }
      }
      // AXPress may have awaited an attribute read. Recheck before sending input.
      confirmObservation(revision);
      requireTarget(window.id, ["axPerform", "axSetValue", "axType", "axKeyChord", "axFocus", "axClick"].includes(method));
      const result = await original[method](ref, ...args);
      confirmObservation(revision);
      rememberRefs(window.id, result);
      return result;
    };
  }
  return native;
}
