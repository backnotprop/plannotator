import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { realProcessTimeout } from "../../tests/helpers/real-process-timeout";
import { foldEnvPath } from "./env-path";
import { antigravityHandoffCommand } from "./inbox-launch-antigravity";
import { findLaunchCli } from "./inbox-launch-cli-lookup";
import { museArgv } from "./inbox-launch-muse";
realProcessTimeout();

const roots: string[] = [];
const tempDir = (name: string) => {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), `plannotator ${name} `)));
  roots.push(dir);
  return dir;
};
afterAll(() => {
  for (const dir of roots) rmSync(dir, { recursive: true, force: true, maxRetries: 10 });
});

test("a copied resume line for a Windows folder is PowerShell, and one that takes over waits for the Inbox's process", () => {
  expect(antigravityHandoffCommand("C:\\Users\\Jo's\\app", "c-1", 412, "win32")).toBe(
    "Set-Location -LiteralPath 'C:\\Users\\Jo''s\\app'; if ($?) { Wait-Process -Id 412 -ErrorAction SilentlyContinue; agy --conversation c-1 }",
  );
});

describe.skipIf(process.platform !== "win32")("on Windows", () => {
  const node = () => Bun.which("node")!;

  test("an agent is found by .exe, then .cmd, never in the project or by a relative PATH entry", () => {
    const [first, second, project] = [tempDir("first"), tempDir("second"), tempDir("project")];
    for (const file of [join(first, "agy.cmd"), join(second, "agy.exe"), join(second, "agy.cmd"), join(project, "agy.exe")]) writeFileSync(file, "");
    expect(findLaunchCli("agy", "win32", { Path: `.;${project};${first};${second}` }, project.toUpperCase())).toBe(join(first, "agy.cmd"));
    expect(findLaunchCli("agy", "win32", { Path: second })).toBe(join(second, "agy.exe"));
    expect(findLaunchCli("agy", "win32", { Path: `.;${project}\\` }, project)).toBeNull();
  });

  test("Muse Code's own launcher passes the Inbox's lines through whole, and ends with them", async () => {
    const dir = tempDir("muse");
    writeFileSync(join(dir, "echo.js"), "process.stdin.on('data', (d) => process.stdout.write(d)); process.stdin.on('end', () => process.exit(7));");
    writeFileSync(join(dir, "muse.cmd"), "@echo off\r\nexit /b 99\r\n");
    writeFileSync(join(dir, ".muse-launcher.ps1"), `function Invoke-Main { & '${node()}' (Join-Path $PSScriptRoot 'echo.js') @args; exit $LASTEXITCODE }\r\nInvoke-Main @args\r\n`);
    const proc = Bun.spawn(museArgv(join(dir, "muse.cmd"), false), { stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
    const line = `${JSON.stringify({ text: "naïve – “quotes” 日本語 %PATH% !x!" })}\n`;
    proc.stdin.write(line);
    await proc.stdin.flush();
    const { value } = await proc.stdout.getReader().read();
    expect(new TextDecoder().decode(value)).toBe(line);
    await proc.stdin.end();
    expect(await proc.exited).toBe(7);
  });

  test("the copied line opens the agent's own command in the folder", () => {
    const folder = tempDir("it's a project");
    const bin = tempDir("bin");
    mkdirSync(bin, { recursive: true });
    writeFileSync(join(bin, "agy.cmd"), "@echo off\r\necho %CD%^|%*\r\n");
    const env = foldEnvPath({ ...process.env, PATH: `${bin};${process.env.SystemRoot}\\System32` }, "win32");
    const run = Bun.spawnSync([Bun.which("powershell.exe")!, "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", antigravityHandoffCommand(folder, "c-1", 4_194_300, "win32")], { env, windowsHide: true });
    expect([run.stdout.toString().trim(), run.stderr.toString().trim()]).toEqual([`${folder}|--conversation c-1`, ""]);
  });
});
