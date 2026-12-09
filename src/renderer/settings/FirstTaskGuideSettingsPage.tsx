import { useState } from "react";
import { useTranslation } from "react-i18next";
import { SettingsRow, SettingsStatus } from "./components/SettingsPrimitives";
import { btnPrimary } from "../ui";

/** First-task guide entry, aligned with the Cube settings primitives. */
export function FirstTaskGuideSettingsPage({
  onStart,
}: {
  onStart: () => Promise<void>;
}) {
  const { t } = useTranslation();
  const text = (key: string) => t(`settingsSurface.${key}`);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  async function startGuide() {
    setPending(true);
    setFailed(false);
    try {
      await onStart();
    } catch {
      setPending(false);
      setFailed(true);
    }
  }

  return (
    <div data-testid="settings-first-task-guide-page">
      <div
        className="settings-group"
        data-testid="settings-first-task-guide-card"
      >
        <SettingsRow
          label={text("firstTaskGuideCardTitle")}
          description={text("firstTaskGuideCardDescription")}
        >
          <button
            type="button"
            className={btnPrimary}
            disabled={pending}
            onClick={() => void startGuide()}
            data-testid="settings-replay-first-task-guide"
          >
            {text(pending ? "firstTaskGuideOpening" : "firstTaskGuideReplay")}
          </button>
        </SettingsRow>
        {failed ? (
          <SettingsStatus
            pending={false}
            error={text("firstTaskGuideStartFailed")}
            pendingLabel=""
          />
        ) : null}
      </div>
    </div>
  );
}
