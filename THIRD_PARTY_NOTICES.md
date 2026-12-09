# Third-party notices

BosAgent's MIT license covers the project's own code. Bundled dependencies and adapted components retain their respective licenses.

| Component | License information |
| --- | --- |
| Oh My Pi | The runtime manifest contains source adaptations for the pinned upstream package. See the [upstream MIT notice](third_party/oh-my-pi-LICENSE). |
| Bun | The runtime downloads the pinned binary from [oven-sh/bun](https://github.com/oven-sh/bun). See the [Bun license and third-party notices](https://github.com/oven-sh/bun/blob/bun-v1.4.4/LICENSE.md). |
| React Bits | The adapted welcome components retain the [upstream license and Commons Clause condition](src/renderer/ui/react-bits/LICENSE.md). |
| GSAP | The welcome animation uses GSAP under its [Standard License](https://gsap.com/standard-license/). |
| Fonts | [Inter](src/renderer/public/assets/fonts/Inter-LICENSE.txt), [Newsreader](src/renderer/public/assets/fonts/Newsreader-LICENSE.txt) and [IBM Plex Mono](src/renderer/assets/fonts/IBMPlexMono-OFL.txt) carry SIL Open Font License notices. |

Vite emits dependency notices into each compiled entry directory. Packages included with the managed runtime retain the license files supplied by their authors.
