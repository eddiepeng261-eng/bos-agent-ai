import { BrowserWindow, nativeImage } from "electron";
import { randomUUID } from "node:crypto";

type ImagePreview = { width: number; height: number; thumbnail: Buffer };

/** Decode authorized bytes, never a path. Keep the original format and bytes for SDK upload. */
export async function resourceImagePreview(
  bytes: Buffer,
  mime: string,
): Promise<ImagePreview> {
  const native = nativeImage.createFromBuffer(bytes);
  if (!native.isEmpty()) {
    const { width, height } = native.getSize();
    return {
      width,
      height,
      thumbnail: native.resize({ width: Math.min(width, 500) }).toPNG(),
    };
  }

  // Chromium supports WebP even when nativeImage cannot decode that same image.
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      backgroundThrottling: false,
      partition: `resource-image-decoder-${randomUUID()}`,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const failure = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("image_decode_timeout")), 30000);
    window.webContents.once("render-process-gone", () =>
      reject(new Error("image_decode_failed")),
    );
    window.once("closed", () => reject(new Error("image_decode_failed")));
  });
  try {
    await Promise.race([
      window.loadURL(
        'data:text/html,<meta http-equiv="Content-Security-Policy" content="default-src %27none%27; img-src data:; script-src %27unsafe-inline%27"><body></body>',
      ),
      failure,
    ]);
    const source = `data:${mime};base64,${bytes.toString("base64")}`;
    const result = await Promise.race([
      window.webContents.executeJavaScript(`new Promise((resolve,reject)=>{
      const image=new Image();
      image.onerror=()=>reject(new Error('image_decode_failed'));
      image.onload=()=>{try{
        const width=image.naturalWidth,height=image.naturalHeight;
        if(!width||!height)throw new Error('image_decode_failed');
        const canvas=document.createElement('canvas');canvas.width=Math.min(width,500);
        canvas.height=Math.max(1,Math.round(height*canvas.width/width));
        canvas.getContext('2d').drawImage(image,0,0,canvas.width,canvas.height);
        resolve({width,height,thumbnail:canvas.toDataURL('image/png')});
      }catch(error){reject(error)}};image.src=${JSON.stringify(source)};
    })`),
      failure,
    ]);
    if (
      !result ||
      !Number.isSafeInteger(result.width) ||
      result.width < 1 ||
      !Number.isSafeInteger(result.height) ||
      result.height < 1 ||
      typeof result.thumbnail !== "string" ||
      !result.thumbnail.startsWith("data:image/png;base64,")
    )
      throw new Error("image_decode_failed");
    const thumbnail = Buffer.from(
      result.thumbnail.slice("data:image/png;base64,".length),
      "base64",
    );
    if (nativeImage.createFromBuffer(thumbnail).isEmpty())
      throw new Error("image_decode_failed");
    return { width: result.width, height: result.height, thumbnail };
  } catch (error) {
    if (error instanceof Error && error.message === "image_decode_timeout")
      throw error;
    throw new Error("image_decode_failed", { cause: error });
  } finally {
    clearTimeout(timer);
    if (!window.isDestroyed()) window.destroy();
  }
}
