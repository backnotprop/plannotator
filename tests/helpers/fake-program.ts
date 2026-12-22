import { chmodSync, rmSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";

/** `bin/<name>` that runs `script` (in `bin`): a shell script, or on Windows the `.cmd` npm installs, run by the real Node. */
export function writeFakeProgram(bin: string, name: string, script: string): void {
  if (process.platform === "win32") {
    writeFileSync(join(bin, `${name}.cmd`), `@ECHO off\r\nSETLOCAL\r\nSET dp0=%~dp0\r\n"node"  "%dp0%\\${script}" %*\r\n`);
    return;
  }
  writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, script)}" "$@"\n`);
  chmodSync(join(bin, name), 0o755);
}

/** A PATH with `bins` first and only the system's own programs (and, on Windows, Node) after them. */
export function fakeProgramPath(...bins: string[]): string {
  if (process.platform !== "win32") return [...bins, "/usr/bin", "/bin"].join(delimiter);
  const node = Bun.which("node");
  if (!node) throw new Error("Node.js must be on PATH: the stand-in agents run on it");
  const system = process.env.SystemRoot ?? "C:\\Windows";
  return [...bins, dirname(node), join(system, "System32"), system].join(delimiter);
}

/** The Inbox's own env in a test: on Windows, which has no login shell, it is where the person's variables come from. */
export function fakeOwnEnv(own: Record<string, string>, login: Record<string, string>): Record<string, string> {
  return process.platform === "win32" ? { ...login, ...own } : own;
}

/** Removes a test's folder once the processes that had it as their folder have ended (Windows keeps it until then). */
export async function removeOnceFree(dir: string, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  for (;;) {
    try {
      return rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      if (process.platform !== "win32" || Date.now() > end) throw error;
      await Bun.sleep(100);
    }
  }
}
