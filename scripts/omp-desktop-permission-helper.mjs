const permission = process.argv.at(-1);

function emit(status) {
  process.stdout.write(`${JSON.stringify({ status })}\n`);
}

async function promptForScreenCapture() {
  const { dlopen, FFIType } = await import("bun:ffi");
  const coreGraphics = dlopen(
    "/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics",
    {
      CGRequestScreenCaptureAccess: {
        args: [],
        returns: FFIType.bool,
      },
    },
  );
  try {
    coreGraphics.symbols.CGRequestScreenCaptureAccess();
  } finally {
    coreGraphics.close();
  }
}

async function promptForAccessibility() {
  const { dlopen, FFIType, ptr, read } = await import("bun:ffi");
  const accessibility = dlopen(
    "/System/Library/Frameworks/ApplicationServices.framework/Frameworks/HIServices.framework/HIServices",
    {
      AXIsProcessTrustedWithOptions: {
        args: [FFIType.ptr],
        returns: FFIType.bool,
      },
    },
  );
  const coreFoundation = dlopen(
    "/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation",
    {
      CFDictionaryCreate: {
        args: [
          FFIType.ptr,
          FFIType.ptr,
          FFIType.ptr,
          FFIType.i64,
          FFIType.ptr,
          FFIType.ptr,
        ],
        returns: FFIType.ptr,
      },
      CFRelease: { args: [FFIType.ptr], returns: FFIType.void },
    },
  );
  const libSystem = dlopen("/usr/lib/libSystem.B.dylib", {
    dlsym: {
      args: [FFIType.ptr, FFIType.cstring],
      returns: FFIType.ptr,
    },
  });
  let options;
  try {
    const globalPointer = (name) => {
      const address = libSystem.symbols.dlsym(-2, name);
      if (!address) throw new Error("symbol unavailable");
      return read.ptr(address);
    };
    const keys = new BigUint64Array([
      BigInt(globalPointer("kAXTrustedCheckOptionPrompt")),
    ]);
    const values = new BigUint64Array([BigInt(globalPointer("kCFBooleanTrue"))]);
    options = coreFoundation.symbols.CFDictionaryCreate(
      0,
      ptr(keys),
      ptr(values),
      1,
      0,
      0,
    );
    if (!options) throw new Error("prompt options unavailable");
    accessibility.symbols.AXIsProcessTrustedWithOptions(options);
  } finally {
    if (options) coreFoundation.symbols.CFRelease(options);
    libSystem.close();
    coreFoundation.close();
    accessibility.close();
  }
}

function checkSystemPermissions() {
  // These preflight APIs never prompt and do not create a capture session.
  return import("bun:ffi").then(({ dlopen, FFIType }) => {
    const graphics = dlopen("/System/Library/Frameworks/CoreGraphics.framework/CoreGraphics", {
      CGPreflightScreenCaptureAccess: { args: [], returns: FFIType.bool },
    });
    const ax = dlopen("/System/Library/Frameworks/ApplicationServices.framework/Frameworks/HIServices.framework/HIServices", {
      AXIsProcessTrusted: { args: [], returns: FFIType.bool },
    });
    try {
      return {
        screenCapture: graphics.symbols.CGPreflightScreenCaptureAccess() ? "granted" : "not_granted",
        accessibility: ax.symbols.AXIsProcessTrusted() ? "granted" : "not_granted",
      };
    } finally { ax.close(); graphics.close(); }
  });
}

async function main() {
  if (process.platform !== "darwin") throw new Error("unsupported platform");
  if (!["screenCapture", "accessibility", "check"].includes(permission))
    throw new Error("unsupported permission");
  const permissions = await checkSystemPermissions();
  if (permission === "check") {
    process.stdout.write(`${JSON.stringify(permissions)}\n`);
  } else if (permissions[permission] === "granted") {
    emit("alreadyGranted");
  } else {
    if (permission === "screenCapture") await promptForScreenCapture();
    else await promptForAccessibility();
    emit("requestSent");
  }
}

try {
  await main();
} catch {
  process.stderr.write("desktop permission request failed\n");
  process.exitCode = 1;
}
