import type { Dictionary } from "./zh-CN";

export const mcpJa = {
  endpointNoCommand: "コマンドが未入力です",
  endpointNoUrl: "URL が未入力です",
  oauthBadges: {
    logged_out: "未ログイン",
    authorizing: "認証中…",
    logged_in: "ログイン済み",
    needs_reauth: "再認証が必要です",
    error: "認証に失敗しました",
  },
  loading: "MCP 設定を読み込み中…",
  loadFailed: "MCP 設定またはおすすめのサービスを読み込めませんでした。",
  retry: "再試行",
  intro:
    "設定は BosAgent 専用のデータフォルダーに保存されます。stdio は管理対象の OMP プロセスで実行されます。実行ファイルを指定しても、そのインストール先の書き込み権限は付与されません。HTTP は入力したアドレスに接続します。",
  noServers: "MCP サーバーがありません",
  noServersHint:
    "サーバーを追加すると、会話でモデルが MCP 経由で外部ツールを利用できます。",
  addServer: "サーバーを追加",
  search: "サーバーを検索…",
  refresh: "サーバー一覧を更新",
  noMatches: "一致するサーバーがありません。",
  configuredServers: "設定済みのサーバー",
  add: "追加",
  serversAria: "MCP サーバー",
  enabled: "有効",
  disabled: "無効",
  hasSecrets: "シークレットあり",
  browserOpened:
    "ブラウザーでログインを完了してください。完了するとこの画面が自動で更新されます。",
  browserLoginTitle: "ブラウザーでログイン",
  loggedIn: "ログインしました。",
  login: "ログイン",
  reauthorize: "再認証",
  cancelledAuth: "認証をキャンセルしました。",
  cancelAuth: "認証をキャンセル",
  loggedOut: "ログアウトしました。",
  logout: "ログアウト",
  testConnection: "接続をテスト",
  test: "テスト",
  enable: "有効にする",
  disable: "無効にする",
  edit: "編集",
  editServerTitle: "サーバーを編集",
  addServerTitle: "MCP サーバーを追加",
  nameLabel: "名前",
  transportLabel: "接続方式",
  transportHttp: "HTTP（Streamable HTTP）",
  transportStdio: "ローカルコマンド（stdio）",
  urlLabel: "サーバー URL",
  commandLabel: "コマンド",
  argsLabel: "引数（1 行に 1 つ）",
  authModeLabel: "認証方法",
  authModeNone: "認証なし",
  authModeOAuth: "OAuth 2.1 ログイン",
  authModeOAuthHint:
    "保存後、サーバー一覧で「ログイン」を選択してください。BosAgent はトークンをこの端末で暗号化して保存し、自動で更新します。Authorization ヘッダーは OAuth が設定します。",
  authModeNoneHint:
    "サーバーに認証情報が必要な場合は、「詳細設定」で追加してください。",
  advancedOptions: "詳細設定",
  envLabel: "環境変数（機密情報を除く、KEY=value）",
  secretEnvLabel:
    "シークレット環境変数（端末で暗号化。空欄の場合は保存済みの値を使用）",
  headersLabel: "HTTP ヘッダー（機密情報を除く）",
  secretHeadersLabel: "シークレットヘッダー（端末で暗号化）",
  headerPlaceholder: "X-API-Key=...（Authorization は無視されます）",
  enabledToggle: "このサーバーを有効にする",
  save: "保存",
  testConnectionButton: "接続をテスト",
  cancel: "キャンセル",
  probeOk: "接続に成功しました",
  probeFailed: "接続に失敗しました",
  testingConnection: "テスト中…",
  probeToolCount_zero: "ツールが見つかりませんでした",
  probeToolCount_one: "{{count, number}} 件のツールが見つかりました",
  probeToolCount_other: "{{count, number}} 件のツールが見つかりました",
  probeViewTools: "ツールを表示",
  probeToolList: "利用可能なツール",
  probeToolLimit: "最初の {{count, number}} 件のツールを表示しています。",
  probeErrors: {
    cancelled: "接続テストをキャンセルしました。",
    timedOut:
      "接続がタイムアウトしました。サーバーのアドレスまたは起動コマンドを確認してください。",
    commandNotFound:
      "実行ファイルが見つかりません。絶対パスを入力して再試行してください。",
    accessDenied:
      "サーバーがアクセスを拒否しました。認証情報を確認するか、再ログインしてください。",
    unreachable:
      "MCP サーバーに接続できません。ネットワークとサーバーのアドレスを確認してください。",
    failed: "サーバーの設定を確認して再試行してください。",
    unavailable: "接続テストを実行できませんでした。再試行してください。",
    unsupportedAuth:
      "この OMP 認証設定では、BosAgent から接続をテストできません。",
    saveBeforeOAuth:
      "サーバーのアドレスを保存し、OAuth でログインしてからテストしてください。",
    oauthRequired: "OAuth でログインしてから接続をテストしてください。",
  },
  applyHint: "保存しました。次に Work を実行すると設定が反映されます。",
  removeTitle: "{{name}} を削除しますか？",
  removeServer: "サーバーを削除",
  removeBody: "BosAgent からサーバーの設定を削除します。後で再追加できます。",
  removeDraftHint: "このサーバーの未保存の変更も破棄されます。",
  removeFailed:
    "削除を確認できませんでした。設定を確認してから再試行してください。",
  configurationChanged:
    "設定が変更されました。このダイアログを閉じて設定を確認してから削除してください。",
  saveUnconfirmed: "設定が保存されたか確認できませんでした。",
  discardTitle: "未保存の変更を破棄しますか？",
  discardBody: "保存済みの設定はそのまま使用されます。",
  keepEditing: "編集を続ける",
  discardChanges: "変更を破棄",
  unsavedChanges: "未保存の変更あり",
  validation: {
    nameRequired: "サーバー名を入力してください。",
    nameInvalid:
      "名前は半角英字で始め、半角英数字、アンダースコア、ハイフンのみを使ってください。",
    urlRequired: "サーバーの URL を入力してください。",
    urlInvalid:
      "有効な HTTP または HTTPS の URL を入力してください。例 http://127.0.0.1:52222/mcp/",
    commandRequired: "起動コマンドを入力してください。",
    envOnlyForStdio:
      "HTTP 接続では環境変数を消去し、HTTP ヘッダーを使ってください。",
    headersOnlyForHttp:
      "ローカルコマンドでは HTTP ヘッダーを消去し、環境変数を使ってください。",
  },
} satisfies Dictionary["mcp"];
