import type {
  ConnectionModelCatalog,
  CustomProviderInput,
} from "../../shared/auth-types";
import { authCommandSchema } from "../../shared/auth-types";
import { connectionErrorKey } from "../../shared/connection-error-key";
import type { DesktopController } from "../useDesktop";
import { i18n } from "../i18n";

/** Auth handler error messages use the fixed i18n instance (not a hook) so
 *  they localize with the active UI language even when thrown outside React. */
export function createAuthHandlers(
  authAction: DesktopController["authAction"],
) {
  const login = async (
    providerId: string,
    type: "oauth" | "api_key",
    oauthMethod?: "browser" | "device_code",
  ) => {
    const snapshot = await authAction({
      action: "login",
      providerId,
      type,
      oauthMethod,
    });
    if (snapshot.login?.status === "failed")
      throw new Error(snapshot.login.message ?? i18n.t("auth.loginFailed"));
    if (snapshot.login?.status === "cancelled")
      throw new Error(snapshot.login.message ?? i18n.t("auth.loginCancelled"));
    return (
      snapshot.login?.status === "configured" &&
      snapshot.login.providerId === providerId
    );
  };
  const authHandlers = {
    onConnect: async (input: CustomProviderInput, requestId: string) => {
      let snapshot;
      try {
        snapshot = await authAction(
          authCommandSchema.parse({
            action: "connectProvider",
            input,
            requestId,
          }),
        );
      } catch {
        throw new Error(
          i18n.t("onboarding.connect.verification.errors.upstream"),
        );
      }
      const result = snapshot.connectionResult;
      if (result?.requestId !== requestId)
        throw new Error(
          i18n.t("onboarding.connect.verification.errors.upstream"),
        );
      if (result.status === "cancelled") return false;
      if (result.status !== "connected") {
        const errorKey = !result.error
          ? "upstream"
          : !input.model && result.error === "model"
            ? "officialModel"
            : !input.model && result.error === "reply"
              ? "officialReply"
              : connectionErrorKey(result.error, result.stage);
        throw new Error(
          [i18n.t(`onboarding.connect.verification.errors.${errorKey}`), result.detail].filter(Boolean).join("\n"),
        );
      }
      return true;
    },
    onCancelConnection: async (requestId: string) => {
      await authAction({ action: "cancelConnection", requestId });
    },
    onLogin: async (...args: Parameters<typeof login>) => {
      await login(...args);
    },
    onLoginForSetup: login,
    onLogout: async (providerId: string) => {
      await authAction({ action: "logout", providerId });
    },
    onCancel: async () => {
      await authAction({ action: "cancel" });
    },
    onSave: async (input: CustomProviderInput) => {
      await authAction({
        action: "saveCustomProvider",
        input,
      });
    },
    onFetchModels: async (
      input: CustomProviderInput,
    ): Promise<ConnectionModelCatalog> => {
      const snapshot = await authAction({
        action: "fetchAvailableModels",
        input,
      });
      return snapshot.publicModelCandidates
        ? { source: "public", models: snapshot.publicModelCandidates }
        : { source: "endpoint", models: snapshot.availableModels ?? [] };
    },
    onRefreshModels: async (providerId: string) => {
      await authAction({ action: "refreshProviderModels", providerId });
    },
    onDelete: async (providerId: string) => {
      await authAction({
        action: "deleteCustomProvider",
        providerId,
      });
    },
  };
  return authHandlers;
}
type Handlers = ReturnType<typeof createAuthHandlers>;
export type AuthHandlers = Omit<
  Handlers,
  "onConnect" | "onCancelConnection" | "onLoginForSetup"
> &
  Partial<
    Pick<Handlers, "onConnect" | "onCancelConnection" | "onLoginForSetup">
  >;
