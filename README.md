# BosAgent Local

BosAgent is an Electron, React and TypeScript desktop workspace for AI-assisted work. Manage local conversations and project folders with your own model provider. Each build includes the pinned Bun and Oh My Pi runtime.

[简体中文](README.zh-CN.md)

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

## Development and licensing

Use `yarn dev` for development, `yarn test` for the local session, model configuration and credential store tests, and `yarn build` to type-check and compile. The project's own code is MIT licensed. Third-party components retain their original terms.

[Contributing](CONTRIBUTING.md) · [Reporting security issues](SECURITY.md) · [MIT license](LICENSE) · [Third-party notices](THIRD_PARTY_NOTICES.md)
