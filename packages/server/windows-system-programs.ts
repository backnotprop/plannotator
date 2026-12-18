import { win32 } from "node:path";

/**
 * The system's own Windows folder, cmd.exe and Windows PowerShell, by absolute
 * path, so a launch never looks either program up by name: a bare `cmd.exe`
 * is resolved from PATH (and, under Node, the current folder first), where a
 * planted copy could win. The folder comes from the environment (Windows may
 * sit on any drive), as apps/hook/hooks/mod/shell.ts finds it.
 *
 * Node-safe (no Bun APIs). The same helper as PR #4465's copy in
 * auto-update.ts, which can import it from here.
 */
export function windowsSystemPrograms(env: NodeJS.ProcessEnv = process.env): { root: string; cmd: string; powershell: string } {
  const root = [env.SystemRoot, env.SYSTEMROOT, env.windir, env.WINDIR].find((dir) => dir && /^[A-Za-z]:[\\/]/.test(dir)) ?? "C:\\Windows";
  const system32 = win32.join(root, "System32");
  return {
    root,
    cmd: win32.join(system32, "cmd.exe"),
    powershell: win32.join(system32, "WindowsPowerShell", "v1.0", "powershell.exe"),
  };
}
