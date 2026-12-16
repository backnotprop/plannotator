/**
 * Where this machine's Codex CLI is: the `codex` on PATH, else the one the ChatGPT or Codex app carries (macOS), which
 * a person who has Codex only through the desktop app has and never puts on PATH. Setup (`codex mcp add`), launch and
 * reply delivery all find it here, through `AgentEnvironment.which("codex")` (inbox-agents.ts).
 */

import { existsSync } from "node:fs";
import { join } from "node:path";

/** The ChatGPT desktop app's own Codex CLI (macOS). */
export const INBOX_CODEX_DESKTOP_CLI = "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex";
/** The Codex app's own Codex CLI (macOS). */
export const INBOX_CODEX_APP_CLI = "/Applications/Codex.app/Contents/Resources/codex-cli/bin/codex";

/** The apps' own Codex CLIs, best first (macOS; the system-wide ones never under the test sandbox). */
export function codexAppClis(platform: NodeJS.Platform, homeDir: string): string[] {
  if (platform !== "darwin") return [];
  return [
    ...(process.env.PLANNOTATOR_TEST_SANDBOX ? [] : [INBOX_CODEX_DESKTOP_CLI, INBOX_CODEX_APP_CLI]),
    join(homeDir, "Applications", "ChatGPT.app", "Contents", "Resources", "codex-cli", "CodexCLI.app", "Contents", "MacOS", "codex"),
    join(homeDir, "Applications", "Codex.app", "Contents", "Resources", "codex-cli", "bin", "codex"),
  ];
}

/** The `codex` to run: `onPath` when there is one, else the first app's own CLI that exists, else null. */
export function findCodexCli(onPath: string | null, platform: NodeJS.Platform, homeDir: string): string | null {
  return onPath ?? codexAppClis(platform, homeDir).find((cli) => existsSync(cli)) ?? null;
}
