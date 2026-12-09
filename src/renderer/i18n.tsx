import React, { useEffect, useState } from "react";
import { I18nProvider } from "@react-aria/i18n";
import { createInstance, type i18n as I18nInstance } from "i18next";
import { I18nextProvider, initReactI18next, useTranslation } from "react-i18next";
import { localeResources } from "../shared/locales";
import {
  resolveSupportedLocale,
  type LocalePreference,
  type SupportedLocale,
} from "../shared/locale";
import type { LocaleInfo } from "../shared/protocol";
import type { SessionDisplayLabels } from "../shared/workspace";
import { desktopApi } from "./desktop-api";

/** Renderer i18next instance: static bundled dictionaries only — no machine
 *  translation, no remote dictionaries, no HTTP backends. React already
 *  escapes text, so interpolation escaping stays off. */
export const i18n: I18nInstance = createInstance();

let initialized = false;
let bootLocaleInfo: LocaleInfo | null = null;
export function initI18n(locale: SupportedLocale): I18nInstance {
  if (initialized) {
    void i18n.changeLanguage(locale);
    return i18n;
  }
  initialized = true;
  void i18n.use(initReactI18next).init({
    resources: localeResources,
    lng: locale,
    fallbackLng: "en-US",
    returnNull: false,
    interpolation: { escapeValue: false },
    react: { useSuspense: false },
  });
  return i18n;
}

/** Keep <html lang> in sync with the active UI locale. */
export function syncDocumentLocale(locale: SupportedLocale): void {
  if (typeof document === "undefined") return;
  document.documentElement.lang = locale;
}

function readBootLocale(info: LocaleInfo): SupportedLocale {
  bootLocaleInfo = info;
  return info.resolved;
}

function fallbackBootLocale(): SupportedLocale {
  const system =
    typeof navigator !== "undefined" ? navigator.language : undefined;
  const resolved = resolveSupportedLocale("system", system);
  bootLocaleInfo = {
    preference: "system",
    resolved,
    systemLocale: system ?? "",
  };
  return resolved;
}

/** Resolve later workspace preference updates against the same system locale
 *  used to choose the language before the first paint. */
export function resolveUiLocale(preference: LocalePreference): SupportedLocale {
  if (bootLocaleInfo?.preference === preference) return bootLocaleInfo.resolved;
  return resolveSupportedLocale(
    preference,
    bootLocaleInfo?.systemLocale ??
      (typeof navigator !== "undefined" ? navigator.language : undefined),
  );
}

/**
 * Blocks the first paint until the stored UI locale is known, so a restart
 * never flashes the wrong language. Locale switching afterwards goes through
 * the workspace setLocale command (see useDesktop/locale sync in App) and
 * never reloads this gate, so the worker, Pi runtimes, streaming, drafts,
 * approvals and scroll positions are untouched.
 */
export function LocaleGate({ children }: { children: React.ReactNode }) {
  const [locale, setLocale] = useState<SupportedLocale | null>(null);
  useEffect(() => {
    let cancelled = false;
    let api: ReturnType<typeof desktopApi>;
    try {
      api = desktopApi();
    } catch {
      // Outdated bridge: App renders its own upgrade error; stay readable.
      setLocale(fallbackBootLocale());
      return;
    }
    const fallback = () => {
      if (cancelled) return;
      cancelled = true;
      setLocale(fallbackBootLocale());
    };
    const timer = window.setTimeout(fallback, 1000);
    api.getLocale().then((info) => {
      if (!cancelled) setLocale(readBootLocale(info));
    }, fallback).finally(() => window.clearTimeout(timer));
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, []);
  const resolved = locale ?? fallbackBootLocale();
  const active = locale ?? resolved;
  initI18n(active);
  syncDocumentLocale(active);
  return (
    <I18nextProvider i18n={i18n}>
      <I18nProvider locale={active}>
        {locale === null ? (
          <div className="h-screen w-full bg-background" aria-hidden="true" />
        ) : (
          children
        )}
      </I18nProvider>
    </I18nextProvider>
  );
}

/** Switch the running UI language at runtime: i18next + <html lang>. */
export function applyUiLocale(
  locale: SupportedLocale,
  preference: LocalePreference,
): void {
  void i18n.changeLanguage(locale);
  syncDocumentLocale(locale);
  document.documentElement.dataset.localePreference = preference;
}

/** Display labels for worker-generated session names, localized via i18next
 *  and handed to the pure helpers in shared/workspace.ts. */
export function useSessionDisplayLabels(): SessionDisplayLabels {
  const { t } = useTranslation();
  return {
    untitled: t("sessionLabels.untitled"),
    newChat: t("sessionLabels.newChat"),
    unnamed: t("sessionLabels.unnamed"),
    newBranch: t("sessionLabels.newBranch"),
    removedSource: t("sessionLabels.removedSource"),
  };
}
