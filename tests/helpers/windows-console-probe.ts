/**
 * The parent process for packages/server/browser-windows.test.ts (Windows
 * only). It stands where OpenCode stands in #1893: a process with a console,
 * whose stdout and stderr are pipes (the test reads them), that calls
 * openBrowser in-process. Run as `bun windows-console-probe.ts <config.json>`;
 * it writes NOTHING to stdout or stderr itself and puts its findings in the
 * config's `result` file.
 *
 * For each scenario it:
 *  - sets the console to a TUI's modes (VT output and input, no line input)
 *    and reads them back before and after the call (GetConsoleMode on
 *    CONIN$/CONOUT$): cmd.exe sharing the console and resetting them is the
 *    breakage in #1893;
 *  - polls GetConsoleProcessList every millisecond during the call: a
 *    process that joins this console (cmd.exe under Bun Shell) shows there;
 *  - hooks EVENT_OBJECT_SHOW (SetWinEventHook) for the whole scenario, so a
 *    window that only flashes is still seen, with its process id;
 *  - after the call, lists the visible top-level windows of the stand-in's
 *    process (EnumWindows + IsWindowVisible): the positive control that this
 *    runner shows windows and the hook sees them.
 *
 * Scenario kinds: `open` (openBrowser), `detached` (openBrowserDetached),
 * `legacy`, the Bun Shell launch openBrowser used before the fix, as the
 * control that proves the console detectors can see cmd.exe join, and
 * `window`, which starts the config's `visibleProgram` (Notepad) with a
 * normal window and ends it again, as the control that the window detectors
 * see a window on this runner.
 */
import { $ } from "bun";
import { dlopen, FFIType, JSCallback, ptr } from "bun:ffi";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openBrowser, openBrowserDetached } from "../../packages/server/browser";

export type ProbeScenario = {
  name: string;
  kind: "open" | "detached" | "legacy" | "window";
  url: string;
  /** PLANNOTATOR_BROWSER for the call; unset when absent. */
  plannotatorBrowser?: string;
};

export type ProbeConfig = { scenarios: ProbeScenario[]; records: string; result: string; visibleProgram: string };

export type StubRecord = { pid: number; ppid: number; argv: string[]; startFlags: number; showWindow: number; at: number };

export type ShownWindow = { pid: number; className: string; at: number };

export type ProbeResult = {
  name: string;
  opened: boolean | string | null;
  error: string | null;
  durationMs: number;
  consoleAttached: boolean;
  /** Processes that joined this console during the call. */
  joinedConsole: number[];
  modesSet: { input: number; output: number } | null;
  modesAfter: { input: number; output: number } | null;
  /** Every distinct pair of modes read during the call and the watch after it, in order. */
  modesSeen: { input: number; output: number }[];
  /** Top-level windows shown during the scenario (the probe's own excluded). */
  shown: ShownWindow[];
  stubs: StubRecord[];
  /** Stand-ins that had already finished when the opener returned. */
  stubsDoneAtReturn: number;
  /** Visible top-level windows of each stand-in, by pid, after the call. */
  stubVisibleWindows: Record<string, string[]>;
  /** The `window` control: the program's pid and its visible top-level windows. */
  control: { pid: number; visible: string[] } | null;
};

