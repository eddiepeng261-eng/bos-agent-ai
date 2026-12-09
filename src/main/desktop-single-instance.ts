import { app } from "electron";

let activateWindow: (() => void) | undefined;
let activationPending = false;

export function acquireSingleInstanceLock(): boolean {
  if (!app.requestSingleInstanceLock()) return false;
  app.on("second-instance", () => {
    if (activateWindow) activateWindow();
    else activationPending = true;
  });
  return true;
}

export function setSingleInstanceActivation(activate: () => void): void {
  activateWindow = activate;
  if (activationPending) {
    activationPending = false;
    activate();
  }
}
