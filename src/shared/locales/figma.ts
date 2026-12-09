export const figmaZh = {
  title: "Figma",
  description:
    "通过个人访问令牌读取你提供链接的设计。工作模式中的模型会使用内置工具读取，无需配置 MCP。",
  connect: "连接 Figma",
  replace: "替换令牌",
  verify: "重新验证",
  disconnect: "断开连接",
  configured: "已配置",
  verified: "凭据已验证",
  notConfigured: "尚未连接 Figma",
  loading: "正在读取连接状态…",
  permissions: "账号验证不代表设计文件可读；文件权限会在实际读取时检查。",
  instructions:
    "在 Figma 的 Settings → Security → Personal access tokens 中创建令牌，勾选 file_content:read 和 current_user:read，然后粘贴到下方。",
  token: "个人访问令牌",
  save: "验证并保存",
  cancel: "取消",
  open: "打开 Figma",
  retry: "重试",
  working: "正在验证…",
  storage:
    "令牌以加密记录保存在本机应用数据目录中。过期或撤销后需要重新生成；断开连接只删除 Bosagent 本机凭据。",
  usage:
    "连接后，在工作模式中发送 Figma Design 链接和需求。模型读取的图片与设计信息会提供给当前模型服务。",
  verifiedAt: "上次验证：{{time}}",
  disconnected: "已删除本机 Figma 凭据。",
  errors: {
    figma_not_configured: "请先连接 Figma。",
    invalid_link: "Figma 链接格式无效。",
    permission_denied:
      "Figma 拒绝访问。请检查令牌有效性和 current_user:read 权限；读取设计还需要 file_content:read 及文件访问权限。",
    not_found: "文件或节点不存在，或当前账号无法访问。",
    rate_limited: "Figma API 已限流，请稍后重试。",
    render_failed: "Figma 未能导出图片。",
    too_large: "设计数据超出限制，请选择更小的画板。",
    network_failed: "Figma 请求失败，请检查网络后重试。",
    timed_out: "Figma 请求超时，请重试。",
    cancelled: "操作已取消。",
    conflict: "连接已改变，请刷新后重试。",
    busy: "其他 Figma 操作正在进行，请稍后重试。",
    secure_storage_failed: "无法读取本地凭据文件。请重试读取或打开问题诊断保存诊断记录。",
  },
};
export const figmaEn: typeof figmaZh = {
  title: "Figma",
  description:
    "Read designs from the links you provide using a personal access token. Work uses a built-in tool; MCP configuration is not required.",
  connect: "Connect Figma",
  replace: "Replace token",
  verify: "Verify again",
  disconnect: "Disconnect",
  configured: "Configured",
  verified: "Credential verified",
  notConfigured: "Figma is not connected",
  loading: "Loading connection…",
  permissions:
    "Account verification does not verify access to design files. File permissions are checked when reading a design.",
  instructions:
    "In Figma, open Settings → Security → Personal access tokens. Create a token with file_content:read and current_user:read, then paste it below.",
  token: "Personal access token",
  save: "Verify and save",
  cancel: "Cancel",
  open: "Open Figma",
  retry: "Retry",
  working: "Verifying…",
  storage:
    "Your token is protected by the system credential vault on this computer. Replace it when expired or revoked. Disconnecting only removes Bosagent's local credential.",
  usage:
    "Once connected, send a Figma Design link and your request in Work. Retrieved images and design data are sent to the current model service.",
  verifiedAt: "Last verified: {{time}}",
  disconnected: "The local Figma credential was removed.",
  errors: {
    figma_not_configured: "Connect Figma first.",
    invalid_link: "Invalid Figma design link.",
    permission_denied:
      "Figma denied access. Check the token and current_user:read scope. Reading designs also requires file_content:read and access to the file.",
    not_found:
      "The file or node does not exist, or this account cannot access it.",
    rate_limited: "The Figma API rate limit was reached. Try again later.",
    render_failed: "Figma could not render the image.",
    too_large: "The design exceeds the size limit. Choose a smaller frame.",
    network_failed: "Figma request failed. Check your network and retry.",
    timed_out: "The Figma request timed out. Retry.",
    cancelled: "Operation cancelled.",
    conflict: "The connection changed. Refresh and retry.",
    busy: "Another Figma operation is in progress. Try again later.",
    secure_storage_failed:
      "Cannot access the system credential vault. Check keychain permissions.",
  },
};
