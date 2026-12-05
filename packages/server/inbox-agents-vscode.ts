/**
 * Where VS Code's `code --add-mcp` cannot be run for the person, so VS Code is connected by hand there
 * (inbox-agents.ts `vscodeWay`). Decided before anything is run, so nothing can reach a VS Code window.
 */
import { realpathSync } from "node:fs";

/**
 * Windows: `code` is `code.cmd`, run through cmd.exe, which can't be handed the `--add-mcp` JSON safely (its
 * quotes): the run would be refused. Settings → Agents has Install in VS Code instead.
 */
export const VSCODE_WINDOWS_BY_HAND = 'on Windows its code command can\'t be handed the server safely; use Install in VS Code under "Not found on this computer" in Settings → Agents';

/**
 * A terminal of a remote window (Remote-SSH, WSL, a dev container, Codespaces): `code` is VS Code's remote command
 * (`bin/remote-cli/code`, src/vs/server/node/server.cli.ts), which has no `--add-mcp`: it drops the option and asks
 * the person's window to open instead. VS Code sets `VSCODE_IPC_HOOK_CLI` only in a remote window's extension host and
 * terminals (src/vs/workbench/api/node/extHostExtensionService.ts: `remote.isRemote`), never in a local one.
 */
export const VSCODE_REMOTE_BY_HAND = "this code is VS Code's remote terminal command, which can't add a server; add plannotator-inbox with VS Code's MCP: Add Server command";

/**
 * WSL outside a VS Code terminal: WSL puts the Windows PATH on its own, so `code` is Windows' VS Code
 * (`/mnt/c/…/Microsoft VS Code/bin/code`). Its `--add-mcp` would write a Linux command into the Windows profile, where
 * it can never start, and Plannotator (reading WSL's own folder) would neither find nor remove it.
 */
export const VSCODE_WSL_BY_HAND = "in WSL this code is Windows' VS Code, which can't start a server from WSL; add plannotator-inbox with VS Code's MCP: Add Server command";

/** Why VS Code is connected by hand here (Windows, WSL, a remote terminal's `code`), or null when `code --add-mcp` can run. */
export function vscodeByHand(platform: NodeJS.Platform, env: Readonly<Record<string, string | undefined>>, code: string | null): string | null {
  if (platform === "win32") return VSCODE_WINDOWS_BY_HAND;
  if (env.VSCODE_IPC_HOOK_CLI) return VSCODE_REMOTE_BY_HAND;
  const real = code ? realPathOr(code) : null;
  if (real && /[\\/]remote-cli[\\/]/.test(real)) return VSCODE_REMOTE_BY_HAND;
  if (env.WSL_DISTRO_NAME || env.WSL_INTEROP) return VSCODE_WSL_BY_HAND;
  if (real && /^\/mnt\/[a-zA-Z]\//.test(real)) return VSCODE_WSL_BY_HAND;
  return null;
}

function realPathOr(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}
