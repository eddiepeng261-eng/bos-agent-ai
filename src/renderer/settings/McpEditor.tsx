import { ListBox, Select } from "@heroui/react";
import type { Dispatch, SetStateAction } from "react";
import { useTranslation } from "react-i18next";
import { LoaderCircle } from "lucide-react";
import type { McpProbeResult, McpServerInput } from "../../shared/mcp";
import { CubeIcon } from "../ui/CubeIcon";
import { btn, btnPrimary, fieldInput } from "../ui";
import { McpProbeFeedback } from "./McpProbeFeedback";

const SPIN = "animate-[spin_0.8s_linear_infinite]";
const formId = "mcp-editor-form";
const fieldLabel = "settings-field";
const checkRow =
  "flex w-fit items-center gap-2 text-[13px] font-medium text-foreground";

export function McpEditor({
  editing,
  form,
  setForm,
  busy,
  onSave,
}: {
  editing: string;
  form: McpServerInput;
  setForm: Dispatch<SetStateAction<McpServerInput>>;
  busy: boolean;
  onSave: () => void;
}) {
  const { t } = useTranslation();
  const usesHttp = form.transport === "streamable-http";
  const showEnvironment =
    !usesHttp || !!(form.envText?.trim() || form.secretEnvText?.trim());
  const showHeaders =
    usesHttp || !!(form.headersText?.trim() || form.secretHeadersText?.trim());
  return (
    <form
      id={formId}
      className="settings-editor"
      noValidate
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <fieldset disabled={busy} className="mcp-editor-fields m-0 border-0 p-0">
        <div className="mcp-editor-identity">
          <label className={fieldLabel}>
            {t("mcp.nameLabel")}
            <input
              className={fieldInput}
              value={form.name}
              disabled={editing !== "__new__"}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  name: event.target.value,
                }))
              }
              placeholder="my-server"
              required
            />
          </label>
          <label className={fieldLabel}>
            {t("mcp.transportLabel")}
            <Select
              className="settings-select"
              aria-label={t("mcp.transportLabel")}
              isDisabled={busy}
              fullWidth
              value={form.transport}
              onChange={(value) => {
                if (value !== "streamable-http" && value !== "stdio") return;
                setForm((current) => ({
                  ...current,
                  transport: value,
                  // OAuth is HTTP-only; reset when switching to stdio.
                  ...(value === "stdio" ? { authMode: "none" as const } : {}),
                }));
              }}
            >
              <Select.Trigger className="disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!">
                <Select.Value />
                <Select.Indicator>
                  <CubeIcon name="chevron-down" size={16} />
                </Select.Indicator>
              </Select.Trigger>
              <Select.Popover className="settings-select-popover select-scroll-popover">
                <ListBox>
                  <ListBox.Item
                    id="streamable-http"
                    textValue={t("mcp.transportHttp")}
                  >
                    {t("mcp.transportHttp")}
                    <ListBox.ItemIndicator>
                      <CubeIcon name="check" size={16} />
                    </ListBox.ItemIndicator>
                  </ListBox.Item>
                  <ListBox.Item id="stdio" textValue={t("mcp.transportStdio")}>
                    {t("mcp.transportStdio")}
                    <ListBox.ItemIndicator>
                      <CubeIcon name="check" size={16} />
                    </ListBox.ItemIndicator>
                  </ListBox.Item>
                </ListBox>
              </Select.Popover>
            </Select>
          </label>
        </div>

        {usesHttp ? (
          <label className={fieldLabel}>
            {t("mcp.urlLabel")}
            <input
              className={fieldInput}
              type="url"
              value={form.url ?? ""}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  url: event.target.value,
                }))
              }
              placeholder="http://127.0.0.1:52222/mcp/"
              required
            />
          </label>
        ) : (
          <>
            <label className={fieldLabel}>
              {t("mcp.commandLabel")}
              <input
                className={fieldInput}
                value={form.command ?? ""}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    command: event.target.value,
                  }))
                }
                placeholder="/usr/local/bin/my-mcp"
                required
              />
            </label>
            <label className={fieldLabel}>
              {t("mcp.argsLabel")}
              <textarea
                className={fieldInput}
                value={form.argsText ?? ""}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    argsText: event.target.value,
                  }))
                }
                rows={3}
              />
            </label>
          </>
        )}

        {usesHttp && (
          <label className={fieldLabel}>
            {t("mcp.authModeLabel")}
            <Select
              className="settings-select"
              aria-label={t("mcp.authModeLabel")}
              isDisabled={busy}
              fullWidth
              value={form.authMode ?? "none"}
              onChange={(value) => {
                if (value !== "none" && value !== "oauth") return;
                setForm((current) => ({
                  ...current,
                  authMode: value,
                  // OAuth ignores hand-written Authorization headers.
                  headersText:
                    value === "oauth"
                      ? (current.headersText ?? "")
                          .split(/\r?\n/)
                          .filter(
                            (line) => !/^authorization\s*=/i.test(line.trim()),
                          )
                          .join("\n")
                      : current.headersText,
                }));
              }}
            >
              <Select.Trigger className="disabled:cursor-not-allowed! disabled:pointer-events-auto! aria-disabled:cursor-not-allowed! aria-disabled:pointer-events-auto! data-[disabled=true]:cursor-not-allowed! data-[disabled=true]:pointer-events-auto!">
                <Select.Value />
                <Select.Indicator>
                  <CubeIcon name="chevron-down" size={16} />
                </Select.Indicator>
              </Select.Trigger>
              <Select.Popover className="settings-select-popover select-scroll-popover">
                <ListBox>
                  <ListBox.Item id="none" textValue={t("mcp.authModeNone")}>
                    {t("mcp.authModeNone")}
                    <ListBox.ItemIndicator>
                      <CubeIcon name="check" size={16} />
                    </ListBox.ItemIndicator>
                  </ListBox.Item>
                  <ListBox.Item id="oauth" textValue={t("mcp.authModeOAuth")}>
                    {t("mcp.authModeOAuth")}
                    <ListBox.ItemIndicator>
                      <CubeIcon name="check" size={16} />
                    </ListBox.ItemIndicator>
                  </ListBox.Item>
                </ListBox>
              </Select.Popover>
            </Select>
            <span className="text-xs font-normal leading-relaxed text-secondary">
              {form.authMode === "oauth"
                ? t("mcp.authModeOAuthHint")
                : t("mcp.authModeNoneHint")}
            </span>
          </label>
        )}
        <details className="settings-disclosure">
          <summary>{t("mcp.advancedOptions")}</summary>
          {showEnvironment && (
            <>
              <label className={fieldLabel}>
                {t("mcp.envLabel")}
                <textarea
                  className={fieldInput}
                  value={form.envText ?? ""}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      envText: event.target.value,
                    }))
                  }
                  rows={3}
                  placeholder="NODE_ENV=production"
                />
              </label>
              <label className={fieldLabel}>
                {t("mcp.secretEnvLabel")}
                <textarea
                  className={fieldInput}
                  value={form.secretEnvText ?? ""}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      secretEnvText: event.target.value,
                    }))
                  }
                  rows={3}
                  placeholder="API_KEY=..."
                />
              </label>
            </>
          )}
          {showHeaders && (
            <>
              <label className={fieldLabel}>
                {t("mcp.headersLabel")}
                <textarea
                  className={fieldInput}
                  value={form.headersText ?? ""}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      headersText: event.target.value,
                    }))
                  }
                  rows={2}
                  placeholder="X-Debug=1"
                />
              </label>
              <label className={fieldLabel}>
                {t("mcp.secretHeadersLabel")}
                <textarea
                  className={fieldInput}
                  value={form.secretHeadersText ?? ""}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      secretHeadersText: event.target.value,
                    }))
                  }
                  rows={2}
                  placeholder={
                    form.authMode === "oauth"
                      ? t("mcp.headerPlaceholder")
                      : "Authorization=Bearer ..."
                  }
                />
              </label>
            </>
          )}
        </details>

        <label className={checkRow}>
          <input
            type="checkbox"
            className="h-4 w-4 accent-accent"
            checked={form.enabled}
            onChange={(event) =>
              setForm((current) => ({
                ...current,
                enabled: event.target.checked,
              }))
            }
          />
          {t("mcp.enabledToggle")}
        </label>
      </fieldset>
    </form>
  );
}

