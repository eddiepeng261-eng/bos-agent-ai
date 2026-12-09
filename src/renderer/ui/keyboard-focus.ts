// Focus ownership and input modality are independent: clicking can still focus
// a control or its dialog without painting the keyboard focus indicator.
export function installKeyboardFocus(document: Document) {
  const root = document.documentElement;
  const setKeyboard = (event: KeyboardEvent) => {
    if (event.isComposing || event.keyCode === 229) return;
    const { key } = event;
    if (["Shift", "Control", "Alt", "Meta", "AltGraph", "CapsLock", "Unidentified"].includes(key)) return;
    const target = event.target;
    const editing = target instanceof Element &&
      !!target.closest('textarea, input:not([type="button"], [type="checkbox"], [type="radio"], [type="range"], [type="submit"]), [contenteditable]:not([contenteditable="false"])');
    const arrow = key.startsWith("Arrow");
    const navigates = key === "Tab" || key === "Escape" ||
      (arrow && (!editing || key === "ArrowDown" || key === "ArrowUp")) ||
      (!editing && ["Home", "End", "PageUp", "PageDown", "Enter", " "].includes(key));
    const shortcut = (event.metaKey || event.ctrlKey || event.altKey) && !event.getModifierState("AltGraph");
    if (navigates || (shortcut && !editing)) root.setAttribute("data-keyboard", "");
  };
  const setPointer = () => root.removeAttribute("data-keyboard");
  document.addEventListener("keydown", setKeyboard, true);
  document.addEventListener("pointerdown", setPointer, true);
  return () => {
    document.removeEventListener("keydown", setKeyboard, true);
    document.removeEventListener("pointerdown", setPointer, true);
    setPointer();
  };
}
