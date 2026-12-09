import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { writeAtomicFile } from "../../infrastructure/atomic-file";
import { ComputerUseError } from "../../shared/computer-use";
export const MAX_SCREENSHOT_BYTES = 1_500_000;
export const MAX_SCREENSHOTS_PER_TURN = 8;
export const MAX_SCREENSHOT_EDGE = 1280;
const uuid = z.string().uuid();
const metadataSchema = z
  .object({
    sessionId: uuid,
    runId: uuid,
    callId: z.string().min(1).max(300),
    mimeType: z.enum(["image/png", "image/jpeg"]),
    width: z.number().int().positive().max(MAX_SCREENSHOT_EDGE),
    height: z.number().int().positive().max(MAX_SCREENSHOT_EDGE),
  })
  .strict();
export function imageSize(
  bytes: Buffer,
  mimeType: "image/png" | "image/jpeg",
): { width: number; height: number } {
  if (
    mimeType === "image/png" &&
    bytes.length >= 33 &&
    bytes
      .subarray(0, 8)
      .equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) &&
    bytes.subarray(12, 16).toString() === "IHDR"
  )
    return { width: bytes.readUInt32BE(16), height: bytes.readUInt32BE(20) };
  if (mimeType === "image/jpeg" && bytes[0] === 255 && bytes[1] === 216) {
    let offset = 2;
    while (offset + 4 < bytes.length) {
      if (bytes[offset++] !== 255) break;
      const marker = bytes[offset++];
      if (marker === 255) {
        offset--;
        continue;
      }
      if (marker === 217 || marker === 218) break;
      const length = bytes.readUInt16BE(offset);
      if (length < 2 || offset + length > bytes.length) break;
      if (
        [
          192, 193, 194, 195, 197, 198, 199, 201, 202, 203, 205, 206, 207,
        ].includes(marker!) &&
        length >= 7
      )
        return {
          height: bytes.readUInt16BE(offset + 3),
          width: bytes.readUInt16BE(offset + 5),
        };
      offset += length;
    }
  }
  throw new ComputerUseError("ARTIFACT_LIMIT", "原生截图格式无效。");
}
export class BrowserArtifactStore {
  private runs = new Map<string, { runId: string; count: number }>();
  constructor(private root: string) {}
  beginRun(sessionId: string, runId: string) {
    uuid.parse(sessionId);
    uuid.parse(runId);
    this.runs.set(sessionId, { runId, count: 0 });
  }
  /** Keep the per-turn counter when the same run saves more than one image. */
  ensureRun(sessionId: string, runId: string) {
    if (this.runs.get(sessionId)?.runId !== runId) this.beginRun(sessionId, runId);
  }
  endRun(sessionId: string, runId: string) {
    if (this.runs.get(sessionId)?.runId === runId) this.runs.delete(sessionId);
  }
  save(
    sessionId: string,
    runId: string,
    callId: string,
    bytes: Uint8Array,
    mimeType: "image/png" | "image/jpeg",
  ): { artifactId: string; bytes: number } {
    uuid.parse(sessionId);
    uuid.parse(runId);
    const active = this.runs.get(sessionId);
    if (!active || active.runId !== runId)
      throw new ComputerUseError("CANCELLED", "截图不属于当前运行。");
    if (
      active.count >= MAX_SCREENSHOTS_PER_TURN ||
      !bytes.byteLength ||
      bytes.byteLength > MAX_SCREENSHOT_BYTES
    )
      throw new ComputerUseError(
        "ARTIFACT_LIMIT",
        "截图超出本回合数量或大小上限。",
      );
    const metadata = metadataSchema.parse({
      sessionId,
      runId,
      callId,
      mimeType,
      ...imageSize(Buffer.from(bytes), mimeType),
    });
    const artifactId = randomUUID(),
      path = join(
        this.root,
        sessionId,
        artifactId + (mimeType === "image/png" ? ".png" : ".jpg"),
      );
    try {
      writeAtomicFile(path, bytes);
      writeAtomicFile(
        join(this.root, sessionId, artifactId + ".json"),
        JSON.stringify(metadata),
      );
      active.count++;
    } catch (error) {
      rmSync(path, { force: true });
      throw error;
    }
    return { artifactId, bytes: bytes.byteLength };
  }
  read(
    sessionId: string,
    artifactId: string,
  ): ({ bytes: Buffer } & z.infer<typeof metadataSchema>) | null {
    if (
      !uuid.safeParse(sessionId).success ||
      !uuid.safeParse(artifactId).success
    )
      return null;
    try {
      const metadata = metadataSchema.parse(
        JSON.parse(
          readFileSync(
            join(this.root, sessionId, artifactId + ".json"),
            "utf8",
          ),
        ),
      );
      if (metadata.sessionId !== sessionId) return null;
      const bytes = readFileSync(
        join(
          this.root,
          sessionId,
          artifactId + (metadata.mimeType === "image/png" ? ".png" : ".jpg"),
        ),
      );
      if (bytes.length > MAX_SCREENSHOT_BYTES) return null;
      const size = imageSize(bytes, metadata.mimeType);
      if (size.width !== metadata.width || size.height !== metadata.height)
        return null;
      return { ...metadata, bytes };
    } catch {
      return null;
    }
  }
  forCall(
    sessionId: string,
    callId: string,
    turnId?: string,
    runId?: string,
  ): string | null {
    if (!uuid.safeParse(sessionId).success) return null;
    try {
      for (const file of readdirSync(join(this.root, sessionId))) {
        if (!file.endsWith(".json")) continue;
        const id = file.slice(0, -5);
        const artifact = this.read(sessionId, id);
        if (
          artifact &&
          (artifact.callId === callId ||
            (turnId &&
              (!runId || artifact.runId === runId) &&
              `tool:${createHash("sha256").update(turnId).update("\0").update(artifact.callId).digest("hex")}` ===
                callId))
        )
          return id;
      }
    } catch {}
    return null;
  }
  purgeSession(sessionId: string) {
    uuid.parse(sessionId);
    this.runs.delete(sessionId);
    rmSync(join(this.root, sessionId), { recursive: true, force: true });
  }
}
