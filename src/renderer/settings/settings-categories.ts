import {
  BarChart3,
  Cable,
  Settings2,
  Bell,
  Sparkles,
  SlidersHorizontal,
  LayoutGrid,
  Keyboard,
  ShieldCheck,
  GraduationCap,
  Info,
  Archive,
  Monitor,
} from "lucide-react";

export const categories = [
  { id: "usage", labelKey: "usage.title", icon: BarChart3 },
  { id: "plugins", labelKey: "settingsSurface.integrations", icon: Cable },
  { id: "general", labelKey: "settingsSurface.general", icon: Settings2 },
  {
    id: "notifications",
    labelKey: "settingsSurface.notificationsNav",
    icon: Bell,
  },
  {
    id: "skills",
    labelKey: "settings.categories.skills.label",
    icon: Sparkles,
  },
  {
    id: "model",
    labelKey: "settings.categories.model.label",
    icon: SlidersHorizontal,
  },
  { id: "figma", labelKey: "figma.title", icon: Cable },
  { id: "workspace", labelKey: "settingsSurface.workspace", icon: LayoutGrid },
  { id: "computerUse", labelKey: "computerUse.cuaTitle", icon: Monitor },
  { id: "shortcuts", labelKey: "settingsSurface.shortcuts", icon: Keyboard },
  { id: "privacy", labelKey: "settingsSurface.privacy", icon: ShieldCheck },
  {
    id: "firstTaskGuide",
    labelKey: "settingsSurface.firstTaskGuide",
    icon: GraduationCap,
  },
  { id: "about", labelKey: "settings.categories.about.label", icon: Info },
  {
    id: "mcp",
    labelKey: "settings.categories.mcp.label",
    icon: Cable,
  },
  {
    id: "archived",
    labelKey: "settings.categories.archived.label",
    icon: Archive,
  },
  {
    id: "runtime",
    labelKey: "settings.categories.runtime.label",
    icon: Monitor,
  },
] as const;
