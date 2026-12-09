/** Keep the document class in sync with the resolved color scheme.
 * Main sets Electron nativeTheme from the saved preference, so
 * prefers-color-scheme already matches light / dark / system. */
export function syncDocumentTheme(): () => void {
  if (typeof window === "undefined") return () => {};
  document.documentElement.toggleAttribute(
    "data-native-navigation",
    /Mac/.test(navigator.platform),
  );
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  const apply = () => {
    const dark = media.matches;
    document.documentElement.classList.toggle("dark", dark);
    document.documentElement.classList.toggle("light", !dark);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
  };
  apply();
  media.addEventListener("change", apply);
  return () => media.removeEventListener("change", apply);
}
