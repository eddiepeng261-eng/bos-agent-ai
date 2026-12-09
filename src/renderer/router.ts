import { useSyncExternalStore } from "react";

export const settingsRoutes = {
  general: "/settings/general",
  usage: "/settings/usage",
  notifications: "/settings/notifications",
  workspace: "/settings/workspace",
  computerUse: "/settings/computer-use",
  shortcuts: "/settings/shortcuts",
  privacy: "/settings/privacy",
  model: "/settings/model",
  api: "/settings/api",
  archived: "/settings/archived",
  mcp: "/settings/mcp",
  figma: "/settings/figma",
  runtime: "/settings/runtime",
  skills: "/settings/skills",
  plugins: "/settings/plugins",
  about: "/settings/about",
  firstTaskGuide: "/settings/first-task-guide",
} as const;

export type SettingsRoute = keyof typeof settingsRoutes;
export type OnboardingRouteStep = "welcome" | "ai";
export type AppRoute =
  | { page: "workspace" }
  | { page: "scheduled" }
  | { page: "settings"; category: SettingsRoute }
  | { page: "onboarding"; step: OnboardingRouteStep };

const onboardingRoutes: Record<OnboardingRouteStep, string> = {
  welcome: "/onboarding/welcome",
  ai: "/onboarding/ai",
};

export function pathForSettings(category: SettingsRoute): string {
  return settingsRoutes[category];
}

export function pathForOnboarding(step: OnboardingRouteStep): string {
  return onboardingRoutes[step];
}

export function parseRoute(path: string): AppRoute {
  const normalized = path.replace(/\/+$/, "") || "/";
  if (normalized === "/") return { page: "workspace" };
  if (normalized === "/startup") return { page: "onboarding", step: "welcome" };
  if (normalized === "/scheduled") return { page: "scheduled" };
  if (normalized === "/settings")
    return { page: "settings", category: "general" };
  if (normalized === "/onboarding")
    return { page: "onboarding", step: "welcome" };
  for (const [category, settingsPath] of Object.entries(settingsRoutes) as [
    SettingsRoute,
    string,
  ][]) {
    if (normalized === settingsPath) return { page: "settings", category };
  }
  for (const [step, onboardingPath] of Object.entries(onboardingRoutes) as [
    OnboardingRouteStep,
    string,
  ][]) {
    if (normalized === onboardingPath) return { page: "onboarding", step };
  }
  return { page: "workspace" };
}

function readPath(): string {
  if (typeof window === "undefined") return "/";
  return window.location.hash.replace(/^#/, "");
}

function subscribe(onStoreChange: () => void) {
  window.addEventListener("hashchange", onStoreChange);
  return () => window.removeEventListener("hashchange", onStoreChange);
}

export function useAppRoute(): AppRoute {
  return parseRoute(useSyncExternalStore(subscribe, readPath, () => "/"));
}

export function navigate(path: string) {
  const nextHash = `#${path}`;
  if (window.location.hash !== nextHash) window.location.hash = path;
}
