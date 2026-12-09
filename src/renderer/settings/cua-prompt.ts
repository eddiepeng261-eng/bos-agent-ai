import type { Workspace, WorkspaceCommand } from "../../shared/workspace";

/**
 * The request a configuration Work starts with. It is deliberately a plain
 * string: Main has no new run engine, no shell and no permission shortcut.
 * The structure follows the reference integration's proven configuration
 * assistant: verify before changing, keep the install recoverable, and never
 * report a grant or a live preview that was not actually observed.
 */
export function cuaConfigurationPrompt(
  platform: string,
  checkUpdates = false,
): string {
  const macos = platform === "macOS";
  const windows = platform === "Windows";
  // An unknown host must not turn into "verify the system is —". The assistant
  // is told to detect the platform itself instead of trusting a placeholder.
  const known = macos || windows || platform === "Linux";
  const system = known
    ? `当前系统是 ${platform}${macos ? " 且版本 ≥ macOS 14" : ""}`
    : "真实系统类型（用一条命令自行确认，不要假设）";
  // Each platform's documented install entry point; never a invented one.
  const install = macos
    ? "`curl -fsSL https://cua.ai/driver/install.sh | /bin/bash -s -- --require-signature --no-modify-path`"
    : windows
      ? "`irm https://cua.ai/driver/install.ps1 | iex`（需要固定路径时用 `-NoPathUpdate`，需要时用 `-RequireSignature`）"
      : "`curl -fsSL https://cua.ai/driver/install.sh | /bin/bash -s -- --require-signature --no-modify-path`";
  const permissionStep = macos
    ? `8. 安装后用该绝对路径运行 \`permissions grant\`，由我在「系统设置 → 隐私与安全性」开启 CuaDriver 的**辅助功能**与**屏幕录制**，并按系统提示重新打开应用。`
    : windows
      ? "8. 不需要 macOS 式系统权限条目：Windows 下按安装器结果确认。若安装器注册了登录自启动任务，需说明它会随登录运行 `cua-driver serve`，并征得我同意后再执行 `-AutoStart`。"
      : "8. 不要求 macOS 式系统权限：Linux 的权限取决于会话类型。若当前是 Wayland 且 Driver 报告 portal 能力缺失，明确记录为限制，不要改用其他自动化工具代替。";
  const permissionVerify = macos
    ? "9. 用 `permissions status` 核验。**不把安装完成当成已授权。** 需要我操作时清楚说明缺哪一项并等待我回复，不要循环轮询。"
    : "9. **不把安装完成当成可用。** 需要我操作时清楚说明缺哪一项并等待我回复，不要循环轮询。";
  return [
    `请作为 BosAgent 的 Computer Use 配置助手，实际帮我完成配置，不要只列命令。遵循当前会话权限模式，复用已有环境，不修改业务项目代码。先列出当前阶段，随后实际执行；每个等待用户授权或需要重启的节点，先在本会话写清已完成、缺少的权限与下一步。用户可在设置中点击“继续配置”回到本任务，恢复后先重新检测，不能重放结果未知的操作。`,
    "",
    "## 先核实环境",
    `1. 确认${system}；无法确认或不在支持范围就停止并说明原因。`,
    `2. 检查 \`command -v cua-driver\`(Windows 为 \`where cua-driver\`)${macos ? " 与 `~/.local/bin/cua-driver`，并检查 `/Applications/CuaDriver.app`" : windows ? "，并检查 `%LOCALAPPDATA%\\Programs\\Cua\\cua-driver\\bin\\cua-driver.exe`" : " 与 `~/.local/bin/cua-driver`、`~/.cua-driver/packages/current/cua-driver`"}。已有可用 Driver 时不重装、不无故升级。`,
    "3. 先读取用户主目录 `.bosagent/computer-use/computer-use.md` 中已有的配置记录；记录仅供参考，不能证明 Driver 当前可用或权限有效。文件不存在时继续；读取失败则说明原因。只在这次配置流程检查环境，不要读整套官方指南，也不要每次都跑 version/doctor。",
    "",
    "## 安装与签名",
    ...(checkUpdates
      ? [
          "检查官方稳定版更新并比较当前版本。若需要升级，先说明升级内容、影响与恢复方式，再按当前审批流程执行；无更新则保留现有安装。",
        ]
      : []),
    "4. 需要安装时读取官方安装说明 https://cua.ai/docs/cua-driver/quickstart 和当前平台安装器参数。",
    `5. 当前平台的官方安装命令：${install}。${macos ? "缺 `cosign` 时，已有 Homebrew 才用 `brew install cosign`；否则按 Sigstore 官方方式准备，不要为此安装整套开发工具。" : ""}`,
    "6. 下载失败时区分网络、代理、架构和签名原因；仅在当前下载进程使用已核验的临时代理并恢复环境，不修改系统代理。**不要跳过签名验证。**",
    `7. 保留真实可执行文件绝对路径，不修改 shell 配置或永久 PATH${windows ? "（包括用户级 PATH 与登录自启动任务）" : ""}。执行安装前先说明它会实际改动什么（含可能影响已有 daemon）。`,
    "",
    "## 系统权限（由我操作，不由你代做）",
    permissionStep,
    permissionVerify,
    `10. ${macos ? "复用签名 CuaDriver.app 的服务身份；**不要换成临时编译的二进制绕过授权**。" : "复用官方安装的签名二进制；**不要换成临时编译的二进制或自行提权运行**。"}`,
    "",
    "## 操作验证（必须分别核验）",
    "11. 核验 daemon 的启动与后续会话可用性；结束时只结束本次测试 session，**不停止共享服务**。从未询问过电脑控制权限时，首次 computer 调用由 BosAgent 展示一次授权卡并保存同意，后续调用复用；如果用户曾主动关闭，说明需在设置 → Computer Use 打开“允许控制电脑应用”，不要反复调用等待自动弹卡；不要另发问卷重复确认，也不要搜索或修改应用数据库、desktop.json 或授权文件来开启权限。",
    "12. 用 `computer` 工具 `list_windows` 取得计算器的实际窗口，在计算器里执行 **6 × 7**，从最新观察读回 **42**，并用 `screenshot` 取得结果图。",
    "13. 截图成功、输入成功、计算结果正确要**分别核验**。如果当前模型不能看图且没有可用视觉助手，明确报告，不能假装完成视觉验收。",
    "14. 把截图保存在本会话工作目录，并用 Markdown 图片展示给我。",
    "",
    "## 预览与边界（可选，不阻断安装或操作验证）",
    `15. 用 \`computer\` 的 \`preview\`（\`mode:"show"\`，\`targetRef\` 取自已观察的窗口）触发右侧 Computer Use 预览。${macos ? "缺 BosAgent 录屏权限时，使用「设置 → Computer Use → BosAgent 屏幕录制 → 请求权限」，由应用请求并打开系统设置，我只需打开对应开关；不要让我手动添加应用。**CuaDriver 的 `permissions status` 不能证明 BosAgent 已获屏幕录制授权**，两者分别核验。已经开启的权限不重复请求。" : `当前平台没有 macOS 式录屏授权条目；预览使用截图刷新，不会提供实时流，不要把它描述成实时预览。`}`,
    "16. 区分「工具调用成功」「截图回退可用」「原生流已验证」：只有 show 成功或一张预览图**不能证明实时流成功**。无法读取流状态时请我确认预览表现，并把实时预览标为待验证。",
    '17. 验证结束调用 `preview` 的 `mode:"finish"`，只结束测试 session。缺少实时预览授权或预览失败时保留可用的 Driver 操作，不为此反复安装；用户暂缓预览时将它单列为未验证，先完成其余配置。',
    "",
    "## 记录",
    "18. 完成后在用户主目录 `.bosagent/computer-use/computer-use.md` 保存简短配置记录（已有内容先读后合并）：系统、Driver 绝对路径、版本、启动方式、已验证能力、验证时间、截图证据路径、未完成项。",
    "19. 记录中**必须保留一行 `driver_path: <实际可执行文件绝对路径>`**，只写路径，不附带命令参数；已有该字段则原位更新，避免多个冲突路径。",
    "20. 不要保存密钥、PID、窗口 ID 或可过期的元素 token。该记录供后续任务复用，旧记录不是实时健康证明。",
    "21. 不要修改项目 AGENTS.md 或已有用户指令。",
    "",
    "任何一步没通过，明确告诉我卡在哪一步，不要声称已经配置完成。",
  ].join("\n");
}


/** Only the existing workspace command and durable composer are needed. */
type ConfigureDesktop = {
  workspaceAction(command: WorkspaceCommand): Promise<Workspace | undefined>;
  updateDraft(key: string, text: string, options?: { sync?: boolean; persist?: boolean }): void;
};

/** Prepare an isolated, recoverable configuration Work; explicit confirmation gates sending. */
export async function prefillCuaConfiguration(input: {
  desktop: ConfigureDesktop;
  platform: string;
  checkUpdates?: boolean;
}): Promise<string> {
  const workspace = await input.desktop.workspaceAction({
    action: "create", cwd: null, purpose: "computer-use-setup",
  });
  const id = workspace?.createdSessionId;
  if (!id) throw new Error("未能创建独立的 Computer Use 任务，原草稿保持不变。");
  input.desktop.updateDraft(id, cuaConfigurationPrompt(input.platform, input.checkUpdates), { sync: true });
  return id;
}
