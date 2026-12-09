import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  OFFICIAL_PROVIDERS,
  findOfficialProvider,
  type PresetModelItem,
  type RelayPreset,
} from "../../shared/provider-presets";
import { BUILTIN_API_PROVIDERS } from "../../shared/provider-catalog";
import type { AuthProvider, AuthApi } from "../../shared/auth-types";
import type {
  ConnectAiPageProps,
  ConnectAiTab,
} from "../onboarding/onboarding-types";
import { isImageGeneratorModel } from "../../shared/image-model";
import { connectionEditorSeed } from "./connection-editor";
import { useOAuthConnection } from "./useOAuthConnection";
import { catalogFailureFeedback } from "./catalog-failure-feedback";

export type ConnectionFormProps = Omit<
  ConnectAiPageProps,
  "onBack" | "onSkip"
> & {
  editing?: AuthProvider;
  selectedModel?: string;
};

/** Shared connection lifecycle; page owners decide what happens after persistence. */
export function useAiConnection({
  auth,
  onFinish,
  onFeedback,
  onConnect,
  onCancelConnection,
  onFetchModels,
  onLogin,
  onLoginForSetup,
  onCancel,
  editing,
  selectedModel: initialModelHint,
}: ConnectionFormProps) {
  const { t } = useTranslation();
  const seed = connectionEditorSeed(editing, initialModelHint);
  const hasSavedApiKey =
    editing?.credentialType === "api_key" && editing.status === "configured";
  const isOAuthEdit = editing?.credentialType === "oauth";
  // 顶层 Tab: 官方直连 vs 中转/第三方
  const [activeTab, setActiveTab] = useState<ConnectAiTab>(seed.tab);

  const login = auth?.login;
  const loginOfficialId = login?.providerId === "xai-oauth"
    ? "grok"
    : login?.type === "api_key" ? findOfficialProvider(login.providerId)?.id : undefined;
  const [selectedOfficial, updateSelectedOfficial] = useState(
    seed.officialId ?? loginOfficialId ?? OFFICIAL_PROVIDERS[0].id,
  );
  const [officialMethod, setOfficialMethod] = useState<"oauth" | "api_key">(
    editing?.credentialType === "api_key" ? "api_key" : "oauth",
  );
  const officialAuthMode = findOfficialProvider(
    selectedOfficial,
  )?.supportedMethods.includes("oauth")
    ? officialMethod
    : "api_key";

  useEffect(() => {
    if (!editing && loginOfficialId) updateSelectedOfficial(loginOfficialId);
  }, [loginOfficialId, editing]);
  const [isSavingOfficialKey, setIsSavingOfficialKey] = useState(false);
  const connectionAttempt = useRef<string | null>(null);
  const mounted = useRef(true);
  const catalogAttempt = useRef(0);
  const feedback: NonNullable<ConnectAiPageProps["onFeedback"]> = (
    kind,
    message,
  ) => {
    if (mounted.current) onFeedback?.(kind, message);
  };
  const cancelConnectionRef = useRef(onCancelConnection);
  cancelConnectionRef.current = onCancelConnection;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      catalogAttempt.current++;
      const id = connectionAttempt.current;
      connectionAttempt.current = null;
      if (id) void cancelConnectionRef.current?.(id).catch(() => {});
    };
  }, []);

  const cancelConnection = async (notify = true) => {
    const id = connectionAttempt.current;
    connectionAttempt.current = null;
    setIsSavingOfficialKey(false);
    setIsSubmittingRelay(false);
    if (id) {
      try {
        await onCancelConnection?.(id);
        if (notify)
          feedback("info", t("onboarding.connect.feedback.cancelled"));
      } catch {
        const message = t("onboarding.connect.feedback.cancelFailed");
        setNotice(message);
        feedback("danger", message);
        throw new Error(message);
      }
    }
  };

  // Tab 2 (中转/第三方) 状态
  const [selectedRelayPresetId, setSelectedRelayPresetId] = useState<string>(
    seed.relayId,
  );
  const [relayConnectionName, setRelayConnectionName] = useState(seed.label);
  const relayConnectionNameEdited = useRef(Boolean(editing?.custom));
  const [relayBaseUrl, setRelayBaseUrl] = useState<string>(seed.baseUrl);
  const [relayApiKey, setRelayApiKey] = useState<string>("");
  const [relayModel, setRelayModel] = useState<string>(seed.model);
  const [relayImageModels, setRelayImageModels] = useState<PresetModelItem[]>(
    seed.imageModels,
  );
  const [relayAvailableModels, setRelayAvailableModels] = useState<
    PresetModelItem[]
  >(seed.models);
  const [isFetchingRelayModels, setIsFetchingRelayModels] = useState(false);
  const [isSubmittingRelay, setIsSubmittingRelay] = useState(false);
  const [relaySubmitError, setRelaySubmitError] = useState<string | null>(null);

  const [relayApi, setRelayApi] = useState<AuthApi>(seed.api);
  const [editingRelayId, setEditingRelayId] = useState(
    seed.tab === "relay" ? editing?.providerId : undefined,
  );

  // 官方直连目录状态 (编辑弹窗展示并切换可用模型)
  const [officialImageModels, setOfficialImageModels] = useState<
    PresetModelItem[]
  >(isOAuthEdit ? [] : seed.imageModels);
  const [officialAvailableModels, setOfficialAvailableModels] = useState<
    PresetModelItem[]
  >(isOAuthEdit ? [] : seed.models);
  const [isRefreshingOfficialCatalog, setIsRefreshingOfficialCatalog] =
    useState(false);
  const [selectedModel, setSelectedModel] = useState<string>(
    isOAuthEdit ? "" : seed.model,
  );

  // 通用提示
  const [notice, setNotice] = useState<string | null>(null);
  const [publicCandidates, setPublicCandidates] = useState<{
    target: "official" | "relay";
    models: readonly PresetModelItem[];
  }>();

  // 拉取模型目录 (手动与自动共用；防竞态 + 按 isImageGeneratorModel 拆分)
  const requestCatalog = async (params: {
    providerId?: string;
    baseUrl: string;
    apiKey: string;
    api: AuthApi;
    target: "official" | "relay";
    silent: boolean;
  }) => {
    if (!params.baseUrl.trim()) return;
    const attempt = ++catalogAttempt.current;
    setPublicCandidates(undefined);
    if (params.target === "relay") setIsFetchingRelayModels(true);
    else setIsRefreshingOfficialCatalog(true);

    try {
      const { source, models: fetched } = await onFetchModels({
        providerId: params.providerId,
        baseUrl: params.baseUrl.trim(),
        apiKey: params.apiKey,
        api: params.api,
      });
      if (!mounted.current || catalogAttempt.current !== attempt) return;
      if (source === "public" && fetched.length) {
        setPublicCandidates({ target: params.target, models: fetched });
        return;
      }
      if (fetched.length === 0) {
        if (!params.silent)
          feedback(
            "warning",
            t("onboarding.connect.relay.fetchFallbackNotice"),
          );
        return;
      }
      const imageModels = fetched
        .filter((m) => isImageGeneratorModel(m.id))
        .map((m) => ({ id: m.id, name: m.name }));
      const chatModels = fetched
        .filter((m) => !isImageGeneratorModel(m.id))
        .map((m) => ({ ...m }));
      if (params.target === "official") {
        setOfficialImageModels(imageModels);
        setOfficialAvailableModels(chatModels);
        // 当前模型已不在目录时自动选中第一个可用模型
        if (
          chatModels.length > 0 &&
          !chatModels.some((m) => m.id === selectedModel)
        ) {
          setSelectedModel(chatModels[0]?.id ?? selectedModel);
        }
      } else {
        setRelayImageModels(imageModels);
        setRelayAvailableModels(chatModels);
        if (
          chatModels.length > 0 &&
          !chatModels.some((m) => m.id === relayModel)
        ) {
          setRelayModel(chatModels[0]?.id ?? relayModel);
        }
      }
      if (!params.silent) {
        feedback(
          "success",
          imageModels.length > 0
            ? t("onboarding.connect.relay.fetchedModelsCountWithImages", {
                chatCount: chatModels.length,
                imageCount: imageModels.length,
              })
            : t("onboarding.connect.relay.fetchedModelsCount", {
                count: chatModels.length,
              }),
        );
      }
    } catch (err) {
      if (!mounted.current || catalogAttempt.current !== attempt) return;
      const failure = catalogFailureFeedback(err);
      const errorText = t(`onboarding.connect.relay.${failure.key}`, { status: failure.status });
      // 自动拉取失败降级为 warning；手动失败如实报错
      feedback(params.silent ? "warning" : failure.kind, errorText);
    } finally {
      if (mounted.current && catalogAttempt.current === attempt) {
        if (params.target === "relay") setIsFetchingRelayModels(false);
        else setIsRefreshingOfficialCatalog(false);
      }
    }
  };

  // 编辑模式自动拉取目录 (成功静默；失败 warning 并保留持久化列表)
  const autoFetchCatalog = useEffectEvent(() => {
    if (!editing || !hasSavedApiKey) return;
    void requestCatalog({
      providerId: editing.providerId,
      baseUrl: seed.baseUrl,
      apiKey: "",
      api: seed.api,
      target: seed.tab === "relay" ? "relay" : "official",
      silent: true,
    });
  });
  useEffect(() => {
    autoFetchCatalog();
  }, [editing?.providerId, hasSavedApiKey]);

  // 处理保存官方直连 API Key (Base URL 自动固化后台)
  const handleSaveOfficialKey = async (providerId: string, key: string) => {
    if (connectionAttempt.current) return false;
    setIsSavingOfficialKey(true);
    setNotice(null);

    const requestId = crypto.randomUUID();
    connectionAttempt.current = requestId;
    try {
      const officialItem = findOfficialProvider(providerId);
      if (!officialItem) {
        throw new Error("Unknown provider: " + providerId);
      }
      const isBuiltin = Boolean(BUILTIN_API_PROVIDERS[providerId]);
      const existingCustom = (auth?.providers ?? []).find(
        (p) =>
          p.custom &&
          p.baseUrl &&
          p.baseUrl.replace(/\/+$/, "") ===
            officialItem.defaultBaseUrl.replace(/\/+$/, ""),
      );

      if (!onConnect)
        throw new Error(t("onboarding.connect.verification.errors.upstream"));
      // 编辑模式携带已选模型与已拉取目录；为空时维持 Main 自动发现
      const selectedModelId = selectedModel.trim() || undefined;
      const catalogModels = [...officialAvailableModels];
      const selectedCandidate = publicCandidates?.target === "official"
        ? publicCandidates.models.find((model) => model.id === selectedModelId)
        : undefined;
      if (selectedCandidate && !catalogModels.some((model) => model.id === selectedModelId))
        catalogModels.push(selectedCandidate);
      const connected = await onConnect(
        {
          providerId:
            editing && !isOAuthEdit && seed.officialId === providerId
              ? editing.providerId
              : isBuiltin
                ? providerId
                : existingCustom?.providerId,
          baseUrl: officialItem.defaultBaseUrl,
          apiKey: key.trim(),
          api: officialItem.api,
          model: selectedModelId,
          models: catalogModels.length ? catalogModels : undefined,
          ...(seed.officialId === providerId && officialImageModels.length ? { imageModels: officialImageModels } : {}),
        },
        requestId,
      );
      if (
        !mounted.current ||
        connectionAttempt.current !== requestId ||
        !connected
      )
        return false;

      await onFinish();
      return true;
    } catch (error) {
      if (connectionAttempt.current !== requestId) return false;
      feedback(
        "danger",
        error instanceof Error
          ? error.message
          : t("onboarding.connect.verification.errors.upstream"),
      );
      throw error;
    } finally {
      if (connectionAttempt.current === requestId) {
        connectionAttempt.current = null;
        setIsSavingOfficialKey(false);
      }
    }
  };

  // 切换中转预设模板 (自动回填 Base URL，并彻底清空 Key 与模型)
  const invalidateCatalog = () => {
    catalogAttempt.current++;
    setPublicCandidates(undefined);
    setIsFetchingRelayModels(false);
  };
  const handleSelectRelayPreset = (preset: RelayPreset) => {
    invalidateCatalog();
    setEditingRelayId(undefined);
    setRelayApi(preset.api);
    setSelectedRelayPresetId(preset.id);
    setRelayBaseUrl(preset.baseUrl);
    relayConnectionNameEdited.current = false;
    try {
      setRelayConnectionName(new URL(preset.baseUrl).hostname);
    } catch {
      setRelayConnectionName("");
    }
    setRelayApiKey(""); // 切换服务商清空 Key，防止串 Key
    setRelayModel(""); // 必须动态拉取或手动输入，不硬编码模型
    setRelayImageModels([]);
    setRelayAvailableModels([]); // 清空模型列表
    setRelaySubmitError(null);
  };
  // 动态拉取中转站模型列表 (手动入口)
  const handleFetchRelayModels = async () => {
    await requestCatalog({
      providerId: editingRelayId,
      baseUrl: relayBaseUrl,
      apiKey: relayApiKey.trim(),
      api: relayApi,
      target: "relay",
      silent: false,
    });
  };

  // 编辑弹窗手动刷新官方目录 (自动拉取失败的重试入口)
  const handleRefreshOfficialCatalog = async () => {
    if (!editing) return;
    await requestCatalog({
      providerId: editing.providerId,
      baseUrl: editing.baseUrl ?? "",
      apiKey: "",
      api: seed.api,
      target: "official",
      silent: false,
    });
  };

  // 保存中转与第三方配置
  const handleSubmitRelay = async () => {
    if (!relayConnectionName.trim()) {
      setRelaySubmitError(t("onboarding.connect.relay.connectionNameRequired"));
      return;
    }
    if (
      (!relayApiKey.trim() && !hasSavedApiKey) ||
      !relayModel.trim() ||
      connectionAttempt.current
    )
      return;

    setIsSubmittingRelay(true);
    setRelaySubmitError(null);

    const requestId = crypto.randomUUID();
    connectionAttempt.current = requestId;

    try {
      const activeModel = relayModel.trim();
      // 保证 models 列表非空且包含当前选中的 model，确保后端包含性校验通过
      const models =
        relayAvailableModels.length > 0
          ? relayAvailableModels.some((m) => m.id === activeModel)
            ? relayAvailableModels.map((m) => ({ ...m }))
            : activeModel
              ? [
                  { id: activeModel, name: activeModel },
                  ...relayAvailableModels.map((m) => ({ ...m })),
                ]
              : relayAvailableModels.map((m) => ({ ...m }))
          : activeModel
            ? [{ id: activeModel, name: activeModel }]
            : undefined;
      const imageModels = relayImageModels.map((m) => ({
        id: m.id,
        name: m.name,
      }));

      const effectiveKey = relayApiKey.trim();
      if (!onConnect)
        throw new Error(t("onboarding.connect.verification.errors.upstream"));
      const connected = await onConnect(
        {
          // Editing preserves identity; new connections let Main allocate it.
          providerId: editingRelayId,
          label: relayConnectionName.trim(),
          baseUrl: relayBaseUrl.trim(),
          apiKey: effectiveKey,
          api: relayApi,
          model: activeModel || undefined,
          models,
          ...(imageModels.length ? { imageModels } : {}),
        },
        requestId,
      );
      if (
        !mounted.current ||
        connectionAttempt.current !== requestId ||
        !connected
      )
        return;

      setRelayApiKey("");
      await onFinish();
    } catch (err) {
      if (connectionAttempt.current === requestId) {
        const message =
          err instanceof Error
            ? err.message
            : t("onboarding.connect.verification.errors.upstream");
        setRelaySubmitError(message);
        feedback("danger", message);
      }
    } finally {
      if (connectionAttempt.current === requestId) {
        connectionAttempt.current = null;
        setIsSubmittingRelay(false);
      }
    }
  };

  // 顶层切 Tab
  const handleTabChange = (tab: ConnectAiTab) => {
    if (tab === activeTab) return;
    invalidateCatalog();
    // 切换 Tab 时彻底清空 API Key 与临时状态，防止串 Key
    setRelayApiKey("");
    setRelayModel("");
    setRelayImageModels([]);
    setRelayAvailableModels([]);
    setRelaySubmitError(null);
    setNotice(null);

    setOfficialMethod("oauth");
    setActiveTab(tab);
  };
  const oauth = useOAuthConnection({
    officialId: selectedOfficial,
    enabled:
      (activeTab === "official" || activeTab === "authorize") &&
      officialAuthMode === "oauth",
    auth,
    onLogin,
    onLoginForSetup,
    onCancel,
    onFinish,
    onFeedback,
  });
  const selectOfficial = (id: string) => {
    if (id === selectedOfficial) return;
    setOfficialMethod("oauth");
    setNotice(null);
    updateSelectedOfficial(id);
  };
  const changeOfficialAuthMode = async (mode: "oauth" | "api_key") => {
    if (mode === officialAuthMode || isSavingOfficialKey || isSubmittingRelay)
      return;
    await oauth.cancel(false);
    setNotice(null);
    setOfficialMethod(mode);
  };
  // Close/skip always cancels pending work before leaving this surface.
  const dismiss = async (leave: () => void | Promise<void>) => {
    try {
      await cancelConnection(false);
      await oauth.cancel(false);
      invalidateCatalog();
      await leave();
    } catch (error) {
      if (
        error instanceof Error &&
        error.message === t("onboarding.connect.feedback.cancelFailed")
      )
        return;
      const message = t("onboarding.connect.verification.errors.save");
      setNotice(message);
      feedback("danger", message);
    }
  };

  return {
    oauth,
    editing,
    hasSavedApiKey,
    activeTab,
    handleTabChange,
    selectedOfficial,
    setSelectedOfficial: selectOfficial,
    officialAuthMode,
    changeOfficialAuthMode,
    isSavingOfficialKey,
    isSubmittingRelay,
    notice,
    handleSaveOfficialKey,
    cancelConnection,
    selectedRelayPresetId,
    handleSelectRelayPreset,
    relayConnectionName,
    setRelayConnectionName,
    relayConnectionNameEdited,
    relayBaseUrl,
    setRelayBaseUrl,
    relayApiKey,
    setRelayApiKey,
    relayModel,
    setRelayModel,
    relayImageModels,
    setRelayImageModels,
    relayAvailableModels,
    publicCandidates,
    setRelayAvailableModels,
    handleFetchRelayModels,
    isFetchingRelayModels,
    handleSubmitRelay,
    relaySubmitError,
    setRelaySubmitError,
    invalidateCatalog,
    relayApi,
    setRelayApi,
    selectedModel,
    setSelectedModel,
    officialImageModels,
    setOfficialImageModels,
    officialAvailableModels,
    isRefreshingOfficialCatalog,
    handleRefreshOfficialCatalog,
    dismiss,
  };
}
