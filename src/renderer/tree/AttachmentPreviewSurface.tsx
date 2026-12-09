import { useState } from "react";
import type { AttachmentPreview } from "../../shared/attachments";
import {
  attachmentTargetKey,
  type AttachmentPreviewTarget,
} from "../chat/attachment-preview";
import { uniqueFileTargets } from "../files/conversation-files";
import { AttachmentPreviewPanel } from "./AttachmentPreviewPanel";
import { RightPanelTabBar } from "./RightPanelTabBar";

/** Chat and standalone file opens use the same tab strip and workbench as Work. */
export function AttachmentPreviewSurface({
  target,
  targets = [],
  load,
  onClose,
  onSaveCopy,
}: {
  target: AttachmentPreviewTarget;
  targets?: readonly AttachmentPreviewTarget[];
  load: (target: AttachmentPreviewTarget) => Promise<AttachmentPreview>;
  onClose(): void;
  onSaveCopy?: (target: AttachmentPreviewTarget) => Promise<unknown>;
}) {
  const [opened, setOpened] = useState<AttachmentPreviewTarget[]>([target]);
  const [active, setActive] = useState(target);
  const [request, setRequest] = useState(target);
  // Adopt an explicit new open during render, so no frame shows the prior selection.
  if (request !== target) {
    setRequest(target);
    setActive(target);
    setOpened((files) =>
      uniqueFileTargets([
        ...files.filter((file) => file.sessionId === target.sessionId),
        target,
      ]),
    );
  }
  function open(file: AttachmentPreviewTarget) {
    setOpened((files) => uniqueFileTargets([...files, file]));
    setActive(file);
  }
  const tabs = opened.map((file) => ({
    id: attachmentTargetKey(file),
    kind: "attachment" as const,
    attachmentTarget: file,
  }));
  return (
    <aside
      className="conversation-file-panel"
      aria-label={active.attachment.name}
    >
      <RightPanelTabBar
        tabs={tabs}
        activeId={attachmentTargetKey(active)}
        browserTargets={[]}
        workerTasks={[]}
        onActivate={(tab) => {
          if (tab.attachmentTarget) setActive(tab.attachmentTarget);
        }}
        onClose={(id) => {
          const index = opened.findIndex(
            (file) => attachmentTargetKey(file) === id,
          );
          const next = opened.filter(
            (file) => attachmentTargetKey(file) !== id,
          );
          if (!next.length) onClose();
          else {
            setOpened(next);
            if (attachmentTargetKey(active) === id)
              setActive(next[Math.min(index, next.length - 1)]!);
          }
        }}
        onNew={() => open(target)}
        onClosePanel={onClose}
      />
      <AttachmentPreviewPanel
        target={active}
        targets={uniqueFileTargets([...targets, ...opened])}
        load={load}
        onOpen={open}
        onSaveCopy={onSaveCopy}
      />
    </aside>
  );
}
