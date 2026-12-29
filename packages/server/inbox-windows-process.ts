type ReadTimes = (pid: number) => number | false;

let readTimes: ReadTimes | null | undefined;

const PROCESS_QUERY_LIMITED_INFORMATION = 0x1000;
const STILL_ACTIVE = 259;
const FILETIME_UNIX_EPOCH = 116_444_736_000_000_000n;

function load(): ReadTimes | null {
  if (process.platform !== "win32") return null;
  try {
    const { dlopen, FFIType, ptr } = require("bun:ffi") as typeof import("bun:ffi");
    const { symbols } = dlopen("kernel32.dll", {
      OpenProcess: { args: [FFIType.u32, FFIType.i32, FFIType.u32], returns: FFIType.ptr },
      GetExitCodeProcess: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      GetProcessTimes: { args: [FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      CloseHandle: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    return (pid) => {
      const handle = symbols.OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
      if (!handle) return false;
      try {
        const code = new Uint32Array(1);
        if (!symbols.GetExitCodeProcess(handle, ptr(code)) || code[0] !== STILL_ACTIVE) return false;
        const created = new BigUint64Array(1);
        const rest = new BigUint64Array(3);
        if (!symbols.GetProcessTimes(handle, ptr(created), ptr(rest), ptr(rest, 8), ptr(rest, 16))) return false;
        return Number((created[0]! - FILETIME_UNIX_EPOCH) / 10_000n);
      } finally {
        symbols.CloseHandle(handle);
      }
    };
  } catch {
    return null;
  }
}

/** When the running Windows process `pid` started (ms), false when no such process of this account runs, null when Windows cannot be asked. */
export function windowsProcessStartedAt(pid: number): number | false | null {
  if (readTimes === undefined) readTimes = load();
  if (!readTimes) return null;
  return Number.isSafeInteger(pid) && pid > 0 ? readTimes(pid) : false;
}
