import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { AlertDialog } from "@heroui/react";
import type { DesktopController } from "../useDesktop";
import type { SessionView } from "../../shared/workspace";
import type { InteractionMode } from "../../shared/agent";
import {
  LOCAL_TOOL_SET,
  READ_TOOL_SET,
  permissionTier,
  type PermissionTier,
} from "../../shared/permissions";
import { btn } from "../ui";
import { PermissionIcon } from "./PermissionIcon";
import { PermissionConfirmationBody } from "./PermissionConfirmationBody";

/** Owns only the permission request/confirmation feedback; saved permissions remain in Main. */
export function useWorkspacePermissions({
  desktop,
  session,
  draft,
  interactionMode,
  setInteractionMode,
  draftPermissionTier,
  setDraftPermissionTier,
}: {
  desktop: DesktopController;
  session: SessionView | null;
  draft: boolean;
  interactionMode: InteractionMode;
  setInteractionMode: (mode: InteractionMode) => void;
  draftPermissionTier: PermissionTier | null;
  setDraftPermissionTier: (tier: PermissionTier | null) => void;
}) {
  const { config } = desktop;
  const { t } = useTranslation();
  const [pendingPermission, setPendingPermission] =
    useState<PermissionTier | null>(null);
  const savedTier = permissionTier({
    mode: interactionMode,
    tools: config?.tools ?? [],
    localExecutionAccepted: config?.localExecutionAccepted,
  });
  // 乐观回显在这里（而不是 Composer）持有：保存链路要经过两次异步更新
  // （agentAction 的 setConfig + refreshWorkspace 的后台快照提交），若在
  // promise settle 时立刻撤下乐观值，迟到的快照会让回显闪回旧档位再跳
  // 回新值。改为等已保存档位追上乐观值才撤下；失败与取消由各路径回滚。
  const [pendingTier, setPendingTier] = useState<PermissionTier | null>(null);
  // 新会话可能先投影创建时的默认档位，再提交草稿中明确选择的权限。
  // 保存完成前保留乐观档位，即使初始快照恰好与所选档位相同。
  const [savingDraftPermission, setSavingDraftPermission] = useState(false);
  const echoPendingTier = (tier: PermissionTier | null) => setPendingTier(tier);
  const permissionRequestRef = useRef(0);
  const confirmingPermissionRef = useRef(false);
  useEffect(() => {
    if (pendingTier && !savingDraftPermission && savedTier === pendingTier)
      setPendingTier(null);
  }, [pendingTier, savedTier, savingDraftPermission]);
  const savePermissionForSession = async (
    sessionId: string,
    tier: PermissionTier,
  ) => {
    if (!config) throw new Error(t("chat.permissionSaveBeforeFirstSendFailed"));
    const nextTools =
      tier === "readonly" ? [...READ_TOOL_SET] : [...LOCAL_TOOL_SET];
    const result = await desktop.agentAction({
      action: "savePermissions",
      sessionId,
      revision: config.revision,
      tools: nextTools,
      localExecutionAccepted: tier === "auto",
    });
    if (result.state.sessionId !== sessionId)
      throw new Error(t("chat.permissionSaveBeforeFirstSendFailed"));
  };
  const applyPermission = async (tier: PermissionTier) => {
    if (!config || !session) return;
    setPendingPermission(null);
    setInteractionMode("agent");
    try {
      await savePermissionForSession(session.summary.id, tier);
    } catch (error) {
      // 报错后必须继续抛出：Composer 的乐观回显靠它决定是否回滚档位。
      desktop.failure(error);
      throw error;
    }
  };
  const applyDraftPermission = async (tier: PermissionTier) => {
    const request = ++permissionRequestRef.current;
    const previous = draftPermissionTier;
    setDraftPermissionTier(tier);
    setInteractionMode("agent");
    const result = await desktop.workspaceAction({
      action: "setPreferences",
      preferences: { composerPermissionTier: tier },
    });
    if (!result && permissionRequestRef.current === request)
      setDraftPermissionTier(previous);
  };
  const changePermission =
    session || draft
      ? async (tier: PermissionTier) => {
          if (interactionMode === "plan" || !config) return;
          const selectedTier = draft
            ? (draftPermissionTier ?? savedTier)
            : (pendingTier ?? savedTier);
          if (tier === selectedTier) return;
          if (tier === "auto") {
            // auto 要先过确认框：确认前保持旧档位显示，点确定后才切换。
            setPendingPermission("auto");
            return;
          }
          if (draft) {
            await applyDraftPermission(tier);
            return;
          }
          const request = ++permissionRequestRef.current;
          echoPendingTier(tier);
          try {
            await applyPermission(tier);
          } catch {
            // 只回滚自己这一次请求；期间用户又改了档位就保留新选择。
            if (permissionRequestRef.current === request) setPendingTier(null);
          }
        }
      : undefined;
  const permissionDialog = (
    <AlertDialog.Root
      isOpen={pendingPermission === "auto"}
      onOpenChange={(open) => {
        if (!open) {
          // Escape/点遮罩关闭：没有保存任何东西，回滚乐观档位。确认路径
          // 由 confirmingPermissionRef 保护，避免提前撤下刚确认的档位。
          if (session && !confirmingPermissionRef.current) setPendingTier(null);
          setPendingPermission(null);
        }
      }}
    >
      <AlertDialog.Backdrop isDismissable isKeyboardDismissDisabled={false}>
        <AlertDialog.Container
          className="permission-confirm-container"
          size="md"
        >
          <AlertDialog.Dialog className="permission-confirm-dialog permission-full-access-dialog">
            <AlertDialog.Header className="permission-confirm-header">
              <PermissionIcon
                name="shield-exclamation-heading"
                className="permission-confirm-icon"
              />
              <AlertDialog.Heading className="permission-confirm-heading">
                {t("chat.composer.permissionConfirmTitle")}
              </AlertDialog.Heading>
            </AlertDialog.Header>
            <AlertDialog.Body className="permission-confirm-body">
              <PermissionConfirmationBody />
            </AlertDialog.Body>
            <AlertDialog.Footer className="permission-confirm-footer">
              <button
                type="button"
                data-testid="permission-confirm-cancel"
                className={`${btn || ""} permission-confirm-cancel enabled:cursor-pointer disabled:cursor-not-allowed!`}
                onClick={() => {
                  setPendingPermission(null);
                  setPendingTier(null);
                }}
              >
                {t("chat.composer.permissionCancel")}
              </button>
              <button
                type="button"
                data-testid="permission-confirm-enable"
                className={`${btn || ""} permission-confirm-enable enabled:cursor-pointer disabled:cursor-not-allowed!`}
                onClick={() => {
                  if (draft && !session) {
                    setPendingPermission(null);
                    void applyDraftPermission("auto");
                    return;
                  }
                  // 确认后才切换档位显示；确认期间挡住 onOpenChange 的回滚，
                  // 保存失败再撤下乐观档位。
                  const request = ++permissionRequestRef.current;
                  confirmingPermissionRef.current = true;
                  echoPendingTier("auto");
                  void applyPermission("auto")
                    .catch(() => {
                      if (permissionRequestRef.current === request)
                        setPendingTier(null);
                    })
                    .finally(() => {
                      confirmingPermissionRef.current = false;
                    });
                }}
              >
                {t("chat.composer.permissionConfirmAction")}
              </button>
            </AlertDialog.Footer>
          </AlertDialog.Dialog>
        </AlertDialog.Container>
      </AlertDialog.Backdrop>
    </AlertDialog.Root>
  );
  return {
    pendingTier,
    setPendingTier,
    setSavingDraftPermission,
    savePermissionForSession,
    changePermission,
    permissionDialog,
  };
}