export function McpEditorFooter({
  probe,
  dirty,
  busy,
  testing,
  onTest,
  onCancel,
}: {
  probe: McpProbeResult | null;
  dirty: boolean;
  busy: boolean;
  testing: boolean;
  onTest: () => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  return (
    <>
      {probe && <McpProbeFeedback probe={probe} />}
      <div className="mcp-editor-footer">
        {dirty && (
          <span className="mcp-draft-status">{t("mcp.unsavedChanges")}</span>
        )}
        <div className="mcp-editor-actions">
          <button
            type="button"
            className={`${btn} enabled:cursor-pointer disabled:cursor-not-allowed!`}
            disabled={busy}
            onClick={onCancel}
          >
            {t("mcp.cancel")}
          </button>
          <button
            type="button"
            className={`${btn} enabled:cursor-pointer disabled:cursor-not-allowed!`}
            disabled={busy}
            onClick={onTest}
          >
            {testing ? (
              <LoaderCircle size={14} className={SPIN} aria-hidden="true" />
            ) : (
              <CubeIcon name="play" size={16} />
            )}
            {t(testing ? "mcp.testingConnection" : "mcp.testConnection")}
          </button>
          <button
            disabled={busy || !dirty}
            type="submit"
            form={formId}
            className={`${btnPrimary} w-auto disabled:cursor-not-allowed!`}
          >
            {t("mcp.save")}
          </button>
        </div>
      </div>
    </>
  );
}
