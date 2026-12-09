import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { CubeIcon } from "../ui/CubeIcon";
import { toast } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { useMenuBounds } from "../ui/useMenuBounds";
import { desktopApi } from "../desktop-api";
import type { GeneratedImagePreviewRequest } from "../../shared/generated-image";

function imagePng(image: HTMLImageElement): Promise<Blob> {
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context || !canvas.width || !canvas.height) {
    throw new Error("Image is unavailable");
  }
  context.drawImage(image, 0, 0);
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) resolve(blob);
      else reject(new Error("Image encoding failed"));
    }, "image/png");
  });
}

async function originalImagePng(loadOriginal: () => Promise<string>) {
  const image = new Image();
  image.src = await loadOriginal();
  await image.decode();
  return imagePng(image);
}

export function GeneratedImageContextMenu({
  children,
  request,
}: {
  children: ReactNode;
  request: GeneratedImagePreviewRequest;
}) {
  return (
    <ImageContextMenu download={() => desktopApi().downloadGeneratedImage(request)}>
      {children}
    </ImageContextMenu>
  );
}

export function ImageContextMenu({
  children,
  loadOriginal,
  download,
}: {
  children: ReactNode;
  loadOriginal?: () => Promise<string>;
  download: () => Promise<{ saved?: boolean }>;
}) {
  const { t } = useTranslation();
  const menuRef = useRef<HTMLDivElement>(null);
  const busy = useRef(false);
  const [menu, setMenu] = useState<{
    image: HTMLImageElement;
    portal: Element;
    top: number;
    left: number;
  } | null>(null);
  useEffect(() => {
    if (!menu) return;
    const close = (event: MouseEvent) => {
      if (!menuRef.current?.contains(event.target as Node)) setMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setMenu(null);
    };
    const dismiss = () => setMenu(null);
    window.addEventListener("mousedown", close);
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("blur", dismiss);
    window.addEventListener("scroll", dismiss, true);
    return () => {
      window.removeEventListener("mousedown", close);
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("blur", dismiss);
      window.removeEventListener("scroll", dismiss, true);
    };
  }, [menu]);
  useMenuBounds(menuRef, menu !== null);
  return (
    <div
      className="contents"
      onContextMenu={(event) => {
        if (!(event.target instanceof Element)) return;
        const dialog = event.target.closest('[role="dialog"]');
        const image = event.target instanceof HTMLImageElement
          ? event.target
          : dialog ? null : event.currentTarget.querySelector("img");
        if (!image?.complete || !image.naturalWidth) return;
        event.preventDefault();
        event.stopPropagation();
        if (busy.current) return;
        setMenu({
          image,
          portal: dialog ?? document.body,
          left: event.clientX,
          top: event.clientY,
        });
      }}
    >
      {children}
      {menu &&
        createPortal(
          <div
            ref={menuRef}
            className="bos-context-menu fixed z-[240] min-w-[176px]"
            role="menu"
            aria-label={t("message.generatedImagesAria")}
            data-testid="generated-image-context-menu"
            style={{ left: menu.left, top: menu.top }}
            onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => {
              event.preventDefault();
              event.stopPropagation();
            }}
          >
            <button
              ref={(button) => button?.focus({ preventScroll: true })}
              type="button"
              role="menuitem"
              className="bos-context-menu-item"
              onClick={() => {
                if (busy.current) return;
                const image = menu.image;
                setMenu(null);
                busy.current = true;
                void (async () => {
                  try {
                    // Start the clipboard write during the click, even if the original loads asynchronously.
                    const png = loadOriginal ? originalImagePng(loadOriginal) : imagePng(image);
                    await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
                    toast.success(t("message.copied"));
                  } catch {
                    toast.danger(t("message.generatedImageCopyFailed"));
                  } finally {
                    busy.current = false;
                  }
                })();
              }}
            >
              <span className="bos-context-menu-icon">
                <CubeIcon name="copy" size={14} aria-hidden="true" />
              </span>
              {t("message.generatedImageCopy")}
            </button>
            <button
              type="button"
              role="menuitem"
              className="bos-context-menu-item"
              onClick={() => {
                if (busy.current) return;
                setMenu(null);
                busy.current = true;
                void (async () => {
                  try {
                    const result = await download();
                    if (!result.saved) throw new Error("Image was not saved");
                    toast.success(t("message.generatedImageDownloaded"));
                  } catch {
                    toast.danger(t("message.generatedImageDownloadFailed"));
                  } finally {
                    busy.current = false;
                  }
                })();
              }}
            >
              <span className="bos-context-menu-icon">
                <CubeIcon name="download" size={14} aria-hidden="true" />
              </span>
              {t("message.generatedImageDownload")}
            </button>
          </div>,
          menu.portal,
        )}
    </div>
  );
}
