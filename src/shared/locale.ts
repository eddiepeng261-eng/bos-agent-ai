import { z } from "zod";

/** Shipped UI locales for the first release. Adding a locale means adding a
 * dictionary under shared/locales plus an entry here. */
export const SUPPORTED_LOCALES = ["zh-CN", "en-US", "ja-JP"] as const;
export type SupportedLocale = (typeof SUPPORTED_LOCALES)[number];
export const DEFAULT_SUPPORTED_LOCALE: SupportedLocale = "en-US";

export const localePreferenceSchema = z.enum(["system", ...SUPPORTED_LOCALES]);
export type LocalePreference = z.infer<typeof localePreferenceSchema>;
export const defaultLocalePreference: LocalePreference = "system";

/** Language prefixes that resolve to the Chinese locale; everything else
 * falls back to en-US so unsupported system languages stay readable. */
const CHINESE_PREFIXES = ["zh", "yue"];

/** Resolve a stored preference against the OS locale. Pure: the caller owns
 * system detection (Electron `app.getLocale()` / `navigator.language`). */
export function resolveSupportedLocale(
  preference: LocalePreference,
  systemLocale: string | undefined | null,
): SupportedLocale {
  if (preference !== "system") return preference;
  const language = (systemLocale ?? "").toLowerCase();
  if (!language) return DEFAULT_SUPPORTED_LOCALE;
  if (language === "ja" || language.startsWith("ja-")) return "ja-JP";
  if (CHINESE_PREFIXES.some((prefix) => language === prefix || language.startsWith(`${prefix}-`)))
    return "zh-CN";
  return DEFAULT_SUPPORTED_LOCALE;
}

/**
 * Parse the locale stored in desktop.json. Missing file → system (new
 * profiles follow the OS); a file without a `locale` field → zh-CN
 * (existing profiles keep their previous language on first launch).
 */
export function parseStoredLocalePreference(
  text: string | undefined,
): LocalePreference {
  if (!text) return defaultLocalePreference;
  try {
    const raw: unknown = JSON.parse(text);
    if (!raw || typeof raw !== "object" || !("locale" in raw))
      return "zh-CN";
    const parsed = localePreferenceSchema.safeParse(raw.locale);
    return parsed.success ? parsed.data : defaultLocalePreference;
  } catch {
    return defaultLocalePreference;
  }
}
