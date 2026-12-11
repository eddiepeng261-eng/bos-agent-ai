# BosAgent Local — Open-Source Local AI Agent & Desktop Workspace

[简体中文](README.zh-CN.md) · [Official Website](https://bosagent.ai/) · [中文官网](https://bosagent.cn/) · [Download](https://bosagent.ai/download) · [Documentation](https://bosagent.ai/docs) · [Security](https://bosagent.ai/security)

**BosAgent Local** is the open-source (MIT) desktop edition of [BosAgent](https://bosagent.ai/) — an Electron, React, and TypeScript **local AI agent workspace** for coding and everyday workflows on macOS, Windows, and Linux. Run AI agents directly inside your local project folders with your own model provider (OpenAI, Claude, Gemini, DeepSeek, Qwen, Ollama, or any OpenAI-compatible endpoint). Each build includes the pinned Bun and Oh My Pi runtime.

> Looking for signed pre-built installers, E2EE mobile remote approval (iOS & Android), or team workspaces? Visit the official [BosAgent website](https://bosagent.ai/) ([中文官网](https://bosagent.cn/)).

## Key capabilities

- **Local project workspace**: Run Chat and Work sessions directly against local folders, files, and toolchains, with all sessions and configuration stored locally.
- **Bring your own model (BYO)**: Connect official providers, OpenAI-compatible endpoints, or local models such as Ollama with your own API keys.
- **Extensible agent toolkit**: Built-in support for Skills, Experts, MCP servers, scheduled tasks, browser relay, computer use, and scoped project/global memory.
- **Built-in document & code review**: Inspect workspace files, diffs, and local Office/PDF previews alongside agent runs.
- **Cross-platform desktop app**: Runtime manifest covers macOS (Apple Silicon & Intel), Windows x64, and Linux x64 (glibc).

## Build a local application

Install Node.js 22.x (22.19 or newer) and Yarn Classic 1.22.22. Run these commands from the repository root on the machine that will run the app. The first build downloads npm dependencies, Electron, Bun and packaging tools.

```sh
yarn install --frozen-lockfile
yarn pack:local
```

Open the application under `release/`. On macOS, launch `BosAgent Local.app`. On Windows or Linux, launch the executable in the unpacked application directory. Keep the entire directory together when moving it. macOS builds use an ad-hoc signature and require no developer account.

The runtime manifest covers macOS arm64 and x64, Windows x64 and Linux x64 (glibc). Packaging, startup and a conversation with a local test model endpoint have been verified on macOS arm64.

## Connect a model

On first launch, select a provider or enter your OpenAI-compatible endpoint, model ID and API key. You can skip onboarding and add the connection in Settings later. The app stores sessions and configuration in its own local data directory. The selected model service receives the content of each request.

Configure your own model provider in Settings → Models. Chat and Work sessions are stored locally. Doctor saves diagnostic packages to your computer. To update, rebuild from the newer source.

## Architecture & guides

- **[Open-Source Core vs. Full Workspace](https://bosagent.ai/open-source)**: Feature matrix comparing MIT-licensed `BosAgent Local` with the signed desktop + E2EE mobile companion release.
- **[Local Ollama Desktop Agent Guide](https://bosagent.ai/ollama)**: Hardware memory tiers (8GB–64GB+ unified memory / VRAM) and zero-cost offline coding setup against `localhost:11434`.
- **[E2EE Mobile Remote Control & Approval Cards](https://bosagent.ai/claude-code-remote)**: How encrypted QR pairing and verbatim one-time command approvals replace fragile `tmux` and SSH relays.
- **[Local AI Coding Agent Comparison](https://bosagent.ai/local-ai-coding-agent)**: Architectural trade-offs across BosAgent, Cline, OpenCode, Aider, and Goose.

## Development and licensing

Use `yarn dev` for development, `yarn test` for the local session, model configuration and credential store tests, and `yarn build` to type-check and compile. The project's own code is MIT licensed. Third-party components retain their original terms.

[Contributing](CONTRIBUTING.md) · [Reporting security issues](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
