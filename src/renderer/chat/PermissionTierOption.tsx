import { ListBox } from "@heroui/react";
import { useTranslation } from "react-i18next";
import { PermissionIcon } from "./PermissionIcon";
import {
  PERMISSION_TIER_DETAIL,
  type PermissionTier,
} from "../../shared/permissions";

export function PermissionTierOption({
  id,
  disabled,
}: {
  id: PermissionTier;
  disabled?: boolean;
}) {
  const { t } = useTranslation();
  const warning = id === "auto";
  return (
    <ListBox.Item
      id={id}
      data-permission-tier={id}
      textValue={t(`chat.composer.permission.${id}`)}
      isDisabled={disabled}
      className="disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!"
    >
      <span
        className={`permission-tier-option ${warning ? "permission-tier-option-warning" : ""}`}
      >
        <PermissionIcon tier={id} className="permission-tier-icon" />
        <span className="permission-tier-content">
          <span className="permission-tier-label">
            {t(`chat.composer.permission.${id}`)}
          </span>
          <span className="permission-tier-detail">
            {t(`chat.composer.permissionDetail.${id}`, {
              defaultValue: PERMISSION_TIER_DETAIL[id],
            })}
          </span>
        </span>
      </span>
      <ListBox.ItemIndicator>
        {({ isSelected }) => (isSelected ? <PermissionIcon check /> : null)}
      </ListBox.ItemIndicator>
    </ListBox.Item>
  );
}
