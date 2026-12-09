import { useState } from "react";
import { useTranslation } from "react-i18next";
import { desktopApi } from "../desktop-api";
import { btn, btnPrimary, fieldInput } from "../ui";
import { proxyEndpoint, type ProxyTestResult } from "../../shared/proxy";
import type { ProxyPreferences } from "../../shared/settings";
import type { SettingsController } from "./useSettingsController";
import { useSettingsAction } from "./useSettingsController";
import {
  SettingsRow,
  SettingsSection,
  SettingsSwitch,
} from "./components/SettingsPrimitives";
import {
  proxyFormFromPreferences,
  proxyPreferencesFromForm,
  type ProxyFormInput,
} from "./proxy-form";

/** Localized status key per finite probe reason; "unknown" is the fallback. */
const PROBE_REASON_KEYS = {
  timeout: "proxyTestTimeout",
  dns_failed: "proxyTestDnsFailed",
  connect_failed: "proxyTestConnectFailed",
  http_status: "proxyTestHttpStatus",
  invalid_address: "proxyInvalidHost",
  unknown: "proxyTestUnknown",
} as const;

/** One owner for probe pending state; the finite result value stays local. */
function useProxyProbe() {
  const action = useSettingsAction();
  const [result, setResult] = useState<ProxyTestResult | null>(null);
  const probe = (proxy: ProxyPreferences) =>
    action.perform(async () =>
      setResult(await desktopApi().proxy({ action: "test", proxy })),
    );
  return { probe, result, pending: action.pending, error: action.error };
}

export function ProxySettings({ controller: c }: { controller: SettingsController }) {
  const { t } = useTranslation();
  const text = (key: string) => t(`settingsSurface.${key}`);
  const [draft, setDraft] = useState<ProxyFormInput>(() =>
    proxyFormFromPreferences(c.preferences.proxy),
  );
  const probe = useProxyProbe();
  const saved = proxyPreferencesFromForm(draft);
  const invalidPort = saved === null;
  const invalidHost = draft.host.trim() !== "" && !proxyEndpoint(draft.host, 80);
  const canTest = saved && proxyEndpoint(saved.host, saved.port);
  const commit = (next: ProxyFormInput) => {
    const preferences = proxyPreferencesFromForm(next);
    if (!preferences) return;
    if (!invalidHost) void c.savePreferences({ proxy: preferences });
    else if (!next.enabled) void c.savePreferences({ proxy: { ...c.preferences.proxy, enabled: false } });
  };
  const test = () => {
    const preferences = proxyPreferencesFromForm(draft);
    if (preferences && canTest) void probe.probe(preferences);
  };
  return (
    <SettingsSection title={text("proxy")}>
      <SettingsRow
        label={text("proxyEnabled")}
        description={text("proxyEnabledDescription")}
      >
        <SettingsSwitch
          label={text("proxyEnabled")}
          checked={draft.enabled}
          disabled={c.disabled}
          testId="settings-proxy-enabled"
          onChange={(enabled) => {
            const next = { ...draft, enabled };
            setDraft(next);
            commit(next);
          }}
        />
      </SettingsRow>
      <SettingsRow
        label={text("proxyHost")}
        description={text("proxyHostDescription")}
      >
        <input
          type="text"
          className={`${fieldInput} w-[230px]`}
          value={draft.host}
          disabled={c.disabled}
          aria-label={text("proxyHost")}
          placeholder="127.0.0.1"
          onChange={(event) =>
            setDraft({ ...draft, host: event.target.value })
          }
        />
      </SettingsRow>
      <SettingsRow
        label={text("proxyPort")}
        description={text("proxyPortDescription")}
      >
        <input
          type="text"
          inputMode="numeric"
          className={`${fieldInput} w-[230px]`}
          value={draft.port}
          disabled={c.disabled}
          aria-label={text("proxyPort")}
          placeholder="7890"
          onChange={(event) =>
            setDraft({ ...draft, port: event.target.value })
          }
        />
      </SettingsRow>
      <SettingsRow
        label={text("proxyBypass")}
        description={text("proxyBypassDescription")}
      >
        <input
          type="text"
          className={`${fieldInput} w-[230px]`}
          value={draft.bypassText}
          disabled={c.disabled}
          aria-label={text("proxyBypass")}
          placeholder=".example.com, .example.org"
          onChange={(event) =>
            setDraft({ ...draft, bypassText: event.target.value })
          }
        />
      </SettingsRow>
      <SettingsRow
        label={text("proxyTest")}
        description={text("proxyTestDescription")}
      >
        <div className="flex flex-wrap items-center justify-end gap-3">
          <button
            type="button"
            className={btn}
            disabled={c.disabled || !canTest || probe.pending}
            onClick={test}
          >
            {probe.pending ? text("proxyTesting") : text("proxyTest")}
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={c.disabled || invalidPort || invalidHost || probe.pending}
            onClick={() => commit(draft)}
          >
            {text("proxySave")}
          </button>
        </div>
      </SettingsRow>
      {invalidPort && (
        <p className="settings-footnote" role="alert">
          {text("proxyInvalidPort")}
        </p>
      )}
      {invalidHost && (
        <p className="settings-footnote" role="alert">
          {text("proxyInvalidHost")}
        </p>
      )}
      {probe.error !== "" && (
        <p className="settings-footnote" role="alert">
          {probe.error}
        </p>
      )}
      {probe.result && probe.error === "" && (
        <p className="settings-footnote" role="status">
          {probe.result.ok
            ? `${text("proxyTestOk")}${
                probe.result.httpStatus ? ` (${probe.result.httpStatus})` : ""
              }`
            : text(PROBE_REASON_KEYS[probe.result.reason ?? "unknown"])}
        </p>
      )}
      <p className="settings-footnote">{text("proxyFootnote")}</p>
    </SettingsSection>
  );
}
