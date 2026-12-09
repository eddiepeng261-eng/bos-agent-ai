// SDK adapter vocabulary and native/protocol values. Sources:
// bos-sdk/include/base.h, callback.hpp, pc_binding.h and pc_unbind.h.
// Keep wire values unchanged; application phases belong in main.ts.
export const SdkDesktopPlatform = {
  MacOS: "macos",
  MacOSIntel: "macos_intel",
  Windows: "win",
  Linux: "linux",
} as const;
export type SdkDesktopPlatform =
  (typeof SdkDesktopPlatform)[keyof typeof SdkDesktopPlatform];

// Channel 0 host callbacks: SDK contract revised 2026-10-22.
// Renumbering is breaking: never alias old callback numbers.
// Keep unknown callbacks visible for compatibility with newer SDK versions.
export const SdkCallbackType = {
  RefreshFeeds: 1,
  UpdateFeeds: 2,
  CreateMessages: 3,
  UpdateLoginUser: 4,
  ImDataSyncStatus: 5,
  SessionExpired: 6,
  AuthDeviceCode: 7,
  UploadProgress: 8,
  FunctionError: 9,
  RefreshMessageList: 10,
  GetDeviceCode: 11,
  GetFile: 12,
  DeleteUserVerifyCode: 13,
  ReplaceLocalFeed: 14,
  DownloadProgress: 15,
  DeleteFeed: 16,
  UpdateUnreadCount: 17,
  RefreshFeedThreads: 18,
  UserLoginScan: 19,
  UserLoginSuccess: 20,
  DeviceCodeExpired: 21,
  ReactionNotification: 22,
  NetworkStatus: 23,
  DeviceCodeScanned: 24,
  CheckNetworkReachable: 25,
  FailMsgNotice: 26,
  DeviceQuantityExceed: 27,
  SearchResultUpdate: 28,
  RefreshExtendSetting: 29,
  RefreshGroupMember: 30,
  Draft: 31,
  RefreshProjects: 32,
  PcUnbound: 33,
  DeviceListUpdated: 34,
  PcCommand: 35,
  DevicePresenceChanged: 36,
  SettingChanged: 37,
  PcBindingConfirm: 38,
  RefreshPinnedFeeds: 40,
  PcBindingCancelled: 41,
  VersionUpdate: 100,
} as const;

const callbackNames = new Map<number, string>(
  Object.entries(SdkCallbackType).map(([name, value]) => [value, name]),
);
export function sdkCallbackLabel(type: number): string {
  return `${callbackNames.get(type) ?? "Unknown"} (${type})`;
}

export const SdkInitResult = {
  Ok: 0,
  InvalidParameters: -1,
  InvalidPath: -2,
  PartialInitialization: -4,
} as const;

export const SdkBindingError = {
  LocalCleanupFailed: -5,
  ActiveRound: 60201,
  QrcodeExpired: 60202,
  CodeExpired: 60205,
  AttemptsExhausted: 60206,
  AlreadyBound: 60210,
} as const;

export const SdkBindingStatus = {
  WaitingScan: 1,
  WaitingCode: 2,
  Completed: 3,
  Cancelled: 4,
  Expired: 5,
  Locked: 6,
  WaitingPcConfirmation: 7,
} as const;

export const SdkUnbindStatus = {
  Cleaning: 1,
  Completed: 2,
  NeedsAttention: 3,
} as const;

export const SdkBindingAction = {
  Qrcode: "qrcode",
  Unbind: "unbind",
  Confirm: "confirm",
  Cancel: "cancel-round",
  AppList: "app-list",
  Authorize: "authorize",
} as const;
export type SdkBindingAction =
  (typeof SdkBindingAction)[keyof typeof SdkBindingAction];

export const SdkResultCode = { Ok: 0 } as const;

export const SdkProjectAction = {
  List: "project_list_local",
  Create: "project_create",
  Update: "project_update",
  Delete: "project_delete",
} as const;
export type SdkProjectAction =
  (typeof SdkProjectAction)[keyof typeof SdkProjectAction];
export const SdkProjectStatus = { Active: 1, Deleted: 2 } as const;

export const SdkFeedAction = {
  Update: "update_feed",
  Create: "create_group_chat",
  Count: "get_feed_count",
  GetAt: "get_feed",
  Index: "get_feed_index",
  CommonIndex: "get_common_feed_index",
  ProjectListLocal: "project_feed_list_local",
  Detail: "get_feed_object",
} as const;
export type SdkFeedAction = (typeof SdkFeedAction)[keyof typeof SdkFeedAction];

/** SDK settings scope and local synchronization status; never confuse these with permission tiers. */
export const SdkSettingScope = { Local: 0, User: 1, Device: 2 } as const;
export const SdkSettingSyncState = {
  LocalOnly: 0,
  Pending: 1,
  Synced: 2,
} as const;
