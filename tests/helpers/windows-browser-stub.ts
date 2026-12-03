/**
 * The stand-in browser for packages/server/browser-windows.test.ts (Windows
 * only, never a real browser). The test compiles it to a windowless .exe
 * (`bun build --compile --windows-hide-console`: no console, no window) and
 * hands it to openBrowser twice: as
 * PLANNOTATOR_BROWSER, and as the handler of a made-up URL scheme, so the
 * default `start <url>` reaches it too.
 *
 * It records what it got in `records\<pid>.json` beside the .exe: its
 * arguments, its parent (the cmd.exe that ran `start`) and the show state
 * `start` gave it (STARTUPINFO), then stays alive LINGER_MS (so an opener
 * that waited on it would show) and writes
 * `records\<pid>.done`.
 */
import { dlopen, FFIType, ptr } from "bun:ffi";
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export const LINGER_MS = 6_000;

if (import.meta.main) {
  const kernel32 = dlopen("kernel32.dll", {
    GetStartupInfoW: { args: [FFIType.ptr], returns: FFIType.void },
  });
  // STARTUPINFOW on 64-bit Windows: 104 bytes, dwFlags at 60, wShowWindow at 64.
  const info = new Uint8Array(104);
  const view = new DataView(info.buffer);
  view.setUint32(0, 104, true);
  kernel32.symbols.GetStartupInfoW(ptr(info));

  const records = join(dirname(process.execPath), "records");
  writeFileSync(join(records, `${process.pid}.json`), JSON.stringify({
    pid: process.pid,
    ppid: process.ppid,
    argv: process.argv,
    startFlags: view.getUint32(60, true),
    showWindow: view.getUint16(64, true),
    at: Date.now(),
  }));
  await Bun.sleep(LINGER_MS);
  writeFileSync(join(records, `${process.pid}.done`), String(Date.now()));
}
