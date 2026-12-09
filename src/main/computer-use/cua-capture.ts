import { CUA_LIMITS, type CuaComputerParams, type CuaImage, type CuaResult, type CuaValue } from "../../shared/cua-computer";
import { MAX_SCREENSHOT_BYTES, MAX_SCREENSHOT_EDGE, imageSize, type BrowserArtifactStore } from "./artifacts";
import { CuaDriverFault, cuaSessionLabel, type CuaDriverClient } from "./cua-driver";
import { parseObservation, parseScreenSize, type WindowEntry } from "./cua-catalog";
import type { CuaAppDirectory } from "./cua-app-directory";
import type { DesktopOwner } from "./desktop-host";
import type { DesktopPreviewHost } from "./cua-desktop-service";
import { failure } from "./cua-result";

export const PRIMARY_DISPLAY = "display_primary";

/** Owns screenshot encoding, artifacts and the preview's capture check. */
export class CuaCapture {
  private readonly savedCalls = new Map<string, string>();
  private display: { displayRef: string; width: number; height: number } | null = null;
  constructor(private readonly driver: CuaDriverClient, private readonly artifacts: BrowserArtifactStore, private readonly catalog: CuaAppDirectory) {}

  primaryDisplay(): { displayRef: string; width: number; height: number } | null { return this.display; }

  async listDisplays(owner: DesktopOwner, signal: AbortSignal): Promise<CuaValue | CuaResult> {
    const reply = await this.driver.invoke("get_screen_size", { session: cuaSessionLabel(owner.sessionId, owner.runId) }, signal);
    const size = parseScreenSize(reply.data);
    if (!size) return failure("UNSUPPORTED_OPERATION");
    this.display = { displayRef: PRIMARY_DISPLAY, ...size };
    return { kind: "displays", items: [{ displayRef: PRIMARY_DISPLAY, name: "Primary display", isPrimary: true }], truncated: false };
  }

  /** Reuse a verified observation; preview creation must not delay the Agent. */
  showObserved(owner: DesktopOwner, targetRef: string, host: DesktopPreviewHost | null): void {
    if (!host) return;
    const target = this.catalog.windows.get(targetRef);
    if (!target) return;
    const app = target.appName || (target.appRef ? this.catalog.apps.get(target.appRef)?.name : "") || "";
    const title = target.title.trim();
    const label = title && title.toLowerCase() !== app.toLowerCase()
      ? [app, title].filter(Boolean).join(" — ") : app || title;
    host.show(owner.sessionId, { targetRef, targetKind: "window", label: label.slice(0, 300) });
  }

  adoptToolImages(
    owner: DesktopOwner,
    callId: string,
    images: Array<{ mimeType: "image/png" | "image/jpeg" | "image/webp"; data: string }>,
  ): string | null {
    const key = `${owner.sessionId}:${callId}`;
    const existing = this.savedCalls.get(key);
    if (existing) return existing;
    for (const image of images) {
      if (image.mimeType === "image/webp") continue;
      const bytes = Buffer.from(image.data, "base64");
      if (!bytes.length || bytes.length > MAX_SCREENSHOT_BYTES) continue;
      let size: { width: number; height: number };
      try {
        size = imageSize(bytes, image.mimeType);
      } catch {
        continue;
      }
      const saved = this.save(owner, callId, {
        image: { mimeType: image.mimeType, data: image.data, ...size },
        bytes,
      });
      if (saved) return saved;
    }
    return null;
  }

  async preview(
    owner: DesktopOwner,
    input: Extract<CuaComputerParams, { action: "preview" }>,
    signal: AbortSignal,
    host: DesktopPreviewHost | null,
  ): Promise<CuaValue | CuaResult> {
    if (!host) return failure("UNSUPPORTED_OPERATION");
    if (input.mode === "finish") {
      host.finish(owner.sessionId);
      return { kind: "preview", mode: "finish", shown: false, previewId: null, label: "" };
    }
    if (!input.targetRef) return failure("INVALID_REQUEST");
    const target = this.catalog.windows.get(input.targetRef);
    if (!target) return failure("TARGET_CLOSED");
    // Most windows repeat the app name as their title; the label never doubles it.
    const appName =
      target.appName || (target.appRef ? this.catalog.apps.get(target.appRef)?.name : "") || "";
    const title = target.title.trim();
    const parts =
      title && title.toLowerCase() !== appName.toLowerCase()
        ? [appName, title].filter((part) => !!part)
        : [appName || title].filter((part) => !!part);
    const label = (input.label ?? (parts.length ? parts.join(" — ") : "")).slice(0, 300);
    // The first frame proves the target is still capturable before the user
    // sees a Tab that would only ever show an error.
    await this.probeCapture(owner, target, signal);
    const shown = host.show(owner.sessionId, {
      targetRef: input.targetRef,
      targetKind: "window",
      label,
    });
    if (!shown.ok)
      return {
        kind: "preview",
        mode: "show",
        shown: false,
        previewId: null,
        label,
        reason: shown.reason,
      };
    return {
      kind: "preview",
      mode: "show",
      shown: true,
      previewId: shown.state.id,
      label: shown.state.label,
    };
  }

