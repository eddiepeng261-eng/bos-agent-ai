import type { SdkMessageWindow } from "./message-window-types";

export interface BosSdkBinding {
  projectList?(pcDeviceId: string, page: number, pageSize: number): Promise<string>;
  projectListUnpinnedByType?(
    pcDeviceId: string, chatWork: 0 | 1 | 2, page: number, pageSize: number,
  ): Promise<string>;
  projectCreate?(params: string): Promise<string>;
  projectUpdate?(params: string): Promise<string>;
  projectDelete?(params: string): Promise<string>;
  projectRefresh?(): Promise<boolean>;
  setUiChatWork?(chatWork: 1 | 2): Promise<boolean>;
  createGroupChat?(params: string): Promise<string>;
  createGroupChatReal?(params: string): Promise<string>;
  uploadResource?(params: string): Promise<string>;
  downloadUploadedFile?(params: string): Promise<string>;
  getFile?(url: string, messageId: string): Promise<string>;
  sendImage?(params: string): Promise<boolean>;
  sendFile?(params: string): Promise<boolean>;
  sendVideo?(params: string): Promise<string>;
  sendVideoFile?(params: string): Promise<boolean>;
  getPinnedProjectCount?(): Promise<number>;
  getPinnedProject?(position: number): Promise<string>;
  getPinnedFeedCount?(): Promise<number>;
  getPinnedFeed?(position: number): Promise<string>;
  getRecentFeedCount?(type: 1 | 2): Promise<number>;
  getRecentFeed?(position: number, type: 1 | 2): Promise<string>;
  getArchiveFeedCount?(chatWork: 0 | 1 | 2): Promise<number>;
  getArchiveFeed?(chatWork: 0 | 1 | 2, position: number): Promise<string>;
  getFeedCount?(projectId: string, chatWork: 0 | 1 | 2): Promise<number>;
  getFeed?(
    position: number,
    projectId: string,
    chatWork: 0 | 1 | 2,
  ): Promise<string>;
  getFeedIndex?(
    projectId: string,
    feedId: string,
    chatWork: 0 | 1 | 2,
  ): Promise<number>;
  getCommonFeedIndex?(
    projectId: string,
    feedId: string,
    chatWork: 0 | 1 | 2,
  ): Promise<string>;
  projectFeedListLocal?(
    projectId: string,
    includeArchive: boolean,
    chatWork: 0 | 1 | 2,
  ): Promise<string>;
  searchFeedCandidates?(params: string): Promise<string>;
  getFeedObject?(feedId: string): Promise<string>;
  getAgentSender?(agentRef: string): Promise<string>;
  createThinkingThread?(mainFeedId: string, messageId: string): Promise<string>;
  getFeedByMessage?(mainFeedId: string, messageId: string): Promise<string>;
  getFeedByThreadId?(threadId: string): Promise<string>;
  getFeedThreads?(params: string): Promise<string>;
  readFeedMessage?(feedId: string, positions: string): Promise<boolean>;
  readToBottom?(feedId: string): Promise<void>;
  initialMessages?(feedId: string): Promise<SdkMessageWindow>;
  jumpMessages?(feedId: string, target?: {id: string; position: number}): Promise<SdkMessageWindow>;
  moreMessages?(
    feedId: string,
    position: number,
    before: boolean,
  ): Promise<SdkMessageWindow>;
  feedSetProject?(params: string): Promise<string>;
  updateFeed?(params: string): Promise<boolean>;
  updateGroup?(params: string): Promise<boolean>;
  deleteFeed?(params: string): Promise<boolean>;
  sendTextMessage?(params: string): Promise<boolean>;
  getSingleMessage?(
    feedId: string,
    position: number,
    messageId: string,
  ): Promise<string>;
}

export type SdkMethod = keyof BosSdkBinding;
export type SdkArgs<K extends SdkMethod> = Parameters<
  NonNullable<BosSdkBinding[K]>
>;
export type SdkOutput<K extends SdkMethod> = Awaited<
  ReturnType<NonNullable<BosSdkBinding[K]>>
>;
