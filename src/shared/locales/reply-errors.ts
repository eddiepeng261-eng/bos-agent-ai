export const concurrentSessionLimit = 8;

export const replyErrorsZh = {
  concurrent_session_limit: `最多可同时运行 ${concurrentSessionLimit} 个会话。请等待一个会话结束后，重新发送这条消息以重试。`,
  empty_reply: "本轮未生成回复。你可以重新发送，或切换模型后重试。",
  chatGptQuota: "当前 ChatGPT 账号的使用额度已达上限。请检查账号额度，待恢复后重试，或切换可用的模型连接。",
  quota: "模型服务额度不足或已达用量上限。请检查账号额度或余额，或切换可用的模型连接。",
  rate_limit: "模型服务请求过于频繁，已被限流。请稍后重试，或切换可用的模型连接。",
  authentication: "模型服务身份验证失败。请重新授权账号或检查 API Key。",
  context_limit: "本次请求超过模型的上下文长度限制。请减少输入或附件内容，或新建聊天后重试。",
  access_blocked: "模型服务拦截了本次请求。请检查网络或 VPN 设置后重试，或切换模型。",
  permission: "模型服务拒绝访问。请检查账号、模型及服务权限。",
  upstream: "模型服务暂时不可用。请稍后重试，或切换可用的模型连接。",
};

export const replyErrorsEn = {
  concurrent_session_limit: `You’ve reached the limit of ${concurrentSessionLimit} concurrent sessions. Wait for a session to finish, then resend your message.`,
  empty_reply: "This turn did not produce a reply. Send your message again or switch models and retry.",
  chatGptQuota: "The current ChatGPT account has reached its usage limit. Check the account’s quota, retry after it resets, or switch to an available model connection.",
  quota: "The model service has insufficient credits or has reached its usage limit. Check the account’s quota or balance, or switch to an available model connection.",
  rate_limit: "The model service is rate limiting requests. Retry later or switch to an available model connection.",
  authentication: "Authentication with the model service failed. Authorize the account again or check the API key.",
  context_limit: "This request exceeds the model’s context limit. Reduce the input or attachments, or start a new chat and retry.",
  access_blocked: "The model service blocked this request. Check your network or VPN settings and retry, or switch models.",
  permission: "The model service denied access. Check the account, model, and service permissions.",
  upstream: "The model service is temporarily unavailable. Retry later or switch to an available model connection.",
};

export const replyErrorsJa = {
  concurrent_session_limit: `同時に実行できるセッションは ${concurrentSessionLimit} 件までです。いずれかのセッションが終了してから、メッセージを再送信してください。`,
  empty_reply: "このターンでは応答が生成されませんでした。メッセージを再送信するか、モデルを切り替えて再試行してください。",
  chatGptQuota: "現在の ChatGPT アカウントは利用上限に達しています。利用枠を確認し、回復後に再試行するか、利用可能なモデル接続に切り替えてください。",
  quota: "モデルサービスの残高が不足しているか、利用上限に達しています。利用枠や残高を確認するか、利用可能なモデル接続に切り替えてください。",
  rate_limit: "モデルサービスへのリクエストが多すぎるため、制限されています。時間をおいて再試行するか、利用可能なモデル接続に切り替えてください。",
  authentication: "モデルサービスの認証に失敗しました。アカウントを再認証するか、API キーを確認してください。",
  context_limit: "リクエストがモデルのコンテキスト上限を超えています。入力や添付内容を減らすか、新しいチャットで再試行してください。",
  access_blocked: "モデルサービスがこのリクエストをブロックしました。ネットワークや VPN の設定を確認して再試行するか、モデルを切り替えてください。",
  permission: "モデルサービスへのアクセスが拒否されました。アカウント、モデル、サービスの権限を確認してください。",
  upstream: "モデルサービスは一時的に利用できません。時間をおいて再試行するか、利用可能なモデル接続に切り替えてください。",
};
