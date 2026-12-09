import { useState } from "react";
import { useTranslation } from "react-i18next";
import { motion } from "motion/react";
import appPackage from "../../../package.json";
import { btn, btnText } from "../ui";
import { useStartupReducedMotion } from "./StartupStage";
import type { ConnectAiPageProps } from "./onboarding-types";
import { useAiConnection } from "../ai-connections/useAiConnection";
import { AiConnectionForm } from "../ai-connections/AiConnectionForm";

export function ConnectAiPage(props: ConnectAiPageProps) {
  const { auth, disabled, onBack, onSkip } = props;
  const { t } = useTranslation();
  const reduced = useStartupReducedMotion();
  const connection = useAiConnection(props);
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null);

  return (
    <main
      className="connect-ai-page onboarding-scroll"
      data-testid="connect-ai-page"
    >
      {/* 版本号标记 */}
      <span className="no-drag absolute top-[19px] right-6 z-10 text-xs leading-[18px] text-muted">
        {`v${appPackage.version}`}
      </span>

      <section
        className="connect-ai-card no-drag"
        aria-labelledby="connect-ai-title"
      >
        <header className="connect-ai-heading">
          <h1 id="connect-ai-title">{t("onboarding.connect.title")}</h1>
          <p>{t("onboarding.connect.subtitle")}</p>
        </header>

        <div className="connect-ai-panel">
          <AiConnectionForm
            connection={connection}
            auth={auth}
            disabled={disabled}
            actionsTarget={actionsTarget}
          />
        </div>

        <footer className="connect-ai-footer">
          <div className="connect-ai-navigation">
            {onBack && (
              <button
                type="button"
                data-testid="connect-ai-back"
                disabled={disabled}
                onClick={() => void connection.dismiss(onBack)}
                className={btn}
              >
                {t("onboarding.connect.actions.back")}
              </button>
            )}
            <motion.button
              type="button"
              data-testid="connect-ai-skip"
              disabled={disabled}
              whileTap={disabled || reduced ? undefined : { scale: 0.98 }}
              onClick={() => void connection.dismiss(onSkip)}
              className={btnText}
            >
              {t("onboarding.connect.actions.skipForNow")}
            </motion.button>
          </div>
          <div className="connect-ai-submit" ref={setActionsTarget} />
        </footer>
      </section>
    </main>
  );
}
