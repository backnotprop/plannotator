import { expect, test } from "bun:test";
import { terminalWindowArgv } from "./inbox-launch-terminal-window";

const none = () => null;
const command = `Set-Location -LiteralPath 'C:\\Users\\Zoë & co\\it''s "here"'; claude attach abc`;

test("Windows: cmd.exe and start never see the command's own characters, and PowerShell gets it whole", () => {
  const argv = terminalWindowArgv(command, "win32", none, { SystemRoot: "C:\\Windows" })!;
  expect(argv[0]).toBe("C:\\Windows\\System32\\cmd.exe");
  expect(argv.at(-1)).toMatch(/^[A-Za-z0-9+/=]+$/);
  expect(Buffer.from(argv.at(-1)!, "base64").toString("utf16le")).toBe(command);
});

test("macOS: the command is an argument of the script, never part of its text", () => {
  const argv = terminalWindowArgv(command, "darwin", (name) => `/usr/bin/${name}`)!;
  expect(argv.at(-1)).toBe(command);
  expect(argv.slice(0, -1).join("\n")).not.toContain("attach");
});

test("Linux has none", () => {
  expect(terminalWindowArgv(command, "linux", none)).toBeNull();
});
