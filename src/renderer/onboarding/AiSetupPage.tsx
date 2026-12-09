import type { AuthSnapshot } from "../../shared/auth-types";
import type { AuthHandlers } from "../settings/auth-handlers";
import { ConnectAiPage } from "./ConnectAiPage";
import type { ConnectAiPageProps } from "./onboarding-types";

export { ConnectAiPage };

export function AiSetupPage(
  props: {
    auth?: AuthSnapshot;
    currentProvider?: string;
    disabled: boolean;
    onBack: () => void;
    onFinish: () => void | Promise<void>;
    onSkip: () => void | Promise<void>;
    onFeedback?: ConnectAiPageProps["onFeedback"];
  } & AuthHandlers,
) {
  return <ConnectAiPage {...props} />;
}
