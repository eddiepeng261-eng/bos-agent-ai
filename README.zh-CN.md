# BosAgent Local — 开源本地 AI 智能体桌面工作区

[English](README.md) · [中文官网](https://bosagent.cn/) · [Global Website](https://bosagent.ai/) · [官方下载](https://bosagent.cn/download) · [使用文档](https://bosagent.cn/docs) · [安全机制](https://bosagent.cn/security)

**BosAgent Local** 是 [BosAgent - AI 智能助手](https://bosagent.cn/) 的 MIT 开源本地桌面核心，基于 Electron、React 和 TypeScript 构建。你可以在自己的电脑上运行**本地 AI 智能体工作台**，直接管理项目目录与编码/工作流任务，并按需接入自己的模型服务（支持 Claude、GPT、Gemini、DeepSeek、通义千问 Qwen、Ollama 或任意 OpenAI 兼容端点）。应用随包携带固定版本的 Bun 和 Oh My Pi 运行时。

> 如需免编译官方安装包、端到端加密（E2EE）手机端远程控制与单次安全审批（iOS / Android）或团队协作能力，请访问 [BosAgent - AI 智能助手 中文官网](https://bosagent.cn/)（[海外官网 BosAgent](https://bosagent.ai/)）。

## 核心能力

- **本地项目工作区**：在本机目录中直接开展 Chat 与 Work 双模式任务，会话记录与配置全部保存在本地数据目录。
- **自带模型与密钥（BYO）**：自由接入主流云端模型 API、OpenAI 兼容中转或本地 Ollama 模型。
- **可扩展智能体工具链**：内置 Skills、Experts、MCP 扩展、定时任务、浏览器与桌面操控、个人与项目分层记忆。
- **文件与交付审阅**：支持在工作区内直接查看代码改动及 Office / PDF 本地预览。
- **跨平台桌面端**：覆盖 macOS（Apple Silicon / Intel）、Windows x64 与 Linux x64（glibc）。

## 本地打包

准备 Node.js 22.x（至少 22.19）和 Yarn Classic 1.22.22。在希望运行应用的电脑上，从仓库根目录执行以下命令。首次构建需要联网获取 npm 依赖、Electron、Bun 和打包工具。

```sh
yarn install --frozen-lockfile
yarn pack:local
```

在 `release/` 下打开对应平台的应用目录。macOS 的产物是 `BosAgent Local.app`，Windows 和 Linux 可在展开目录中直接启动可执行文件。复制应用时请保留整个目录。macOS 使用本机临时签名，打包无需开发者证书或发布账号。

运行时清单提供 macOS arm64、macOS x64、Windows x64 和 Linux x64（glibc）配置。已在 macOS arm64 验证打包、启动，以及通过本机测试模型服务完成一轮对话。

## 第一次使用

打开应用，从欢迎页进入模型设置，选择服务商或填写自己的 OpenAI 兼容端点、模型 ID 和 API 密钥。也可以跳过引导，稍后在设置中添加连接。会话和配置保存在应用专用的本地数据目录中。发送消息时，选定的模型服务会收到请求内容。

在设置的模型页面连接自己的模型服务。Chat 和 Work 会话保存在本机，问题诊断可导出本地 ZIP。更新时从新版源码重新打包即可。

## 架构与专题指南

- **[开源本地核心 vs 完整版功能对比](https://bosagent.cn/open-source)**：MIT 开源桌面核心与官方签名安装包 + 手机端加密协同的能力边界对照。
- **[本地 Ollama 桌面编程智能体指南](https://bosagent.cn/ollama)**：Mac 统一内存 / Windows 显存模型选型与 `localhost:11434` 零成本离线接入配置。
- **[免 tmux 手机端到端加密远程审批方案](https://bosagent.cn/claude-code-remote)**：离开工位后通过配对手机逐字审批越界终端命令并核验 50 轮 Diff 回执。
- **[主流本地 AI 编程智能体选型对比](https://bosagent.cn/local-ai-coding-agent)**：BosAgent 与 Cline、OpenCode、Aider、Goose 的运行形态与安全沙箱对比。

## 开发和许可

`yarn dev` 启动开发版，`yarn test` 运行本地会话、模型配置和凭据存储测试，`yarn build` 检查 TypeScript 并编译应用。源码采用 MIT 许可，第三方组件保留各自条款。

[贡献指南](CONTRIBUTING.md) · [安全问题报告](SECURITY.md) · [MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
