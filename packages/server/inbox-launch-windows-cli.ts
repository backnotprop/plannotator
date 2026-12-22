import { existsSync, readFileSync } from "node:fs";
import { win32 } from "node:path";
import { killWindowsProcessTree, resolveWindowsCommandShim } from "@plannotator/ai/providers/command-path";

const SCRIPT = /\.(?:cmd|bat)$/i;
const NATIVE = /\.(?:exe|com)$/i;
/** The file a shim passes its arguments to: `"%dp0%\…"` (npm), `"%~dp0\…"` (pnpm, yarn), `"%~dp0pi-launcher.js"` (Pi's installer). */
const TARGET = /"%(?:~dp0|dp0%)\\*([^"%]+)"[ \t]+%\*/gi;
/** What runs that file: npm sets `_prog`, pnpm names it on the line; Pi's installer sets `node`. */
const RUNTIME = [/SET "_prog=([a-z]+)"/i, /^[ \t]*"?([a-z]+)"?[ \t]+"%(?:~dp0|dp0%)/im, /^[ \t]*"%(node)%"[ \t]+"%~dp0/im];

function shimArgv(path: string, which: (name: string) => string | null, depth = 0): string[] {
  if (!SCRIPT.test(path)) return [path];
  const refuse = (why: string) => new Error(`Can't start ${path}: ${why}`);
  const text = readFileSync(path, "utf8");
  const relative = [...text.matchAll(TARGET)].at(-1)?.[1];
  const target = relative ? win32.join(win32.dirname(path), relative) : null;
  if (!target || depth > 3 || !existsSync(target)) throw refuse("the Inbox can't tell which program it runs. Install it with npm, pnpm, yarn or Bun.");
  if (NATIVE.test(target)) return [target];
  if (SCRIPT.test(target)) return shimArgv(target, which, depth + 1);
  const runtime = RUNTIME.map((pattern) => pattern.exec(text)?.[1]?.toLowerCase()).find(Boolean);
  if (runtime !== "node" && runtime !== "bun") throw refuse("the Inbox can't tell which program it runs. Install it with npm, pnpm, yarn or Bun.");
  const beside = win32.join(win32.dirname(path), `${runtime}.exe`);
  const found = existsSync(beside) ? beside : which(runtime);
  if (!found) throw refuse(`${runtime === "node" ? "Node.js" : "Bun"} is not on the Inbox's PATH.`);
  return [...shimArgv(found, which, depth + 1), target];
}

/** Keep RPC stdin/stdout and the agent's arguments intact: never send a launch through cmd.exe. */
export function launchCliArgv(argv: string[], platform: NodeJS.Platform, which: (name: string) => string | null): string[] {
  if (platform !== "win32") return argv;
  const [file, ...args] = argv;
  return [...shimArgv(resolveWindowsCommandShim(file!, platform), which), ...args];
}

/** Call only while an owned child is still running. A Windows npm launcher may have a native child. */
export function killLaunchChild(child: { pid?: number; kill(signal?: NodeJS.Signals): void }, platform: NodeJS.Platform, signal?: NodeJS.Signals): void {
  if (platform !== "win32" || !killWindowsProcessTree(child.pid, platform)) child.kill(signal);
}
