import type {
  AuthSnapshot,
  ConnectionModelCatalog,
  CustomProviderInput,
} from "../../shared/auth-types";

export type ConnectAiTab = "official" | "relay" | "authorize" | "manual";

export interface ManualSetupValues {
  baseUrl: string;
  apiKey: string;
}

export interface ManualSetupValidationState {
  isValidating: boolean;
  hasError: boolean;
  errorMessage?: string;
}

export interface ConnectAiPageProps {
  onFeedback?: (
    kind: "success" | "danger" | "info" | "warning",
    message: string,
  ) => void;
  auth?: AuthSnapshot;
  currentProvider?: string;
  disabled: boolean;
  onBack?: () => void;
  onFinish: () => void | Promise<void>;
  onSkip: () => void | Promise<void>;
  onLogin: (
    providerId: string,
    type: "oauth" | "api_key",
    oauthMethod?: "browser" | "device_code",
  ) => Promise<void>;
  onLoginForSetup?: (
    providerId: string,
    type: "oauth" | "api_key",
    oauthMethod?: "browser" | "device_code",
  ) => Promise<boolean>;
  onSave: (input: CustomProviderInput) => Promise<void>;
  onConnect?: (
    input: CustomProviderInput,
    requestId: string,
  ) => Promise<boolean>;
  onCancelConnection?: (requestId: string) => Promise<void>;
  onFetchModels: (input: CustomProviderInput) => Promise<ConnectionModelCatalog>;
  onCancel: () => Promise<void>;
}
