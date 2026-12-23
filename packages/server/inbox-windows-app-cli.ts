import { existsSync, readFileSync } from "node:fs";
import { win32 } from "node:path";
import { launchCliArgv } from "./inbox-launch-windows-cli";

export interface AppCli {
  argv: string[];
  env: Record<string, string>;
}

const BATCH = /\.(?:cmd|bat)$/i;
const RUNS_ONE_PROGRAM = /^"([^"\r\n]+\.exe)"(?: "([^"\r\n]+)")? %\*[ \t]*$/im;

export function appCliOf(command: string, platform: NodeJS.Platform, which: (name: string) => string | null): AppCli | null {
  if (platform !== "win32" || !BATCH.test(command)) return { argv: [command], env: {} };
  const beside = command.replace(BATCH, ".exe");
  if (existsSync(beside)) return { argv: [beside], env: {} };
  let text: string;
  try {
    text = readFileSync(command, "utf8");
  } catch {
    return null;
  }
  const runs = RUNS_ONE_PROGRAM.exec(text);
  const plain = (value: string) => value.replaceAll("%%", "%");
  if (runs && win32.isAbsolute(plain(runs[1]!))) {
    const argv = [plain(runs[1]!), ...(runs[2] ? [plain(runs[2])] : [])];
    if (!existsSync(argv[0]!)) return null;
    const electron = /^set "ELECTRON_RUN_AS_NODE=1"/im.test(text);
    return { argv, env: electron ? { ELECTRON_RUN_AS_NODE: "1" } : {} };
  }
  try {
    return { argv: launchCliArgv([command], platform, which), env: {} };
  } catch {
    return null;
  }
}
