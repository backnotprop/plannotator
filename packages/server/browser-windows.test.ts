/**
 * #1893 on real Windows: opening the browser from inside a host's process
 * (OpenCode's embedded plan review calls openBrowser in OpenCode's own
 * process) must not touch the host's console, its output or its screen.
 *
 * A stand-in browser (tests/helpers/windows-browser-stub.ts, compiled to a
 * windowless .exe in a folder whose name has a space, never a real browser,
 * so nothing at all should appear on screen) is reached
 * two ways: as PLANNOTATOR_BROWSER, and as the handler of a made-up URL
 * scheme registered for this user, so the default `start <url>` reaches it
 * too. A probe process (tests/helpers/windows-console-probe.ts) with a
 * console and piped stdout/stderr calls the openers and reports what
 * happened: who joined its console, its console modes, every window shown.
 * The old Bun Shell launch runs too, as the control that the console
 * detector sees cmd.exe join; Notepad started with a normal window is the
 * control that the window detectors see windows on this runner.
 *
 * Not shown here: OpenCode's TUI itself on a real desktop. On the runner the
 * old launch joins the console but leaves its modes as they were, so the
 * exact mode change behind #1893 is not reproduced here.
 *
 * It opens Notepad for a moment, writes a URL scheme under HKCU (removed
 * again) and can leave its temp folder behind, so it runs only where
 * PLANNOTATOR_WINDOWS_BROWSER_PROBE=1 is set on Windows: the Windows workflow's
 * `pi-extension-ai-runtime-windows` job.
 */
