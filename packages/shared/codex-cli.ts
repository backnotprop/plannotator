/**
 * Where this machine's Codex CLI is: the `codex` on PATH, else the one the ChatGPT or Codex app carries (macOS), which
 * a person who has Codex only through the desktop app has and never puts on PATH. The Inbox (setup, launch, replies:
 * `AgentEnvironment.which("codex")`), Ask AI and the review's Codex jobs find it here, in both server runtimes.
 *
 * Node-safe: vendored into the Pi extension (apps/pi-extension/vendor.sh).
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The ChatGPT desktop app's own Codex CLI (macOS). */
export const INBOX_CODEX_DESKTOP_CLI = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
/** The Codex app's own Codex CLI (macOS). */
export const INBOX_CODEX_APP_CLI = "/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex";

/** The apps' own Codex CLIs, best first (macOS; the system-wide ones never under the test sandbox, or for a spec that runs without it). */
export function codexAppClis(platform: NodeJS.Platform, homeDir: string): string[] {
  if (platform !== "darwin") return [];
  return [
    ...(process.env.PLANNOTATOR_TEST_SANDBOX || process.env.PLANNOTATOR_TEST_NO_APPS ? [] : [INBOX_CODEX_DESKTOP_CLI, INBOX_CODEX_APP_CLI]),
    join(homeDir, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex"),
    join(homeDir, "Applications", "Codex.app", "Contents", "Resources", "codex-cli", "bin", "codex"),
  ];
}

/** The `codex` to run: `onPath` when there is one, else the first app's own CLI that exists, else null. */
export function findCodexCli(onPath: string | null, platform: NodeJS.Platform = process.platform, homeDir: string = homedir()): string | null {
  return onPath ?? codexAppClis(platform, homeDir).find((cli) => existsSync(cli)) ?? null;
}

/** `command` as given, but a bare `codex` that is not on PATH (`which`) runs an app's own CLI when there is one. */
export function withCodexCli(command: string[], which: (name: string) => string | null, platform: NodeJS.Platform = process.platform, homeDir: string = homedir()): string[] {
  if (command[0] !== "codex" || which("codex")) return command;
  const app = findCodexCli(null, platform, homeDir);
  return app ? [app, ...command.slice(1)] : command;
}
