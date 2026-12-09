# BosAgent Local

BosAgent 是用 Electron、React 和 TypeScript 构建的桌面 AI 工作区。你可以在自己的电脑上管理会话、选择工作目录，并使用自己的模型连接。应用随包携带固定版本的 Bun 和 Oh My Pi。

[English](README.md)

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

## 开发和许可

`yarn dev` 启动开发版，`yarn test` 运行本地会话、模型配置和凭据存储测试，`yarn build` 检查 TypeScript 并编译应用。源码采用 MIT 许可，第三方组件保留各自条款。

[贡献指南](CONTRIBUTING.md) · [安全问题报告](SECURITY.md) · [MIT 许可](LICENSE) · [第三方声明](THIRD_PARTY_NOTICES.md)