import { afterAll, beforeAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { LINGER_MS } from "../../tests/helpers/windows-browser-stub";
import type { ProbeConfig, ProbeResult, ProbeScenario } from "../../tests/helpers/windows-console-probe";
import { windowsSystemPrograms } from "./windows-system-programs";

const enabled = process.platform === "win32" && process.env.PLANNOTATOR_WINDOWS_BROWSER_PROBE === "1";
const repoRoot = resolve(import.meta.dir, "../..");
const SCHEME = `plannotator-probe-${process.pid}`;
const SCHEME_KEY = `HKCU\\Software\\Classes\\${SCHEME}`;
/**
 * Text cmd.exe acts on, in every URL: `&` ends a command, `%PATH%` (and its
 * substitution and substring forms) and `!PATH!` expand, `^` escapes.
 */
const HOSTILE = "a=1&b=%PATH%&c=^d&s=%PATH:a=b%&t=%PATH:~0,3%&p=%%&v=!PATH!";

const SCENARIOS: ProbeScenario[] = [
  { name: "default", kind: "open", url: `${SCHEME}://plan/default?${HOSTILE}` },
  // A literal space too: the stand-in gets the URL as one argument.
  { name: "configured", kind: "open", url: `http://localhost:1/configured?${HOSTILE}&e=f g` },
  { name: "detached", kind: "detached", url: `http://localhost:1/detached?${HOSTILE}&e=f g` },
  { name: "legacy", kind: "legacy", url: `${SCHEME}://plan/legacy` },
  { name: "window", kind: "window", url: "" },
];

setDefaultTimeout(240_000);

function reg(...args: string[]): void {
  const exe = join(windowsSystemPrograms().root, "System32", "reg.exe");
  const run = Bun.spawnSync([exe, ...args], { stdout: "pipe", stderr: "pipe", windowsHide: true });
  if (run.exitCode !== 0) throw new Error(`reg ${args.join(" ")}: ${run.stderr.toString()}`);
}

describe.skipIf(!enabled)("opening the browser on Windows leaves the host's console alone (#1893)", () => {
  let root = "";
  let registered = false;
  let stubExe = "";
  let probe: { stdout: string; stderr: string; exitCode: number | null };
  const results = new Map<string, ProbeResult>();
  const result = (name: string): ProbeResult => {
    const found = results.get(name);
    if (!found) throw new Error(`no result for ${name}`);
    return found;
  };

  beforeAll(async () => {
    root = mkdtempSync(join(tmpdir(), "plannotator-browser-win-"));
    // A home of its own, inside this test's folder, for the build and the probe: what the
    // programs they start leave there goes with it.
    const home = join(root, "home");
    mkdirSync(home);
    const ownHome = { HOME: home, USERPROFILE: home };
    const stubDir = join(root, "stand in");
    mkdirSync(join(stubDir, "records"), { recursive: true });
    stubExe = join(stubDir, "stand in browser.exe");
    const build = Bun.spawnSync(
      [process.execPath, "build", "--compile", "--no-compile-autoload-dotenv", "--no-compile-autoload-bunfig", "--no-compile-autoload-tsconfig", "--no-compile-autoload-package-json", "--windows-hide-console", join(repoRoot, "tests/helpers/windows-browser-stub.ts"), "--outfile", stubExe],
      { cwd: repoRoot, stdout: "pipe", stderr: "pipe", windowsHide: true, env: { ...process.env, ...ownHome } },
    );
    if (build.exitCode !== 0) throw new Error(`compiling the stand-in failed: ${build.stderr.toString()}`);

    reg("add", SCHEME_KEY, "/ve", "/d", "URL:Plannotator probe", "/f");
    registered = true;
    reg("add", SCHEME_KEY, "/v", "URL Protocol", "/d", "", "/f");
    reg("add", `${SCHEME_KEY}\\shell\\open\\command`, "/ve", "/d", `"${stubExe}" "%1"`, "/f");
    reg("query", `${SCHEME_KEY}\\shell\\open\\command`, "/ve");

    const config: ProbeConfig = {
      scenarios: SCENARIOS.map((scenario) =>
        scenario.name === "configured" || scenario.name === "detached" ? { ...scenario, plannotatorBrowser: stubExe } : scenario,
      ),
      records: join(stubDir, "records"),
      result: join(root, "result.json"),
      visibleProgram: join(windowsSystemPrograms().root, "System32", "notepad.exe"),
    };
    writeFileSync(join(root, "config.json"), JSON.stringify(config));
    // A console of its own when this process has none; stdout and stderr are pipes, as a host's are.
    const child = Bun.spawn([process.execPath, join(repoRoot, "tests/helpers/windows-console-probe.ts"), join(root, "config.json")], {
      cwd: repoRoot,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      env: {
        ...process.env,
        ...ownHome,
        PLANNOTATOR_DATA_DIR: join(root, "data"),
        PLANNOTATOR_INBOX_CONNECT: "0",
      },
    });
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
    probe = { stdout, stderr, exitCode };
    if (exitCode !== 0) throw new Error(`the probe failed (${exitCode}): ${stderr}`);
    for (const found of JSON.parse(readFileSync(config.result, "utf8")) as ProbeResult[]) results.set(found.name, found);
    // Everything it saw, for the job log.
    console.log(JSON.stringify([...results.values()], null, 2));
  }, 240_000);

  afterAll(async () => {
    if (registered) reg("delete", SCHEME_KEY, "/f");
    // Let the last stand-ins finish before their folder goes.
    await Bun.sleep(LINGER_MS);
    if (!root) return;
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    } catch (error) {
      // Windows' URL handling (what `start <url>` goes through) makes an
      // INetCache under the probe's home that it keeps open after the test.
      // Only a scratch folder on the runner stays behind; say so in the log.
      console.log(`left behind (still held by Windows): ${root}: ${error}; ${JSON.stringify(readdirSync(root, { recursive: true }))}`);
    }
  }, 60_000);

  const FIXED = ["default", "configured", "detached"];

  test("the stand-in gets each URL whole: & does not split it, %PATH% is not expanded, ^ and spaces stay", () => {
    for (const name of FIXED) {
      const found = result(name);
      const scenario = SCENARIOS.find((entry) => entry.name === name)!;
      expect({ name, error: found.error, opened: found.opened }).toEqual({ name, error: null, opened: name === "detached" ? "opened" : true });
      expect(found.stubs.map((stub) => stub.argv.at(-1))).toEqual([scenario.url]);
    }
  });

  test("cmd.exe never joins the caller's console, and the console keeps the TUI's modes", () => {
    for (const name of FIXED) {
      const found = result(name);
      expect({ name, joined: found.joinedConsole }).toEqual({ name, joined: [] });
      // Read every millisecond during the call, not only after it: a change cmd.exe undid on exit still broke the TUI meanwhile.
      if (found.consoleAttached) expect({ name, modes: found.modesSeen }).toEqual({ name, modes: [found.modesSet] });
    }
  });

  test("control: the old Bun Shell launch did join the caller's console, so the detector sees it", () => {
    expect(result("legacy").joinedConsole.length).toBeGreaterThan(0);
  });

  test("the openers write nothing to the caller's stdout or stderr and do not wait on the browser", () => {
    expect({ stdout: probe.stdout, stderr: probe.stderr }).toEqual({ stdout: "", stderr: "" });
    for (const name of ["default", "configured"]) {
      const found = result(name);
      expect({ name, doneAtReturn: found.stubsDoneAtReturn }).toEqual({ name, doneAtReturn: 0 });
      expect(found.durationMs).toBeLessThan(LINGER_MS);
    }
  });

  test("nothing appears on screen: no window is shown, for cmd.exe or anything else", () => {
    for (const name of FIXED) {
      const found = result(name);
      expect({ name, cmdPid: found.stubs[0]!.ppid, shown: found.shown }).toEqual({ name, cmdPid: found.stubs[0]!.ppid, shown: [] });
    }
  });

  test("control: a program started with a normal window is seen by both window detectors, by its pid", () => {
    const control = result("window").control!;
    expect(result("window").shown.some((window) => window.pid === control.pid)).toBe(true);
    expect(control.visible.length).toBeGreaterThan(0);
  });

  test("start does not hand the browser a hidden show state", () => {
    const STARTF_USESHOWWINDOW = 1;
    const SW_HIDE = 0;
    for (const name of FIXED) {
      const stub = result(name).stubs[0]!;
      const hidden = (stub.startFlags & STARTF_USESHOWWINDOW) !== 0 && stub.showWindow === SW_HIDE;
      expect({ name, hidden }).toEqual({ name, hidden: false });
    }
  });
});
