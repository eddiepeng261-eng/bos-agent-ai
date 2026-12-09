import { app } from "electron";
import { configurePackagedDataProfile, readPackagedDesktopIdentity } from "./desktop-data-profile.js";
import { configureDevUserData } from "./user-data-directory.js";
import {
  prepareInitialSmokeRoots,
  type DesktopStartupProfile,
} from "./initial-smoke-roots.js";

const EMPTY_PROFILE: DesktopStartupProfile = {
  notificationSmokeNative: false,
  notificationSmokeRoot: undefined,
  realModelSmokeRoot: undefined,
  browserSmokeRoot: undefined,
  scheduledRestartRoot: undefined,
  scheduledSmokeRoot: undefined,
  task6dSmokeRoot: undefined,
  credentialSmokeRoot: undefined,
  mcpSmokeRoot: undefined,
  subagentSmokeRoot: undefined,
  uiParityProfile: undefined,
  uiParitySmokeRoot: undefined,
  diagnosticsDesktopMode: undefined,
  diagnosticsDesktopRoot: undefined,
  doctorSmokeMode: undefined,
  doctorSmokeRoot: undefined,
  diagnosticsWorkflowSmokeMode: undefined,
  diagnosticsWorkflowSmokeRoot: undefined,
  chatSmokeRoot: undefined,
  windowLifecycleSmokeRoot: undefined,
  isSmokeTest: false,
};

export const desktopStartupProfile: DesktopStartupProfile = __BOSAGENT_SMOKE__
  ? prepareInitialSmokeRoots()
  : EMPTY_PROFILE;

let packagedDesktopIdentity: ReturnType<typeof readPackagedDesktopIdentity> | undefined;
export function getPackagedDesktopIdentity() {
  return app.isPackaged ? packagedDesktopIdentity ??= readPackagedDesktopIdentity() : undefined;
}

export function configureDesktopDataProfile(): () => void {
  if (desktopStartupProfile.isSmokeTest) {
    app.setPath("sessionData", app.getPath("userData"));
    return () => {};
  }
  const identity = getPackagedDesktopIdentity();
  if (identity) return configurePackagedDataProfile(identity);
  configureDevUserData();
  return () => {};
}
