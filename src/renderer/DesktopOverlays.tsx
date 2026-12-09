import type { RefObject } from "react";
import type { DesktopController } from "./useDesktop";
import { DesktopPermissionGuide } from "./computer-use/DesktopPermissionGuide";
import { DoctorModal, DoctorKeyboardListener } from "./doctor";
import { ConversationSearchDialog } from "./sessions/ConversationSearchDialog";
import { FolderTrustDialog } from "./projects/FolderTrustDialog";

/** Global overlays retain one lifetime across route and workspace transitions. */
export function DesktopOverlays({
  desktop,
  desktopRef,
  canEnterApp,
  searchOpen,
  onCloseSearch,
  onOpenSession,
}: {
  desktop: DesktopController;
  desktopRef: RefObject<DesktopController>;
  canEnterApp: boolean;
  searchOpen: boolean;
  onCloseSearch: () => void;
  onOpenSession: (sessionId: string) => void;
}) {
  return (
    <>
      <FolderTrustDialog {...desktop.folderTrustDialog} />
      {canEnterApp && (
        <ConversationSearchDialog
          open={searchOpen}
          desktop={desktop}
          onClose={onCloseSearch}
          onOpenSession={onOpenSession}
        />
      )}
      {canEnterApp && <DesktopPermissionGuide desktop={desktop} />}
      <DoctorModal desktop={desktop} />
      <DoctorKeyboardListener desktopRef={desktopRef} />
    </>
  );
}