  /** One cheap window capture; a failure here is a real preview error. */
  private async probeCapture(owner: DesktopOwner, target: WindowEntry, signal: AbortSignal): Promise<void> {
    const reply = await this.driver.invoke(
      "get_window_state",
      {
        session: `${cuaSessionLabel(owner.sessionId, owner.runId)}c`,
        pid: target.pid,
        window_id: target.windowId.toString(),
        include_screenshot: true,
        include_accessibility_tree: false,
        max_elements: 0,
        max_image_dimension: 720,
      },
      signal,
    );
    const parsed = parseObservation(reply.data, 0);
    // Do not open a Tab that could only ever show an error: the first frame
    // must prove the target is currently capturable with a valid frame.
    if (!reply.image || !parsed.frameValid || parsed.degraded || reply.degraded)
      throw new CuaDriverFault("CAPTURE_FAILED");
  }

  async screenshot(
    owner: DesktopOwner,
    callId: string,
    input: Extract<CuaComputerParams, { action: "screenshot" }>,
    signal: AbortSignal,
  ): Promise<CuaValue | CuaResult> {
    // A display-only capture uses its own session so agent element tokens stay valid.
    const captureSession = `${cuaSessionLabel(owner.sessionId, owner.runId)}c`;
    let reply;
    // `get_window_state` carries the Driver's own frame proof; `get_desktop_state`
    // has no such field in the pinned version, so only a window read can fail
    // on it. Bytes without that proof are never handed to the model.
    let frameValid = true;
    if (input.target.kind === "window") {
      const target = this.catalog.windows.get(input.target.targetRef);
      if (!target) return failure("TARGET_CLOSED");
      reply = await this.driver.invoke(
        "get_window_state",
        {
          session: captureSession,
          pid: target.pid,
          window_id: target.windowId.toString(),
          include_accessibility_tree: false,
          include_screenshot: true,
          max_elements: 0,
          max_image_dimension: CUA_LIMITS.imageEdge,
        },
        signal,
      );
      frameValid = parseObservation(reply.data, 0).frameValid;
    } else {
      const wanted = input.target.displayRef;
      // The Driver addresses only the portable primary desktop in this release.
      if (wanted && wanted !== PRIMARY_DISPLAY) return failure("UNSUPPORTED_OPERATION");
      reply = await this.driver.invoke(
        "get_desktop_state",
        { session: captureSession, max_image_dimension: CUA_LIMITS.imageEdge },
        signal,
      );
    }
    if (!reply.image || reply.degraded || !frameValid) return failure("CAPTURE_FAILED");
    const encoded = this.encode(reply.image);
    if (Math.max(encoded.width, encoded.height) > MAX_SCREENSHOT_EDGE)
      return failure("ARTIFACT_LIMIT");
    const artifactId = this.save(owner, callId, encoded);
    if (!artifactId) return failure("ARTIFACT_LIMIT");
    return { kind: "screenshot", image: encoded.image, artifactId };
  }

  encode(value: { base64: string; mimeType: "image/png" | "image/jpeg" }): {
    image: CuaImage;
    width: number;
    height: number;
  } {
    const bytes = Buffer.from(value.base64, "base64");
    const size = imageSize(bytes, value.mimeType);
    return {
      image: {
        mimeType: value.mimeType,
        data: value.base64,
        width: size.width,
        height: size.height,
      },
      ...size,
    };
  }

  private save(
    owner: DesktopOwner,
    callId: string,
    encoded: { image: CuaImage; bytes?: Buffer },
  ): string | null {
    const key = `${owner.sessionId}:${callId}`;
    const existing = this.savedCalls.get(key);
    if (existing) return existing;
    const bytes = encoded.bytes ?? Buffer.from(encoded.image.data, "base64");
    if (!bytes.length || bytes.length > MAX_SCREENSHOT_BYTES) return null;
    try {
      this.artifacts.ensureRun(owner.sessionId, owner.runId);
      const saved = this.artifacts.save(
        owner.sessionId,
        owner.runId,
        callId,
        bytes,
        encoded.image.mimeType,
      );
      this.savedCalls.set(key, saved.artifactId);
      return saved.artifactId;
    } catch {
      return null;
    }
  }

  trySave(owner: DesktopOwner, callId: string, encoded: { image: CuaImage }): boolean {
    return this.save(owner, callId, encoded) !== null;
  }
}
