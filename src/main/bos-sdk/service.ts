import type { SdkArgs, SdkMethod, SdkOutput } from "./binding-contract";
import type { SdkMessageHistory } from "./message-history";
import type { SdkFeedIdentities } from "./feed-identities";
import type { SdkPushDispatcher } from "./push";
import type { SdkFeeds } from "./feeds";
import type { SdkSubagentThreads } from "./subagent-threads";
import type { SdkMessageReads } from "./message-reads";
import type { SdkProjectAction } from "../../shared/enums/sdk";

/** Types used to interpret records from earlier desktop editions. */
export interface BosSdk {
  readonly pushes: SdkPushDispatcher;
  readonly feedIds: SdkFeedIdentities;
  readonly feeds: SdkFeeds;
  readonly history: SdkMessageHistory;
  readonly reads: SdkMessageReads;
  readonly subagentThreads: SdkSubagentThreads;
  loginState(): Promise<{
    loggedIn: boolean;
    deviceId: string;
    pcBindingId?: string;
  }>;
  projectList(deviceId: string, page: number, pageSize: number): Promise<string>;
  projectCall(action: Exclude<SdkProjectAction, typeof SdkProjectAction.List>, params: string): Promise<string>;
  supportsProjectUpdate(): boolean;
  refreshProjects(): Promise<boolean>;
  setUiChatWork(chatWork: 1 | 2): Promise<boolean>;
  resourceCall<K extends "uploadResource" | "downloadUploadedFile" | "sendImage" | "sendFile" | "sendVideo" | "sendVideoFile" | "createGroupChatReal">(method: K, ...args: SdkArgs<K>): Promise<SdkOutput<K>>;
  sendResourceText(params: string): Promise<boolean>;
  createGroupChat(params: string): Promise<string>;
  getArchiveFeedCount(chatWork: 0 | 1 | 2): Promise<number>;
  getArchiveFeed(chatWork: 0 | 1 | 2, position: number): Promise<string>;
  withUiScope<T>(mode: 1 | 2, read: () => Promise<T>, force?: boolean): Promise<T>;
  getPinnedProjectCount(): Promise<number>;
  supportsPinnedProjects(): boolean;
  getPinnedProject(position: number): Promise<string>;
  getPinnedFeedCount(): Promise<number>;
  getPinnedFeed(position: number): Promise<string>;
  getRecentFeedCount(type: 1 | 2): Promise<number>;
  getRecentFeed(position: number, type: 1 | 2): Promise<string>;
  getFeedCount(projectId: string, chatWork: 0 | 1 | 2): Promise<number>;
  getFeed(position: number, projectId: string, chatWork: 0 | 1 | 2): Promise<string>;
  getFeedIndex(projectId: string, feedId: string, chatWork: 0 | 1 | 2): Promise<number>;
  getCommonFeedIndex(projectId: string, feedId: string, chatWork: 0 | 1 | 2): Promise<string>;
  projectFeedListLocal(projectId: string, includeArchive: boolean, chatWork: 0 | 1 | 2): Promise<string>;
  feedSetProject(params: string): Promise<string>;
  deleteFeed(params: string): Promise<boolean>;
  updateFeed(params: string): Promise<boolean>;
  updateGroup(params: string): Promise<boolean>;
  getFeedObject(feedId: string): Promise<string>;
  sdkCall<K extends SdkMethod>(key: K, ...args: SdkArgs<K>): Promise<SdkOutput<K>>;
}
