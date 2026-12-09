import { useTranslation } from "react-i18next";
import { PermissionIcon } from "./PermissionIcon";

export function PermissionConfirmationBody() {
  const { t } = useTranslation();
  return (
    <>
      <p>{t("chat.composer.permissionConfirm")}</p>
      <div className="permission-capabilities">
        {(["folder", "terminal", "earth"] as const).map((name) => (
          <div className="permission-capability" key={name}>
            <PermissionIcon name={name} />
            <div className="permission-capability-copy">
              <p className="permission-capability-title">
                {t(`chat.composer.permissionCapabilities.${name}.title`)}
              </p>
              <p>
                {t(`chat.composer.permissionCapabilities.${name}.description`)}
              </p>
            </div>
          </div>
        ))}
      </div>
      <p>{t("chat.composer.permissionRisk")}</p>
      <p>{t("chat.composer.permissionRevert")}</p>
    </>
  );
}
