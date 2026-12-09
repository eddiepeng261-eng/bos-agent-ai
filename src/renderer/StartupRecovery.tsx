import appPackage from "../../package.json";
import { Component, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { AboutPage } from "./settings/AboutPage";
import { btn } from "./ui";
import { reportRendererFailure } from "./application-failures";

export function StartupRecovery({ error, onRetry, retrying }: {
  error?: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  const { t } = useTranslation();

  return (
    <div className="flex h-screen flex-col overflow-auto bg-background" data-testid="startup-recovery">
      <div className="flex items-center justify-between gap-3 bg-danger-soft px-6 py-3 text-sm text-danger" role="alert">
        <span>{error || t("app.startup.unavailable")}</span>
        {onRetry && (
          <button type="button" className={btn} onClick={onRetry} disabled={retrying}>{t("app.recheck")}</button>
        )}
      </div>
      <AboutPage appVersion={appPackage.version} />
    </div>
  );
}

export function StartupRecoveryWindow() {
  return <StartupRecovery />;
}

export class WorkspaceErrorBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  componentDidCatch(error: Error) {
    void reportRendererFailure(error);
  }

  render() {
    return this.state.failed ? <StartupRecoveryWindow /> : this.props.children;
  }
}
