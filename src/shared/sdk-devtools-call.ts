import { z } from "zod";
import { SdkBindingAction, SdkProjectAction } from "./enums/sdk";

const text = z.string();
const position = z.number().int().nonnegative();
const mode = z.union([z.literal(1), z.literal(2)]);
// Feed filters accept all/chat/work. UI selection itself only accepts chat/work.
const feedFilter = z.union([z.literal(0), z.literal(1), z.literal(2)]);
const resourceMethod = z.enum([
  "uploadResource", "downloadUploadedFile", "sendImage", "sendFile",
  "sendVideo", "sendVideoFile", "createGroupChatReal",
]);

/** Only serializable SDK service operations; lifecycle and callbacks stay in Main. */
export const sdkDevtoolsCallArguments = {
  loginState: z.tuple([]).describe("loginState()"),
  checkVersion: z.tuple([text]).describe("checkVersion(currentVersion: string)"),
  userDeviceSetting: z.tuple([text]).describe("userDeviceSetting(params: JSON string)"),
  bindingCall: z.tuple([z.enum(SdkBindingAction), text.optional()]).describe("bindingCall(action: qrcode | unbind | confirm | cancel-round | app-list | authorize, params?: JSON string)"),
  projectCall: z.tuple([z.enum(SdkProjectAction), text]).describe("projectCall(action: project_list_local | project_create | project_update | project_delete, params: string)"),
  refreshProjects: z.tuple([]).describe("refreshProjects()"),
  setUiChatWork: z.tuple([mode]).describe("setUiChatWork(chatWork: 1 | 2)"),
  resourceCall: z.tuple([resourceMethod, text]).describe("resourceCall(method: uploadResource | downloadUploadedFile | sendImage | sendFile | sendVideo | sendVideoFile | createGroupChatReal, params: JSON string)"),
  getFile: z.tuple([text, text]).describe("getFile(url: string, messageId: string)"),
  sendBosLog: z.tuple([text, text]).describe("sendBosLog(path: string, note: string)"),
  sendResourceText: z.tuple([text]).describe("sendResourceText(params: JSON string)"),
  sendAppNotification: z.tuple([z.object({
    data: z.record(z.string(), z.string()),
    title: text.optional(), body: text.optional(),
    code: z.number().int().min(-2147483648).max(2147483647).optional(),
  }).strict()]).describe("sendAppNotification(params: { data: Record<string, string>, title?: string, body?: string, code?: number })"),
  createGroupChat: z.tuple([text]).describe("createGroupChat(params: JSON string)"),
  getPinnedFeedCount: z.tuple([]).describe("getPinnedFeedCount()"),
  getPinnedFeed: z.tuple([position]).describe("getPinnedFeed(position: number)"),
  getRecentFeedCount: z.tuple([mode]).describe("getRecentFeedCount(type: 1 | 2)"),
  getRecentFeed: z.tuple([position, mode]).describe("getRecentFeed(position: number, type: 1 | 2)"),
  getArchiveFeedCount: z.tuple([feedFilter]).describe("getArchiveFeedCount(chatWork: 0 | 1 | 2)"),
  getArchiveFeed: z.tuple([feedFilter, position]).describe("getArchiveFeed(chatWork: 0 | 1 | 2, position: number)"),
  getFeedCount: z.tuple([text, feedFilter]).describe("getFeedCount(projectId: string, chatWork: 0 | 1 | 2)"),
  getFeed: z.tuple([position, text, feedFilter]).describe("getFeed(position: number, projectId: string, chatWork: 0 | 1 | 2)"),
  getFeedIndex: z.tuple([text, text, feedFilter]).describe("getFeedIndex(projectId: string, feedId: string, chatWork: 0 | 1 | 2)"),
  getCommonFeedIndex: z.tuple([text, text, feedFilter]).describe("getCommonFeedIndex(projectId: string, feedId: string, chatWork: 0 | 1 | 2)"),
  projectFeedListLocal: z.tuple([text, z.boolean(), feedFilter]).describe("projectFeedListLocal(projectId: string, includeArchive: boolean, chatWork: 0 | 1 | 2)"),
  getFeedObject: z.tuple([text]).describe("getFeedObject(feedId: string)"),
  feedSetProject: z.tuple([text]).describe("feedSetProject(params: JSON string)"),
  updateFeed: z.tuple([text]).describe("updateFeed(params: JSON string)"),
  deleteFeed: z.tuple([text]).describe("deleteFeed(params: JSON string)"),
} as const;

export type SdkDevtoolsMethod = keyof typeof sdkDevtoolsCallArguments;
export type SdkDevtoolsArgs<M extends SdkDevtoolsMethod> = z.input<(typeof sdkDevtoolsCallArguments)[M]>;
export const sdkDevtoolsMethods = Object.entries(sdkDevtoolsCallArguments).map(([name, schema]) => ({
  name: name as SdkDevtoolsMethod,
  signature: schema.description!,
}));

const callEnvelope = z.object({
  method: z.enum(Object.keys(sdkDevtoolsCallArguments) as [SdkDevtoolsMethod, ...SdkDevtoolsMethod[]]),
  args: z.array(z.unknown()),
}).strict();

/** Validate again in Main; Renderer/preload validation is only an early error. */
export function parseSdkDevtoolsCall(raw: unknown) {
  const command = callEnvelope.parse(raw);
  return { method: command.method, args: sdkDevtoolsCallArguments[command.method].parse(command.args) };
}
