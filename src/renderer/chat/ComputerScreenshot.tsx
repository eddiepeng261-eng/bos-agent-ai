import { useState } from "react";
import { useQuery, queryOptions } from "@tanstack/react-query";
import { Modal } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { CubeIcon } from "../ui/CubeIcon";
import { desktopApi } from "../desktop-api";
import type { ToolCardView } from "../../shared/agent";

export function ComputerScreenshots({
  tools,
}: {
  tools: readonly ToolCardView[];
}) {
  const images = new Map<string, { sessionId: string; artifactId: string }>();
  for (const tool of tools) {
    const { sessionId, artifactId } = tool.computerUse ?? {};
    if (sessionId && artifactId)
      images.set(`${sessionId}:${artifactId}`, { sessionId, artifactId });
  }
  return [...images.entries()].map(([key, image]) => (
    <ComputerScreenshot key={key} {...image} />
  ));
}

export function screenshotQueryOptions(sessionId: string, artifactId: string) {
  return queryOptions({
    queryKey: ["computer-screenshot", sessionId, artifactId] as const,
    queryFn: async ({ signal }) => {
      signal.throwIfAborted();
      const result = await desktopApi().computerUse({
        action: "previewArtifact",
        sessionId,
        artifactId,
      });
      signal.throwIfAborted();
      if (result.kind !== "artifact")
        throw new Error("Screenshot is unavailable");
      return result.preview;
    },
    networkMode: "always",
    retry: false,
    staleTime: 30_000,
    gcTime: 0,
  });
}

/** The persisted session artifact is the only image source, including history. */
export function ComputerScreenshot({
  sessionId,
  artifactId,
}: {
  sessionId: string;
  artifactId: string;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { data, isPending, isError } = useQuery(
    screenshotQueryOptions(sessionId, artifactId),
  );
  const label = t("computerUse.screenshotAlt");
  return (
    <figure className="my-3 min-w-0" data-testid="computer-screenshot">
      {isPending ? <p role="status">{t("attachment.loading")}</p> : null}
      {isError ? <p role="alert">{t("attachment.loadFailed")}</p> : null}
      {data ? (
        <>
          <button
            type="button"
            aria-label={label}
            onClick={() => setOpen(true)}
            className="block max-w-full cursor-zoom-in rounded-lg outline-offset-2"
          >
            <img
              src={data.dataUrl}
              alt={label}
              className="max-h-[200px] max-w-[200px] rounded-lg border border-border object-contain"
            />
          </button>
          <a
            href={data.dataUrl}
            download={`screenshot-${artifactId}.${data.mimeType === "image/jpeg" ? "jpg" : "png"}`}
            className="mt-1 inline-flex items-center gap-1 text-xs text-muted hover:text-foreground"
          >
            <CubeIcon name="download" size={13} aria-hidden="true" />
            {t("message.generatedImageSave")}
          </a>
          <Modal.Root isOpen={open} onOpenChange={setOpen}>
            <Modal.Backdrop isDismissable>
              <Modal.Container
                size="lg"
                className="attachment-preview-container"
              >
                <Modal.Dialog
                  className="attachment-preview-dialog"
                  aria-label={label}
                >
                  <Modal.Header className="attachment-preview-header">
                    <Modal.Heading className="sr-only">{label}</Modal.Heading>
                    <Modal.CloseTrigger
                      className="attachment-preview-close ml-auto"
                      aria-label={t("attachment.close")}
                    >
                      <CubeIcon name="xmark" size={17} />
                    </Modal.CloseTrigger>
                  </Modal.Header>
                  <Modal.Body className="attachment-preview-body">
                    <img
                      src={data.dataUrl}
                      alt={label}
                      className="attachment-preview-image"
                    />
                  </Modal.Body>
                </Modal.Dialog>
              </Modal.Container>
            </Modal.Backdrop>
          </Modal.Root>
        </>
      ) : null}
    </figure>
  );
}
