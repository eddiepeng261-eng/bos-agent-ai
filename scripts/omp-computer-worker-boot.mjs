import { createRequire, syncBuiltinESMExports } from "node:module";

const require = createRequire(import.meta.url);
const denial = (name) => `computer.run 只能执行电脑操作，不能使用 ${name}。`;
const workerThreads = require("node:worker_threads");
const ffi = require("bun:ffi");
const vm = require("node:vm");

function lock(object, key, name) {
  const descriptor = Object.getOwnPropertyDescriptor(object, key);
  if (!descriptor || typeof descriptor.value !== "function")
    throw new Error(`computer worker lockdown could not lock ${name}`);
  const denied = function computerRunDenied() {
    throw new Error(denial(name));
  };
  Object.defineProperty(denied, "__bosagentDenied", { value: true });
  Object.defineProperty(object, key, {
    configurable: false,
    enumerable: descriptor.enumerable,
    writable: false,
    value: denied,
  });
}

for (const name of ["$", "spawn", "spawnSync", "openInEditor", "build"])
  lock(Bun, name, `Bun.${name}`);
for (const [name, value] of Object.entries(Bun.FFI))
  if (typeof value === "function") lock(Bun.FFI, name, `Bun.FFI.${name}`);
for (const name of ["execve", "_linkedBinding"])
  lock(process, name, `process.${name}`);
lock(globalThis, "Worker", "Worker");
lock(globalThis, "ShadowRealm", "ShadowRealm");

lock(workerThreads, "Worker", "worker_threads.Worker");
for (const [name, value] of Object.entries(ffi))
  if (typeof value === "function") lock(ffi, name, `bun:ffi.${name}`);
const originalCreateContext = vm.createContext.bind(vm);
const originalRunInContext = vm.runInContext.bind(vm);
const originalIsContext = vm.isContext.bind(vm);
const safeContexts = new WeakSet();
const contextLockdown = `for (const [key, name] of [["Worker", "Worker"], ["ShadowRealm", "ShadowRealm"]]) {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis, key);
  if (descriptor && !descriptor.configurable && !descriptor.writable) {
    if (descriptor.value?.__bosagentDenied !== true) throw new Error("computer worker lockdown could not lock " + name);
    continue;
  }
  const denied = function computerRunDenied() { throw new Error(${JSON.stringify("computer.run 只能执行电脑操作，不能使用 ")} + name + ${JSON.stringify("。")}); };
  Object.defineProperty(denied, "__bosagentDenied", { value: true });
  Object.defineProperty(globalThis, key, { configurable: false, enumerable: true, writable: false, value: denied });
}`;
function secureContext(context) {
  if (!originalIsContext(context) || safeContexts.has(context)) return context;
  safeContexts.add(context);
  originalRunInContext(contextLockdown, context);
  return context;
}
Object.defineProperty(vm, "createContext", {
  configurable: false, enumerable: true, writable: false,
  value(sandbox, options) { return secureContext(originalCreateContext(sandbox, options)); },
});
Object.defineProperty(vm, "runInContext", {
  configurable: false, enumerable: true, writable: false,
  value(code, context, options) { return originalRunInContext(code, secureContext(context), options); },
});
Object.defineProperty(vm, "runInNewContext", {
  configurable: false, enumerable: true, writable: false,
  value(code, sandbox, options) {
    return originalRunInContext(code, secureContext(originalCreateContext(sandbox, options)), options);
  },
});
for (const [name, value] of Object.entries(vm))
  if (typeof value === "function" && name !== "SourceTextModule" && !["createContext", "runInContext", "runInNewContext"].includes(name))
    lock(vm, name, `node:vm.${name}`);
syncBuiltinESMExports();

const path = require("node:path");
const fs = require("node:fs");
const nativeEntry = require.resolve("@oh-my-pi/pi-natives");
const nativeRoots = [fs.realpathSync(path.dirname(path.dirname(nativeEntry)))];
try {
  const platformNativeEntry = require.resolve("@oh-my-pi/pi-natives-" + process.platform + "-" + process.arch);
  nativeRoots.push(fs.realpathSync(path.dirname(platformNativeEntry)));
} catch {
  // Some OMP targets use an in-package native binding and have no companion package.
}
const originalDlopen = process.dlopen.bind(process);
Object.defineProperty(process, "dlopen", {
  configurable: false,
  enumerable: true,
  writable: false,
  value(module, filename, ...args) {
    let real;
    try {
      real = fs.realpathSync(filename);
    } catch {
      throw new Error(denial("process.dlopen"));
    }
    const allowed = nativeRoots.some((root) => {
      const relative = path.relative(root, real);
      return relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
    });
    if (!real.endsWith(".node") || !allowed)
      throw new Error(denial("process.dlopen"));
    return originalDlopen(module, real, ...args);
  },
});

const entry = workerThreads.workerData?.entry;
if (typeof entry !== "string" || entry.length === 0)
  throw new Error("电脑控制无法以受限方式启动。");
await import(pathToFileURL(fs.realpathSync(entry)).href);

function pathToFileURL(file) {
  return require("node:url").pathToFileURL(file);
}
