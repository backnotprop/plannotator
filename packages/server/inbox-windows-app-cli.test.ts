import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appCliOf } from "./inbox-windows-app-cli";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});
function files(contents: Record<string, string>) {
  const folder = mkdtempSync(join(tmpdir(), "plannotator-app-cli-"));
  folders.push(folder);
  for (const [name, text] of Object.entries(contents)) writeFileSync(join(folder, name), text);
  return (name: string) => join(folder, name);
}
const none = () => null;

test("Orca: the program beside orca.cmd runs, so cmd.exe never reads the prompt", () => {
  const at = files({ "orca.cmd": '@echo off\r\n"%LAUNCHER%" %*\r\n', "orca.exe": "" });
  expect(appCliOf(at("orca.cmd"), "win32", none)).toEqual({ argv: [at("orca.exe")], env: {} });
});

test("T3 Code's desktop command: its app runs the command's file as Node, a percent sign in the folder kept", () => {
  const at = files({ "T3 100%.exe": "" });
  const exe = at("T3 100%.exe").replaceAll("%", "%%");
  const entry = at("bin.mjs");
  writeFileSync(at("t3.cmd"), ["@echo off", "rem Written by T3 Code: runs the desktop app's bundled t3 CLI.", 'set "ELECTRON_RUN_AS_NODE=1"', `if exist "${exe}" goto run`, ":run", `"${exe}" "${entry}" %*`, 'set "t3_exit=%ERRORLEVEL%"', ""].join("\r\n"));
  expect(appCliOf(at("t3.cmd"), "win32", none)).toEqual({ argv: [at("T3 100%.exe"), entry], env: { ELECTRON_RUN_AS_NODE: "1" } });
});

test("T3 Code's installed command names its program; moved or unreadable, there is no T3 here", () => {
  const at = files({ "program.exe": "" });
  writeFileSync(at("t3.cmd"), `@echo off\r\n"${at("program.exe")}" %*`);
  expect(appCliOf(at("t3.cmd"), "win32", none)).toEqual({ argv: [at("program.exe")], env: {} });
  rmSync(at("program.exe"));
  expect(appCliOf(at("t3.cmd"), "win32", none)).toBeNull();
  writeFileSync(at("t3.cmd"), "@echo off\r\necho hello\r\n");
  expect(appCliOf(at("t3.cmd"), "win32", none)).toBeNull();
});
