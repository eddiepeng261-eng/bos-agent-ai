import type { CustomProviderInput } from "./auth-types";

export type OAuthProvider = {
  name: string;
  label: string;
  methods: readonly ("browser" | "device_code")[];
};

export const BUILTIN_API_PROVIDERS: Record<
  string,
  {
    name: string;
    defaultBaseUrl: string;
    api: NonNullable<CustomProviderInput["api"]>;
  }
> = {
  openai: {
    name: "OpenAI API",
    defaultBaseUrl: "https://api.openai.com/v1",
    api: "openai-responses",
  },
  anthropic: {
    name: "Anthropic",
    defaultBaseUrl: "https://api.anthropic.com",
    api: "anthropic-messages",
  },
  google: {
    name: "Gemini",
    defaultBaseUrl: "https://generativelanguage.googleapis.com/v1beta",
    api: "google-generative-ai",
  },
};

export const OAUTH_PROVIDERS: Record<string, OAuthProvider> = {
  "xai-oauth": {
    name: "xAI Grok OAuth (SuperGrok or X Premium+)",
    label: "Grok",
    methods: ["browser", "device_code"],
  },
};
