import { existsSync, readFileSync } from "node:fs";
import { win32 } from "node:path";
import { shimEntry } from "@plannotator/acp-client/spawn-plan";
import { killWindowsProcessTree, resolveWindowsCommandShim } from "@plannotator/ai/providers/command-path";

/** Keep RPC stdin/stdout and the agent's arguments intact: never send a launch through cmd.exe. */
export function launchCliArgv(argv: string[], platform: NodeJS.Platform, which: (name: string) => string | null): string[] {
  if (platform !== "win32") return argv;
  const [file, ...args] = argv;
  const path = resolveWindowsCommandShim(file!, platform);
  if (!/\.(?:cmd|bat)$/i.test(path)) return [path, ...args];
  const text = readFileSync(path, "utf8");
  // npm shims store their directory in %dp0%; the native Pi installer invokes its own JS launcher directly.
  const managedPi = /^"%node%" "%~dp0pi-launcher\.js" %\*\s*$/im.test(text);
  const entry = shimEntry(path, text) ?? (managedPi ? win32.join(win32.dirname(path), "pi-launcher.js") : null);
  if (!entry || !existsSync(entry)) throw new Error(`Can't start ${path}: expected an npm CLI shim or Pi's native installer.`);
  const beside = win32.join(win32.dirname(path), "node.exe");
  const node = existsSync(beside) ? beside : which("node");
  if (!node || !/\.exe$/i.test(node)) throw new Error(`Can't start ${path}: Node.js is not on the Inbox's PATH.`);
  return [node, entry, ...args];
}

/** Call only while an owned child is still running. A Windows npm launcher may have a native child. */
export function killLaunchChild(child: { pid?: number; kill(signal?: NodeJS.Signals): void }, platform: NodeJS.Platform, signal?: NodeJS.Signals): void {
  if (platform !== "win32" || !killWindowsProcessTree(child.pid, platform)) child.kill(signal);
}
