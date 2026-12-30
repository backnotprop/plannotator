import { powerShellEncoded } from "./inbox-run-shell";
import { windowsSystemPrograms } from "./windows-system-programs";

const TERMINAL_SCRIPT = ["on run argv", 'tell application "Terminal"', "activate", "do script (item 1 of argv)", "end tell", "end run"];

export function terminalWindowArgv(command: string, platform: NodeJS.Platform, which: (name: string) => string | null, env: NodeJS.ProcessEnv = process.env): string[] | null {
  const osascript = which("osascript");
  if (osascript) return [osascript, ...TERMINAL_SCRIPT.flatMap((line) => ["-e", line]), command];
  if (platform !== "win32") return null;
  const system = windowsSystemPrograms(env);
  return [system.cmd, "/d", "/c", "start", "", which("pwsh") ?? system.powershell, "-NoLogo", "-NoExit", "-ExecutionPolicy", "Bypass", "-EncodedCommand", powerShellEncoded(command)];
}
