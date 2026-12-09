import { ipcRenderer } from "electron";
import {
  SITE_ICON_CHANNEL,
  siteIconRequestSchema,
  siteIconResultSchema,
  type SiteIconBridge,
} from "../shared/site-icons";
export const siteIconBridge: SiteIconBridge = {
  siteIcon: async (origin) =>
    siteIconResultSchema.parse(
      await ipcRenderer.invoke(
        SITE_ICON_CHANNEL,
        siteIconRequestSchema.parse(origin),
      ),
    ),
};
