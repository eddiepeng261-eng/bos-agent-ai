import {
  isHtmlPreview,
  isOfficeDocument,
  type HtmlFileOpen,
} from "../../shared/html-preview";
import { WorkWebOpenTarget, workFileDestination } from "./work-file-opening";
import { formatFileSize } from "../../shared/file-size";
import { useContext, useEffect, useId, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Button, Dropdown, Tooltip } from "@heroui/react";
import { btnSmall, btnTertiary } from "../ui";
import { CubeIcon } from "../ui/CubeIcon";
import { FileTypeIcon } from "../ui/FileTypeIcon";
import type { SdkMedia } from "../../shared/sdk-media";
import { officePreviewFormat, type FileResource } from "../../shared/workspace-files";
import type { WorkOutput } from "./work-output-model";
import { fileQueryOptions } from "../files/queries";
import { fileErrorMessage } from "../files/errors";
import { desktopApi } from "../desktop-api";
import { WorkOutputPermission } from "./WorkOutputScope";
import { WorkOutputPreview } from "./WorkOutputPreview";

function OutputCard({
  file,
  resource,
  permissionKey,
  reviewPdf,
  openDeliveredCopy,
  onOpenFile,
}: {
  file: WorkOutput;
  resource: FileResource;
  permissionKey: string;
  onOpenFile?: (path: string, mode?: HtmlFileOpen) => void;
  reviewPdf?: string;
  openDeliveredCopy?: () => void;
}) {
  const { t } = useTranslation();
  const target = useContext(WorkWebOpenTarget);
  const html = isHtmlPreview(file.path);
  const office = isOfficeDocument(file.path);
  const primaryPath = reviewPdf ?? file.path;
  const destination = workFileDestination(primaryPath, target);
  const openLabel = /\.pdf$/i.test(primaryPath)
    ? "workOutput.previewPdf"
    : destination === "external"
      ? "workOutput.htmlExternal"
      : destination === "document"
        ? "workOutput.officeOpen"
        : destination === "preview" || officePreviewFormat(primaryPath)
          ? "fileWorkbench.preview"
          : "workOutput.openShort";
  const openHint = destination === "preview"
    ? "workOutput.htmlRight"
    : openLabel === "workOutput.openShort"
      ? "workOutput.open"
      : openLabel;
  const card = useRef<HTMLLIElement>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const element = card.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setVisible(true);
        } else {
          element
            .querySelectorAll<HTMLMediaElement>("audio, video")
            .forEach((media) => media.pause());
        }
      },
      { threshold: 0 },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const options = fileQueryOptions(
    { resource, action: "read", path: file.path },
    permissionKey,
  );
  const query = useQuery({
    ...options,
    enabled: options.enabled && visible && !html && !office,
    refetchOnWindowFocus: false,
  });
  const [revealError, setRevealError] = useState(false);
  const [revealing, setRevealing] = useState(false);
  const [openError, setOpenError] = useState(false);
  const [opening, setOpening] = useState(false);
  const content = query.data?.kind === "content" ? query.data.content : null;
  async function reveal() {
    if (!resource.sessionId || revealing) return;
    setRevealing(true);
    setRevealError(false);
    try {
      await desktopApi().review({
        action: "revealFile",
        sessionId: resource.sessionId,
        path: file.path,
      });
    } catch {
      setRevealError(true);
    } finally {
      setRevealing(false);
    }
  }
  async function openExternal() {
    if (!resource.sessionId || opening) return;
    setOpening(true);
    setOpenError(false);
    try {
      await desktopApi().review({
        action: "openFile",
        sessionId: resource.sessionId,
        path: file.path,
      });
    } catch {
      setOpenError(true);
    } finally {
      setOpening(false);
    }
  }
  return (
    <li
      ref={card}
      className="work-output-card"
      data-output-kind={content?.type ?? (query.isPending ? "loading" : "unavailable")}
    >
      <header>
        <div className="work-output-icon" aria-hidden="true">
          <FileTypeIcon name={file.name} size={24} monochrome />
        </div>
        <div>
          <strong title={file.path}>{file.name}</strong>
          <Tooltip delay={300}>
            <Tooltip.Trigger<"span">
              render={(props) => <span {...props} />}
              role={undefined}
              tabIndex={0}
              className="work-output-metadata"
            >
              {formatFileSize(file.size)}
            </Tooltip.Trigger>
            <Tooltip.Content placement="top">
              <div>{file.path}</div>
              <div>{t("workOutput.registeredSize")}</div>
              <div>{t("workOutput.current")}</div>
            </Tooltip.Content>
          </Tooltip>
        </div>
      </header>
      <div className="work-output-body">
        {html || office ? null : query.isError ? (
          <p className="work-output-notice" role="status">
            {t("workOutput.failed")}
            <br />
            {fileErrorMessage(query.error.message, t)}
          </p>
        ) : query.isPending || (query.isFetching && !content) ? (
          <p className="work-output-loading" role="status">
            {t("workOutput.loading")}
          </p>
        ) : !content ? (
          <p className="work-output-notice" role="status">
            {t("workOutput.unavailable")}
          </p>
        ) : (
          <WorkOutputPreview
            key={`${file.sha256}:${query.dataUpdatedAt}`}
            compactDocument
            content={content}
            hash={file.sha256}
            name={file.name}
            onRetry={() => void query.refetch()}
          />
        )}
      </div>
      <footer>
        <div className="work-output-split">
          {onOpenFile && (
            <Tooltip delay={300}>
              <Button
                variant="outline"
                size="sm"
                className={btnSmall}
                onPress={() => onOpenFile(primaryPath)}
              >
                {t(openLabel)}
              </Button>
              <Tooltip.Content placement="top">{t(openHint)}</Tooltip.Content>
            </Tooltip>
          )}
          {resource.sessionId && (
            <Dropdown>
              <Dropdown.Trigger
                className={btnSmall}
                aria-label={t("workOutput.moreActions")}
                isDisabled={revealing || opening}
              >
                <CubeIcon name="chevron-down" size={16} />
              </Dropdown.Trigger>
              <Dropdown.Popover
                placement="bottom end"
                className="work-output-menu"
              >
                <Dropdown.Menu aria-label={t("workOutput.moreActions")}>
                  {html && onOpenFile ? (
                    <>
                      {destination === "external" ? (
                        <Dropdown.Item
                          id="preview-right"
                          onAction={() => onOpenFile(file.path, "preview")}
                        >
                          {t("workOutput.htmlRight")}
                        </Dropdown.Item>
                      ) : (
                        <Dropdown.Item
                          id="external-browser"
                          onAction={() => onOpenFile(file.path, "external")}
                        >
                          {t("workOutput.htmlExternal")}
                        </Dropdown.Item>
                      )}
                      <Dropdown.Item
                        id="view-source"
                        onAction={() => onOpenFile(file.path, "source")}
                      >
                        {t("fileWorkbench.source")}
                      </Dropdown.Item>
                    </>
                  ) : onOpenFile && destination === "document" ? null : (
                    <Dropdown.Item
                      id="external"
                      onAction={() =>
                        office && onOpenFile
                          ? onOpenFile(file.path, "external")
                          : void openExternal()
                      }
                    >
                      {t(
                        office
                          ? "workOutput.officeOpen"
                          : "workOutput.openExternal",
                      )}
                    </Dropdown.Item>
                  )}
                  {openDeliveredCopy && (
                    <Dropdown.Item
                      id="delivered-copy"
                      onAction={openDeliveredCopy}
                    >
                      {t("workOutput.deliveredCopy")}
                    </Dropdown.Item>
                  )}
                  <Dropdown.Item
                    id="reveal"
                    textValue={t("workOutput.reveal")}
                    onAction={() => void reveal()}
                  >
                    {t("workOutput.reveal")}
                  </Dropdown.Item>
                </Dropdown.Menu>
              </Dropdown.Popover>
            </Dropdown>
          )}
        </div>
        {query.isError && (
          <button
            className={`${btnSmall} ${btnTertiary}`}
            disabled={query.isFetching}
            onClick={() => void query.refetch()}
          >
            {t("workOutput.retry")}
          </button>
        )}
      </footer>
      {openError && (
        <p className="work-output-notice" role="alert">
          {t("workOutput.openFailed")}
        </p>
      )}
      {revealError && (
        <p className="work-output-notice" role="alert">
          {t("workOutput.revealFailed")}
        </p>
      )}
    </li>
  );
}
export function WorkOutputs({
  files,
  resource,
  onOpenFile,
  deliveredCopies,
  onOpenDeliveredCopy,
}: {
  files: readonly WorkOutput[];
  resource?: FileResource | null;
  onOpenFile?: (path: string, mode?: HtmlFileOpen) => void;
  deliveredCopies?: ReadonlyMap<WorkOutput, SdkMedia>;
  onOpenDeliveredCopy?: (media: SdkMedia) => void;
}) {
  const { t } = useTranslation();
  const permissionKey = useContext(WorkOutputPermission);
  const headingId = useId();
  if (!files.length) return null;
  const pdfPaths = new Map(
    files
      .filter(({ path }) => /\.pdf$/i.test(path))
      .map(({ path }) => [path.slice(0, -4), path]),
  );
  return (
    <section className="work-outputs" aria-labelledby={headingId}>
      <h3 id={headingId} className="work-output-caption">
        {t("workOutput.results")}
        {files.length > 1 && <span>{files.length}</span>}
      </h3>
      {!resource?.hasWorkspace || permissionKey === null ? (
        <p className="work-output-notice">
          {t(
            !resource?.hasWorkspace
              ? "workOutput.unbound"
              : "workOutput.permissionLoading",
          )}
        </p>
      ) : (
        <ul
          className="work-output-grid"
          data-images={
            files.every((file) => /\.(png|jpe?g|webp|gif)$/i.test(file.name)) ||
            undefined
          }
        >
          {files.map((file) => {
            const delivered = deliveredCopies?.get(file);
            return (
              <OutputCard
                key={JSON.stringify([
                  resource,
                  permissionKey,
                  file.path,
                  file.sha256,
                ])}
                file={file}
                reviewPdf={
                  isOfficeDocument(file.path)
                    ? pdfPaths.get(file.path.replace(/\.[^.]+$/, ""))
                    : undefined
                }
                resource={resource}
                permissionKey={permissionKey}
                onOpenFile={onOpenFile}
                openDeliveredCopy={
                  delivered && onOpenDeliveredCopy
                    ? () => onOpenDeliveredCopy(delivered)
                    : undefined
                }
              />
            );
          })}
        </ul>
      )}
    </section>
  );
}
