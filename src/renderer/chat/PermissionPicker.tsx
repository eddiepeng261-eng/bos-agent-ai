import { ListBox, Select, Tooltip } from "@heroui/react";
import { useTranslation } from "react-i18next";
import type { InteractionMode } from "../../shared/agent";
import type { PermissionTier } from "../../shared/permissions";
import { PermissionIcon } from "./PermissionIcon";
import { PermissionTierOption } from "./PermissionTierOption";

/** Selection remains owned by the workspace permission command and snapshot. */
export function PermissionPicker({
  value,
  disabled,
  interactionMode,
  onChange,
  onRevoke,
}: {
  value: PermissionTier;
  disabled: boolean;
  interactionMode: InteractionMode;
  onChange?: (tier: PermissionTier) => Promise<void>;
  onRevoke?: (scope: "session" | "workspace") => Promise<void>;
}) {
  const { t } = useTranslation();
  return (
    <Tooltip>
      <Select
        className="composer-permission cube-permission-control"
        data-testid="composer-permission"
        aria-label={t("chat.composer.permissionTitle")}
        value={value}
        isDisabled={disabled}
        onChange={(next) => {
          if (next !== "readonly" && next !== "ask" && next !== "auto") return;
          if (interactionMode === "plan" && next !== "readonly") return;
          if (next !== value) void onChange?.(next);
        }}
      >
        <Select.Trigger
          data-testid="permission-tier-trigger"
          data-permission-tier={value}
          className="workspace-select-trigger disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!"
        >
          <span className="permission-trigger-content">
            <PermissionIcon tier={value} />
            <Select.Value>
              {t(`chat.composer.permission.${value}`)}
            </Select.Value>
          </span>
        </Select.Trigger>
        <Select.Popover
          placement="bottom start"
          offset={8}
          shouldFlip
          className="permission-tier-popover cube-permission-menu select-scroll-popover"
        >
          <div className="permission-tier-title">
            {t("chat.composer.permissionTitle")}
          </div>
          <ListBox className="permission-tier-list">
            <PermissionTierOption id="readonly" />
            <PermissionTierOption
              id="ask"
              disabled={interactionMode === "plan"}
            />
            <PermissionTierOption
              id="auto"
              disabled={interactionMode === "plan"}
            />
          </ListBox>
          {onRevoke && (
            <button
              type="button"
              data-testid="permission-revoke-workspace"
              className="permission-tier-title w-full text-left hover:bg-default/40 focus-visible:outline-2"
              onClick={() => void onRevoke("workspace")}
            >
              {t("approval.revoke.workspace")}
            </button>
          )}
        </Select.Popover>
      </Select>
      <Tooltip.Content placement="top" className="max-w-[280px]">
        {t("chat.composer.permissionTooltip")}
      </Tooltip.Content>
    </Tooltip>
  );
}
