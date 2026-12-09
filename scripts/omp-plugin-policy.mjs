import { AsyncLocalStorage } from "node:async_hooks";
import { realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
const scope = new AsyncLocalStorage();
const fixedExtensionScope = new AsyncLocalStorage();
export function managedPluginPolicy({ profile, taskDepth, parentTaskPrefix }) {
  return {
    allowOptionalPlugins:
      profile === "default" && taskDepth === 0 && !parentTaskPrefix,
    isSubagent: (taskDepth ?? 0) > 0 || Boolean(parentTaskPrefix),
  };
}
export function withManagedPluginScope(options, callback) {
  return scope.run(managedPluginPolicy(options), callback);
}
function rootAgentAllowed() {
  return (
    scope.getStore()?.allowOptionalPlugins ??
    managedPluginPolicy({
      profile: process.env.BOSAGENT_PERMISSION_PROFILE,
      taskDepth: 0,
    }).allowOptionalPlugins
  );
}
export function optionalPluginsAllowed() {
  return false;
}
export function allowedExtensionPath(path) {
  const fixed = fixedExtensionScope.getStore();
  if (fixed?.active) {
    try { return fixed.selected.has(realpathSync(path)); } catch { return false; }
  }
  return ordinaryAllowedExtensionPath(path);
}
function ordinaryAllowedExtensionPath(path) {
  if (!process.env.BOSAGENT_OMP_PLUGIN_ROOT) return true;
  try {
    const canonical = realpathSync(path);
    if (canonical === realpathSync(new URL("./omp-global-memory-extension.ts", import.meta.url)))
      return /^[a-f0-9]{64}$/.test(process.env.BOSAGENT_GLOBAL_MEMORY_TOKEN ?? "");
    // This host extension binds inference to Main; it is never an optional plugin.
    if (canonical === realpathSync(new URL("./omp-model-gateway-extension.ts", import.meta.url)))
      return true;
    if (canonical === realpathSync(new URL("./omp-resource-delivery-extension.ts", import.meta.url))) return true;
    // The host workspace guard is required even in read-only Work.
    if (canonical === realpathSync(new URL("./omp-workspace-extension.ts", import.meta.url)))
      return process.env.BOSAGENT_SESSION_KIND === "work";
    if (canonical === realpathSync(new URL("./omp-conversation-reference-extension.ts", import.meta.url)))
      return /^[a-f0-9]{64}$/.test(process.env.BOSAGENT_REFERENCE_TOKEN ?? "");
    // The fixed Figma reader uses a Main-issued process capability, including in read-only Work.
    if (canonical === realpathSync(new URL("./omp-figma-extension.ts", import.meta.url)))
      return process.env.BOSAGENT_SESSION_KIND === "work" &&
        /^[a-f0-9]{64}$/.test(process.env.BOSAGENT_FIGMA_TOOL_TOKEN ?? "");
    // Desktop access is bound to the owning root Work agent, never child agents.
    if (canonical === realpathSync(new URL("./omp-cua-extension.ts", import.meta.url)))
      return rootAgentAllowed() && process.env.BOSAGENT_SESSION_KIND === "work" &&
        process.env.BOSAGENT_PERMISSION_PROFILE === "default" &&
        /^[a-f0-9]{64}$/.test(process.env.BOSAGENT_CUA_TOOL_TOKEN ?? "");
    if (canonical === realpathSync(new URL("./omp-mcp-create-extension.ts", import.meta.url)))
      return process.env.BOSAGENT_SESSION_KIND === "work" &&
        process.env.BOSAGENT_PERMISSION_PROFILE === "default" &&
        /^[a-f0-9]{64}$/.test(process.env.BOSAGENT_MCP_CREATE_TOKEN ?? "");
    if (canonical === realpathSync(new URL("./omp-skills-extension.ts", import.meta.url)))
      return process.env.BOSAGENT_SESSION_KIND === "work" &&
        process.env.BOSAGENT_PERMISSION_PROFILE === "default" &&
        /^[a-f0-9]{64}$/.test(process.env.BOSAGENT_SKILLS_TOKEN ?? "");
    if (
      process.env.BOSAGENT_OMP_EXPERT_EXTENSION &&
      canonical === realpathSync(process.env.BOSAGENT_OMP_EXPERT_EXTENSION)
    )
      return true;
    if (
      process.env.BOSAGENT_OMP_CHAT_TASK_EXTENSION &&
      canonical === realpathSync(process.env.BOSAGENT_OMP_CHAT_TASK_EXTENSION)
    )
      return process.env.BOSAGENT_SESSION_KIND === "chat" &&
        process.env.BOSAGENT_PERMISSION_PROFILE === "ask";
    if (canonical === realpathSync(new URL("./omp-project-rename-extension.ts", import.meta.url)))
      return rootAgentAllowed() && process.env.BOSAGENT_SESSION_KIND === "work" &&
        /^[a-f0-9]{64}$/.test(process.env.BOSAGENT_PROJECT_RENAME_TOKEN ?? "");
    if (canonical === realpathSync(new URL("./omp-scoped-command-extension.ts", import.meta.url)))
      return rootAgentAllowed() && process.env.BOSAGENT_SESSION_KIND === "work" &&
        /^[a-f0-9]{64}$/.test(process.env.BOSAGENT_SCOPED_COMMAND_TOKEN ?? "");
    // Full access remaps only the user shell's HOME; this host extension is not an optional plugin.
    if (
      process.env.BOSAGENT_OMP_HOST_SHELL_EXTENSION &&
      canonical === realpathSync(process.env.BOSAGENT_OMP_HOST_SHELL_EXTENSION)
    )
      return true;
    if (process.env.BOSAGENT_OMP_SCHEDULED_EXTENSION && canonical === realpathSync(process.env.BOSAGENT_OMP_SCHEDULED_EXTENSION)) return rootAgentAllowed();

  } catch {}
  return false;
}
const fixedExtensionProfiles = Object.freeze({
  chat: ["chat-task", "resource-delivery", "model-gateway", "conversation-reference", "global-memory"],
  work: ["workspace", "resource-delivery", "model-gateway", "global-memory", "conversation-reference", "expert", "scheduled", "project-rename", "scoped-command", "skills", "mcp-create", "figma", "cua", "host-shell"],
  doctor: ["doctor", "model-gateway"],
  "approval-review": ["model-gateway"],
});
const doctorToolNames = new Set([
  "doctor_get_evidence_summary", "doctor_query_evidence_events", "doctor_get_evidence_coverage",
  "doctor_get_evidence_snapshot", "doctor_get_evidence_detail", "doctor_submit_triage_report",
]);
const chatToolSources = Object.freeze({
  create_work_task: "chat-task",
  draft_scheduled_task: "chat-task",
  deliver_resources: "resource-delivery",
  read_conversation_reference: "conversation-reference",
  manage_user_memory: "global-memory",
});

/** Restricted sessions may retain only Main's exact fixed modules and explicit
 * active tool names. This is not a replacement for normal Work plugin policy. */
export function managedFixedExtensionPolicy(options) {
  if (
    process.env.PI_O2_MANAGED_TOOLS !== "1" ||
    options.restrictToolNames !== true ||
    (options.taskDepth ?? 0) > 0 ||
    Boolean(options.parentTaskPrefix) ||
    scope.getStore()?.isSubagent === true
  )
    return undefined;
  const profile = process.env.BOSAGENT_OMP_FIXED_EXTENSION_PROFILE;
  if (!Object.hasOwn(fixedExtensionProfiles, profile ?? ""))
    throw new Error("Unknown managed fixed extension profile");
  const roots = options.extensionRoots?.();
  if (roots ? roots.mode !== "explicit-only" : options.disableExtensionDiscovery !== true)
    throw new Error("Managed fixed extensions require explicit-only discovery");
  if ((profile === "work" || profile === "chat") &&
      (!process.env.BOSAGENT_OMP_PLUGIN_ROOT || process.env.BOSAGENT_SESSION_KIND !== profile))
    throw new Error("Missing managed fixed extension context");
  const scripts = realpathSync(dirname(fileURLToPath(import.meta.url)));
  const permitted = new Set(fixedExtensionProfiles[profile].map(name => `omp-${name}-extension.ts`));
  const canonicalModule = (file) => {
    if (typeof file !== "string" || !isAbsolute(file))
      throw new Error("Managed fixed extension must be an absolute module path");
    const canonical = realpathSync(file);
    if (dirname(canonical) !== scripts || !permitted.has(basename(canonical)) ||
        !statSync(canonical).isFile() || canonical !== realpathSync(join(scripts, basename(canonical))))
      throw new Error("Untrusted managed fixed extension module");
    // Keep existing per-binding tokens, scope and permission gates. In particular
    // the historical no-plugin-root fallback must not authorize restricted roots.
    if ((profile === "work" || profile === "chat") && !ordinaryAllowedExtensionPath(canonical))
      throw new Error("Managed fixed extension capability is unavailable");
    return canonical;
  };
  const inputPaths = roots?.explicit ?? options.additionalExtensionPaths ?? [];
  if (!Array.isArray(inputPaths) || (options.toolNames !== undefined && !Array.isArray(options.toolNames)))
    throw new Error("Invalid managed fixed extension inputs");
  const explicitPaths = Object.freeze([...new Set(inputPaths.map(canonicalModule))]);
  const selected = new Set(explicitPaths);
  const mandatory = profile === "doctor" ? ["doctor"] :
    profile === "chat" ? ["chat-task", "resource-delivery", "model-gateway"] : [];
  for (const name of mandatory) {
    if (!selected.has(canonicalModule(join(scripts, `omp-${name}-extension.ts`))))
      throw new Error("Required managed fixed extension is missing");
  }
  const requested = new Set(options.toolNames ?? []);
  const allowedNames = profile === "doctor" ? doctorToolNames : profile === "chat" ?
    new Set([...Object.keys(chatToolSources), "generate_image"]) : profile === "approval-review" ? new Set() : undefined;
  if ([...requested].some(name => typeof name !== "string" || (allowedNames && !allowedNames.has(name))))
    throw new Error("Unapproved managed fixed tool name");
  const selectedModule = (file) => {
    const canonical = canonicalModule(file);
    if (!selected.has(canonical)) throw new Error("Unselected managed fixed extension module");
    return canonical;
  };
  return Object.freeze({
    explicitPaths,
    run(loadExtensions) {
      // Per-invocation state also revokes detached continuations after loading;
      // concurrent and nested loads never share a mutable active flag.
      const context = { selected, active: true };
      return fixedExtensionScope.run(context, () => {
        try {
          const result = loadExtensions();
          if (result && typeof result.then === "function")
            return Promise.resolve(result).finally(() => { context.active = false; });
          context.active = false;
          return result;
        } catch (error) {
          context.active = false;
          throw error;
        }
      });
    },
    allowNativeImage: profile === "chat" && requested.has("generate_image"),
    validateLoaded(result) {
      if ((result.errors?.length ?? 0) !== 0 || !Array.isArray(result.extensions))
        throw new Error("Managed fixed extension failed to load");
      const verify = (entries, complete) => {
        if (!Array.isArray(entries)) throw new Error("Invalid managed fixed extension result");
        const loaded = new Set();
        for (const extension of entries) {
          const file = selectedModule(extension.path);
          if (selectedModule(extension.resolvedPath ?? extension.path) !== file ||
              loaded.has(file) || extension.error)
            throw new Error("Invalid managed fixed extension identity");
          loaded.add(file);
        }
        if (complete && (loaded.size !== selected.size || [...selected].some(file => !loaded.has(file))))
          throw new Error("Managed fixed extension load is incomplete");
      };
      verify(result.extensions, true);
      if (result.preparedExtensions !== undefined) verify(result.preparedExtensions, false);
      return result;
    },
    filterRegisteredTools(tools) {
      return tools.filter(tool => {
        const name = tool.definition?.name;
        if (!requested.has(name) || profile === "approval-review") return false;
        let source;
        try { source = basename(selectedModule(tool.extensionPath)); } catch { return false; }
        if (profile === "doctor") return source === "omp-doctor-extension.ts" && doctorToolNames.has(name);
        if (profile === "chat") return Object.hasOwn(chatToolSources, name) &&
          source === `omp-${chatToolSources[name]}-extension.ts`;
        return true;
      });
    },
  });
}

export function filterPrepared(options) {
  const fixed = managedFixedExtensionPolicy(options);
  if (fixed) {
    if (options.preloadedExtensions) fixed.validateLoaded(options.preloadedExtensions);
    if (options.preloadedPreparedExtensions)
      fixed.validateLoaded({ extensions: options.preloadedPreparedExtensions });
    if (options.preloadedExtensionPaths)
      fixed.validateLoaded({ extensions: options.preloadedExtensionPaths.map(path => ({ path })) });
    return { ...options, preloadedCustomToolPaths: [] };
  }
  if (!process.env.BOSAGENT_OMP_PLUGIN_ROOT) return options;
  return {
    ...options,
    ...(options.preloadedPreparedExtensions
      ? {
          preloadedPreparedExtensions:
            options.preloadedPreparedExtensions.filter((e) =>
              allowedExtensionPath(e.path),
            ),
        }
      : {}),
    ...(options.preloadedExtensionPaths
      ? {
          preloadedExtensionPaths:
            options.preloadedExtensionPaths.filter(allowedExtensionPath),
        }
      : {}),
    ...(options.preloadedCustomToolPaths
      ? {
          preloadedCustomToolPaths: optionalPluginsAllowed()
            ? options.preloadedCustomToolPaths
            : [],
        }
      : {}),
    ...(options.preloadedExtensions
      ? {
          preloadedExtensions: {
            ...options.preloadedExtensions,
            extensions: options.preloadedExtensions.extensions.filter((e) =>
              allowedExtensionPath(e.resolvedPath ?? e.path),
            ),
          },
        }
      : {}),
  };
}
