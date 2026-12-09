/** One registered owner, with replaceable native sessions. Never retry an operation. */
export function restartableComputerController(create, invalidate) {
  let current = null;
  let closing = null;
  let ended = false;
  async function get(signal) {
    if (closing) await closing;
    signal?.throwIfAborted();
    if (ended) throw new Error("Computer session is closed");
    return (current ??= create());
  }
  function assertCurrent(controller, signal) {
    signal?.throwIfAborted();
    if (ended) throw new Error("Computer session is closed");
    if (controller !== current) throw new Error("Computer session reset; observe again before further actions");
  }
  function release() {
    if (closing) return closing;
    const previous = current;
    current = null;
    invalidate();
    // Invalidate before awaiting shutdown. Another caller must not use old refs.
    const operation = Promise.resolve()
      .then(() => previous?.close())
      .catch((error) => {
        ended = true;
        throw error;
      });
    closing = operation;
    void operation
      .finally(() => {
        if (closing === operation) closing = null;
      })
      .catch(() => {});
    return operation;
  }
  return {
    async capabilities(snapshot, signal) {
      signal?.throwIfAborted();
      const controller = await get(signal);
      assertCurrent(controller, signal);
      return controller.capabilities(snapshot, signal);
    },
    async run(code, timeout, snapshot, signal) {
      signal?.throwIfAborted();
      const controller = await get(signal);
      assertCurrent(controller, signal);
      try {
        return await controller.run(code, timeout, snapshot, signal);
      } catch (error) {
        // A timed-out native thread can strand every subsequent call behind it.
        // Retire only that worker; never replay input or retire a newer worker
        // because an older run's timeout arrived late.
        if (controller === current && error instanceof Error &&
            /^Computer code execution timed out after \d+ms(?:\nNote:|$)/.test(error.message)) {
          try { await release(); } catch { /* release fails closed; retain the original timeout */ }
        }
        throw error;
      }
    },
    reset() {
      if (ended) throw new Error("Computer session is closed");
      return release();
    },
    close() {
      ended = true;
      return release();
    },
  };
}

export function sanitizeCapabilities(details) {
  return {
    backend:
      typeof details.backend === "string" ? details.backend.slice(0, 80) : "",
    capture: typeof details.capture === "boolean" ? details.capture : details.capturePermission === "granted",
    input: typeof details.input === "boolean" ? details.input : details.inputPermission === "granted",
    ax: typeof details.ax === "boolean" ? details.ax : details.axPermission === "granted",
    backgroundWindowInput: details.backgroundWindowInput === true,
    takeover: details.takeover === true,
    capturePermission:
      typeof details.capturePermission === "string"
        ? details.capturePermission.slice(0, 80)
        : "",
    inputPermission:
      typeof details.inputPermission === "string"
        ? details.inputPermission.slice(0, 80)
        : "",
    axPermission:
      typeof details.axPermission === "string"
        ? details.axPermission.slice(0, 80)
        : "",
  };
}

/** TCC permission and native backend support are separate required facts. */
export function desktopCapabilityReady(value) {
  return !!value && value.capture === true && value.ax === true && value.input === true &&
    value.capturePermission === "granted" && value.axPermission === "granted" && value.inputPermission === "granted";
}