if (import.meta.main) {
  const config = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as ProbeConfig;
  const u64 = FFIType.u64;
  const kernel32 = dlopen("kernel32.dll", {
    CreateFileW: { args: [FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.ptr, FFIType.u32, FFIType.u32, u64], returns: u64 },
    CloseHandle: { args: [u64], returns: FFIType.i32 },
    GetConsoleMode: { args: [u64, FFIType.ptr], returns: FFIType.i32 },
    SetConsoleMode: { args: [u64, FFIType.u32], returns: FFIType.i32 },
    GetConsoleProcessList: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.u32 },
  });
  const user32 = dlopen("user32.dll", {
    SetWinEventHook: { args: [FFIType.u32, FFIType.u32, u64, FFIType.ptr, FFIType.u32, FFIType.u32, FFIType.u32], returns: u64 },
    UnhookWinEvent: { args: [u64], returns: FFIType.i32 },
    PeekMessageW: { args: [FFIType.ptr, u64, FFIType.u32, FFIType.u32, FFIType.u32], returns: FFIType.i32 },
    TranslateMessage: { args: [FFIType.ptr], returns: FFIType.i32 },
    DispatchMessageW: { args: [FFIType.ptr], returns: u64 },
    GetWindowThreadProcessId: { args: [u64, FFIType.ptr], returns: FFIType.u32 },
    GetAncestor: { args: [u64, FFIType.u32], returns: u64 },
    GetClassNameW: { args: [u64, FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
    IsWindowVisible: { args: [u64], returns: FFIType.i32 },
    EnumWindows: { args: [FFIType.ptr, FFIType.i64], returns: FFIType.i32 },
  });
  const k = kernel32.symbols;
  const u = user32.symbols;

  const wide = (text: string) => Buffer.from(`${text}\0`, "utf16le");
  const INVALID = 0xffffffffffffffffn;
  const openConsole = (name: string): bigint | null => {
    // GENERIC_READ | GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, OPEN_EXISTING.
    const handle = BigInt(k.CreateFileW(ptr(wide(name)), 0xc0000000, 3, null, 3, 0, 0n));
    return handle === INVALID || handle === 0n ? null : handle;
  };
  const conin = openConsole("CONIN$");
  const conout = openConsole("CONOUT$");
  const modeBuf = new Uint32Array(1);
  const mode = (handle: bigint | null): number | null => {
    if (handle === null || !k.GetConsoleMode(handle, ptr(modeBuf))) return null;
    return modeBuf[0]!;
  };
  const modes = () => {
    const input = mode(conin);
    const output = mode(conout);
    return input === null || output === null ? null : { input, output };
  };
  const original = modes();
  // A TUI's modes: ENABLE_WINDOW_INPUT | ENABLE_MOUSE_INPUT | ENABLE_EXTENDED_FLAGS
  // | ENABLE_VIRTUAL_TERMINAL_INPUT (no line input, echo or processed input), and
  // ENABLE_PROCESSED_OUTPUT | ENABLE_WRAP_AT_EOL_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING
  // | DISABLE_NEWLINE_AUTO_RETURN.
  const setTuiModes = () => {
    if (conin !== null) k.SetConsoleMode(conin, 0x298);
    if (conout !== null) k.SetConsoleMode(conout, 0x000f);
    return modes();
  };

  const listBuf = new Uint32Array(256);
  const consoleProcesses = (): number[] => {
    const count = k.GetConsoleProcessList(ptr(listBuf), listBuf.length);
    return Array.from(listBuf.subarray(0, Math.min(count, listBuf.length)));
  };

  const pidBuf = new Uint32Array(1);
  const pidOf = (hwnd: bigint): number => {
    pidBuf[0] = 0;
    u.GetWindowThreadProcessId(hwnd, ptr(pidBuf));
    return pidBuf[0]!;
  };
  const classBuf = new Uint16Array(256);
  const classOf = (hwnd: bigint): string => {
    const length = u.GetClassNameW(hwnd, ptr(classBuf), classBuf.length);
    return Buffer.from(classBuf.buffer, 0, Math.max(0, length) * 2).toString("utf16le");
  };

  let shown: ShownWindow[] = [];
  // WinEventProc(hook, event, hwnd, idObject, idChild, idEventThread, dwmsEventTime)
  const onEvent = new JSCallback(
    (_hook: bigint, _event: number, hwnd: bigint, idObject: number, idChild: number) => {
      // OBJID_WINDOW, CHILDID_SELF, and a top-level window (GA_ROOT is itself).
      if (idObject !== 0 || idChild !== 0 || BigInt(hwnd) === 0n) return;
      const root = BigInt(u.GetAncestor(hwnd, 2));
      if (root !== 0n && root !== BigInt(hwnd)) return;
      const pid = pidOf(hwnd);
      if (pid === process.pid) return;
      shown.push({ pid, className: classOf(hwnd), at: Date.now() });
    },
    { args: [u64, FFIType.u32, u64, FFIType.i32, FFIType.i32, FFIType.u32, FFIType.u32], returns: FFIType.void },
  );
  // EVENT_OBJECT_SHOW, out of context (delivered through this thread's message queue).
  const hook = BigInt(u.SetWinEventHook(0x8002, 0x8002, 0n, onEvent.ptr, 0, 0, 0));
  const msg = new Uint8Array(48);
  const pump = () => {
    // PM_REMOVE
    while (u.PeekMessageW(ptr(msg), 0n, 0, 0, 1)) {
      u.TranslateMessage(ptr(msg));
      u.DispatchMessageW(ptr(msg));
    }
  };

  let enumPid = 0;
  let enumFound: string[] = [];
  const onWindow = new JSCallback(
    (hwnd: bigint) => {
      if (pidOf(hwnd) === enumPid && u.IsWindowVisible(hwnd)) enumFound.push(classOf(hwnd));
      return 1;
    },
    { args: [u64, FFIType.i64], returns: FFIType.i32 },
  );
  const visibleWindowsOf = (pid: number): string[] => {
    enumPid = pid;
    enumFound = [];
    u.EnumWindows(onWindow.ptr, 0n);
    return enumFound;
  };

  const recordNames = () => new Set(readdirSync(config.records).filter((name) => name.endsWith(".json")));

  let controlChild: ReturnType<typeof Bun.spawn> | null = null;
  async function call(scenario: ProbeScenario): Promise<boolean | string> {
    if (scenario.kind === "open") return openBrowser(scenario.url);
    if (scenario.kind === "detached") return openBrowserDetached(scenario.url);
    if (scenario.kind === "window") {
      controlChild = Bun.spawn([config.visibleProgram], { stdio: ["ignore", "ignore", "ignore"], windowsHide: false });
      return true;
    }
    // The launch openBrowser made before the fix (browser.ts on main before #3851).
    await $`${["cmd.exe", "/c", "start", scenario.url]}`.quiet();
    return true;
  }

  const results: ProbeResult[] = [];
  if (!hook) throw new Error("SetWinEventHook failed");
  for (const scenario of config.scenarios) {
    delete process.env.BROWSER;
    if (scenario.plannotatorBrowser) process.env.PLANNOTATOR_BROWSER = scenario.plannotatorBrowser;
    else delete process.env.PLANNOTATOR_BROWSER;
    const before = recordNames();
    const modesSet = setTuiModes();
    const baseline = new Set(consoleProcesses());
    const joined = new Set<number>();
    const modesSeen: { input: number; output: number }[] = [];
    pump();
    shown = [];
    controlChild = null;
    const tick = () => {
      pump();
      for (const pid of consoleProcesses()) if (!baseline.has(pid)) joined.add(pid);
      const now = modes();
      const last = modesSeen.at(-1);
      if (now && (!last || last.input !== now.input || last.output !== now.output)) modesSeen.push(now);
    };
    const timer = setInterval(tick, 1);
    const started = Date.now();
    let opened: boolean | string | null = null;
    let error: string | null = null;
    try {
      opened = await call(scenario);
    } catch (caught) {
      error = caught instanceof Error ? caught.message : String(caught);
    }
    const durationMs = Date.now() - started;
    const fresh = () => [...recordNames()].filter((name) => !before.has(name));
    const stubsDoneAtReturn = fresh().filter((name) => existsSync(join(config.records, name.replace(/\.json$/, ".done")))).length;
    // Keep watching while the stand-in starts and shows its window.
    const watchUntil = Date.now() + 3_000;
    while (Date.now() < watchUntil) {
      tick();
      await Bun.sleep(5);
    }
    clearInterval(timer);
    tick();
    const modesAfter = modes();
    const stubs = fresh().map((name) => JSON.parse(readFileSync(join(config.records, name), "utf8")) as StubRecord);
    const stubVisibleWindows = Object.fromEntries(stubs.map((stub) => [String(stub.pid), visibleWindowsOf(stub.pid)]));
    const controlRun = controlChild as ReturnType<typeof Bun.spawn> | null;
    const control = controlRun ? { pid: controlRun.pid, visible: visibleWindowsOf(controlRun.pid) } : null;
    if (controlRun) {
      controlRun.kill();
      await controlRun.exited;
    }
    results.push({
      name: scenario.name,
      opened,
      error,
      durationMs,
      consoleAttached: original !== null,
      joinedConsole: [...joined],
      modesSet,
      modesAfter,
      modesSeen,
      shown,
      stubs,
      stubsDoneAtReturn,
      stubVisibleWindows,
      control,
    });
    // Let this scenario's stand-ins finish before the next one starts.
    await Bun.sleep(3_500);
  }

  u.UnhookWinEvent(hook);
  if (original) {
    k.SetConsoleMode(conin!, original.input);
    k.SetConsoleMode(conout!, original.output);
  }
  if (conin !== null) k.CloseHandle(conin);
  if (conout !== null) k.CloseHandle(conout);
  writeFileSync(config.result, JSON.stringify(results, null, 2));
  process.exit(0);
}
