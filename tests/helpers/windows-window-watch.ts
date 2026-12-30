/** Windows only: `bun windows-window-watch.ts <file>` appends every top-level window that shows, until its stdin closes. A window that only flashes counts. */
import { dlopen, FFIType, JSCallback, ptr } from "bun:ffi";
import { appendFileSync } from "node:fs";

const file = process.argv[2]!;
const u64 = FFIType.u64;
const { symbols: u } = dlopen("user32.dll", {
  SetWinEventHook: { args: [FFIType.u32, FFIType.u32, u64, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32], returns: u64 },
  PeekMessageW: { args: [FFIType.ptr, u64, FFIType.u32, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
  DispatchMessageW: { args: [FFIType.ptr], returns: u64 },
  GetWindowThreadProcessId: { args: [u64, FFIType.ptr], returns: FFIType.u32 },
  GetAncestor: { args: [u64, FFIType.u32], returns: u64 },
  GetClassNameW: { args: [u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  GetWindowTextW: { args: [u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
  IsWindowVisible: { args: [u64], returns: FFIType.i32 },
});
const EVENT_OBJECT_SHOW = 0x8002;
const pid = new Uint32Array(1);
const text = new Uint16Array(256);
const read = (call: (hwnd: bigint, out: ReturnType<typeof ptr>, size: number) => number, hwnd: bigint) =>
  Buffer.from(text.buffer, 0, Math.max(0, call(hwnd, ptr(text), text.length)) * 2).toString("utf16le");
const shown = new JSCallback(
  (_hook: bigint, _event: number, hwnd: bigint, object: number, child: number) => {
    if (object !== 0 || child !== 0 || BigInt(hwnd) === 0n || BigInt(u.GetAncestor(hwnd, 2)) !== BigInt(hwnd)) return;
    u.GetWindowThreadProcessId(hwnd, ptr(pid));
    appendFileSync(file, `${JSON.stringify({ at: Date.now(), pid: pid[0], visible: !!u.IsWindowVisible(hwnd), class: read(u.GetClassNameW, hwnd), title: read(u.GetWindowTextW, hwnd) })}\n`);
  },
  { args: [u64, FFIType.u32, u64, FFIType.i32, FFIType.i32, FFIType.u32, FFIType.u32], returns: FFIType.void },
);
if (!BigInt(u.SetWinEventHook(EVENT_OBJECT_SHOW, EVENT_OBJECT_SHOW, 0n, shown.ptr, 0, 0, 0))) throw new Error("SetWinEventHook failed");
appendFileSync(file, `${JSON.stringify({ watching: true })}\n`);
process.stdin.on("end", () => process.exit(0));
process.stdin.resume();
const message = new Uint8Array(48);
setInterval(() => {
  while (u.PeekMessageW(ptr(message), 0n, 0, 0, 1)) u.DispatchMessageW(ptr(message));
}, 5);
