/**
 * Where the Claude usage read and Add/Remove (inbox-claude-usage.ts, inbox-claude-accounts.ts) find `claude`: on the
 * Inbox's own PATH, else where a launch also looks (inbox-launch.ts `environment`): the login shell's PATH folders and
 * Claude Code's install folders. An Inbox started with a short PATH (a login item, another app, a service; on Linux the
 * native installer's `~/.local/bin` is added only by the shell's profile) otherwise took Claude Code for not installed
 * while its launches started it, and the Usage panel showed no Claude account at all.
 */

import { join } from "node:path";
import { findCli } from "@plannotator/shared/cli-lookup";
import type { AgentEnvironment } from "./inbox-agents";

/** Where Claude Code's own installers put `claude`: the native installer, and the older local install. */
export const claudeInstallFolders = (homeDir: string): string[] => [join(homeDir, ".local", "bin"), join(homeDir, ".claude", "local")];

/**
 * `environment`, with `claude` also found in `folders()` when its PATH has none. A `claude` found there runs with its
 * folder first on PATH, so an npm install's `claude` finds the `node` beside it. Never on Windows (`findCli`).
 */
export function claudeBeyondPath(environment: AgentEnvironment, folders: () => readonly string[]): AgentEnvironment {
  const beyond = () => (environment.which("claude") ? null : findCli("claude", { platform: environment.platform, pathValue: "", loginFolders: [], folders: folders() }));
  return {
    platform: environment.platform,
    homeDir: environment.homeDir,
    get env() {
      const hit = beyond();
      return hit ? { ...environment.env, PATH: [hit.folder, environment.env.PATH].filter(Boolean).join(":") } : environment.env;
    },
    which: (command) => environment.which(command) ?? (command === "claude" ? (beyond()?.file ?? null) : null),
    run: (argv, options) => environment.run(argv, options),
  };
}
