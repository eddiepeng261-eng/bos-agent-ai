# Contributing

Use Node.js 22.19 or later in the 22.x series and Yarn Classic 1.22.22. Install with `yarn install --frozen-lockfile`. Run `yarn test` and `yarn build` before submitting a change. For runtime or packaging changes, also run `yarn pack:local` and launch the resulting application.

Keep the default build usable on a clean machine with public dependencies and the user's own model connection. Omit local configuration, credentials, certificates and generated runtime or application directories. When updating dependencies, update the lockfile digest in `runtime/omp/manifest.json` and verify that the runtime can be prepared from scratch.

In a pull request, describe the user-visible change, the platforms exercised, and the commands used to verify it. Report sensitive issues through the [security reporting process](SECURITY.md).
