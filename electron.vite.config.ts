import { readFile, writeFile } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { randomBytes } from "node:crypto";
import { defineConfig, externalizeDepsPlugin, type UserConfig } from "electron-vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { fileViewerRenderers } from "@file-viewer/vite-plugin";
// Let Rollup split preview-only dependencies away from the app and its startup vendor bundle.
const officePackages = new Set([
  "@xmldom/xmldom", "dingbat-to-unicode", "dompurify", "e-virt-table", "jszip", "immediate",
  "lie", "pako", "setimmediate", "styled-exceljs", "tinycolor2", "utif",
]);

const devNonce = randomBytes(24).toString("base64");

export default defineConfig(async (): Promise<UserConfig> => {
  const buildDefines = {
    __BOSAGENT_DEBUG_PANEL__: "false",
    __BOSAGENT_SMOKE__: "false",
  };
  return {
    main: {
      define: buildDefines,
      // Keep these pure-JS runtime deps in Main's bundle; packaged
      // dependency filtering otherwise removes them.
      plugins: [
        externalizeDepsPlugin({
          exclude: ["js-yaml", "@amaster.ai/pi-image-gen", "@amaster.ai/pi-shared", "undici", "parse5", "yauzl"],
        }),
      ],
      build: {
        license: { fileName: "DEPENDENCY-LICENSES.md" },
        rollupOptions: {
          input: {
            index: resolve("src/main/desktop-bootstrap.ts"),
            "usage-worker": resolve("src/main/usage/worker.ts"),
            "diagnostics-writer": resolve("src/main/diagnostics/writer-worker.ts"),
            "diagnostics-reader": resolve("src/main/diagnostics/reader-worker.ts"),
            "desktop-evidence-events": resolve("src/main/desktop-evidence/events-worker.ts"),
            "doctor-evidence": resolve("src/main/doctor/evidence-worker.ts"),
            "diagnostics-atomic-save": resolve("src/main/diagnostics/atomic-save-utility.ts"),
          },
          output: {
            entryFileNames: "[name].js",
            // Main resolves preload and utility entry points relative to its own bundle.
            chunkFileNames: "[name]-[hash].js",
          },
        },
      },
    },
    preload: {
      define: buildDefines,
      plugins: [externalizeDepsPlugin({ exclude: ["zod"] })],
      build: {
        license: { fileName: "DEPENDENCY-LICENSES.md" },
        rollupOptions: {
          output: { format: "cjs", entryFileNames: "index.cjs" },
        },
      },
    },
    renderer: {
      define: buildDefines,
      publicDir: resolve("src/renderer/public"),
      build: {
        license: { fileName: "DEPENDENCY-LICENSES.md" },
        rollupOptions: {
          input: {
            index: resolve("src/renderer/index.html"),
            "office-preview": resolve("src/renderer/office-preview.html"),
          },
          output: {
            // 把依赖拆为独立 chunk：主 chunk 只含应用代码，依赖升级时缓存命中率更高。
            manualChunks(id) {
              if (id === "\0vite/preload-helper.js") return "vite-preload";
              if (!id.includes("node_modules")) return undefined;
              const pkg = id.match(
                /[\\/]node_modules[\\/]((?:@[^/]+)[\\/][^/]+|[^/]+)/,
              )?.[1];
              if (!pkg || pkg === "highlight.js" || pkg.startsWith("@file-viewer/") || officePackages.has(pkg))
                return undefined;
              if (["react", "react-dom", "scheduler"].includes(pkg))
                return "vendor-react";
              if (pkg.startsWith("@heroui/") || pkg.startsWith("@react-"))
                return "vendor-ui";
              return "vendor";
            },
          },
        },
      },
      plugins: [
        react(),
        tailwindcss(),
        fileViewerRenderers({
          formats: ["docx", "xlsx", "pptx"],
          inject: false,
          stabilizeInteropChunks: false,
          copyAssets: {
            baseDir: "office-assets",
            publicDir: resolve("node_modules/.cache/bosagent-office"),
          },
        }),
        {
          name: "portable-office-asset-paths",
          apply: "build",
          closeBundle: {
            order: "post",
            sequential: true,
            async handler() {
              // The viewer's copy report contains absolute build-machine paths.
              const root = resolve("out/renderer/office-assets");
              const path = resolve(root, "flyfish-viewer-assets.json");
              const report = JSON.parse(await readFile(path, "utf8"));
              for (const asset of report.assets) {
                asset.to = relative(root, asset.to).split(sep).join("/");
              }
              await writeFile(path, JSON.stringify(report, null, 2) + "\n");
            },
          },
        },
        {
          name: "bosagent-dev-csp",
          apply: "serve",
          config: () => ({ html: { cspNonce: devNonce } }),
          transformIndexHtml: {
            order: "pre",
            handler: (html) =>
              html
                .replace(
                  "script-src 'self'",
                  `script-src 'self' 'nonce-${devNonce}'`,
                )
                .replace(
                  "connect-src 'self'",
                  "connect-src 'self' http://localhost:*",
                ),
          },
        },
      ],
    },
  };
});
