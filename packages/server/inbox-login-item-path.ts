/**
 * The PATH of an Inbox the login item started (#4176). launchd and systemd start it with a short PATH
 * (`/usr/bin:/bin:/usr/sbin:/sbin` on macOS), so `gh`, `codex` and `claude` from Homebrew or `~/.local/bin` looked
 * missing, and every restart the Inbox starts itself passed that PATH on.
 *
 * The login item marks its start (`PLANNOTATOR_INBOX_LOGIN_ITEM=1`, inbox-scheduled-login.ts). That start alone, just
 * before it serves, reads the person's login shell once with the read a launch already does (`createLoginEnv`:
 * `$SHELL -ilc` printing `env -0`, no stdin, 5 s at most, its process group killed on the limit) and takes only PATH:
 * the shell's folders first, then those of its own the shell lacks. The marker is dropped at once, whatever happens,
 * so the restarts this Inbox starts inherit the fuller PATH and read no shell. Any other start (a person's
 * `plannotator inbox`, a hook, an agent) has no marker and reads nothing.
 *
 * A PATH set on the login item itself is the person's and is left exactly as it is, with no shell read: on macOS a
 * `PATH` in the plist's `EnvironmentVariables` (kept across rewrites, #3974); on Linux one the unit's drop-ins set (the
 * service's PATH differs from the user manager's). When that cannot be told, PATH is left as well. Each outcome writes
 * one line to the login item's log (`inbox/inbox.log` on macOS, the user journal on Linux), never a folder name.
 */
import { homedir } from "node:os";
import { join } from "node:path";
import { createAgentEnvironmentFor } from "./inbox-agents";
import { createLoginEnv, LOGIN_ENV_FALLBACKS } from "./inbox-launch-env";
import { INBOX_LOGIN_ITEM_ENV, INBOX_LOGIN_LABEL, loginCommandWithin, type LoginRunner } from "./inbox-scheduled-login";
import { envPathOf, joinPathFolders, pathFoldersOf } from "./env-path";

export type LoginItemPathOutcome = "skipped" | "applied" | "kept" | "failed";

/** The shell's PATH folders first, then any of the Inbox's own the shell lacks, none twice. */
export function mergeLoginItemPath(shellPath: string | undefined, ownPath: string | undefined, platform: NodeJS.Platform): string {
  return joinPathFolders([...pathFoldersOf(shellPath, platform), ...pathFoldersOf(ownPath, platform)], platform);
}

/**
 * Whether the login item sets PATH itself (true), leaves it to launchd or systemd (false), or that can't be told (null).
 * macOS: a `PATH` entry in the plist's `EnvironmentVariables`, read by plutil. Linux: the service's PATH differs from the
 * user manager's (`systemctl --user show-environment`), which only the unit or a drop-in can do.
 */
export async function loginItemSetsPath(o: { platform: NodeJS.Platform; home: string; env: Readonly<Record<string, string | undefined>>; run: LoginRunner }): Promise<boolean | null> {
  try {
    if (o.platform === "darwin") {
      const plist = join(o.home, "Library", "LaunchAgents", `${INBOX_LOGIN_LABEL}.plist`);
      const { code, stdout } = await o.run(["/usr/bin/plutil", "-extract", "EnvironmentVariables", "json", "-o", "-", plist]);
      if (code !== 0 || !stdout) return null;
      const vars: unknown = JSON.parse(stdout);
      if (!vars || typeof vars !== "object" || Array.isArray(vars)) return null;
      return "PATH" in vars;
    }
    if (o.platform === "linux") {
      const { code, stdout } = await o.run(["systemctl", "--user", "show-environment"]);
      if (code !== 0 || !stdout) return null;
      const line = stdout.split("\n").find((l) => l.startsWith("PATH="));
      // Missing, or printed escaped ($'…') as systemd does for unusual characters: can't be compared.
      if (line === undefined || line.startsWith("PATH=$'")) return null;
      return line.slice("PATH=".length) !== (o.env.PATH ?? "");
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * At an Inbox start: with the login item's marker, take PATH from the login shell (see the file comment). `env` is
 * changed in place (the real one is `process.env`). `readLogin` gives null when the shell did not answer.
 */
export async function applyLoginItemPath(o: {
  env: Record<string, string | undefined>;
  platform: NodeJS.Platform;
  itemSetsPath: () => Promise<boolean | null>;
  readLogin: () => Promise<Readonly<Record<string, string>> | null>;
  log: (line: string) => void;
}): Promise<LoginItemPathOutcome> {
  const marked = o.env[INBOX_LOGIN_ITEM_ENV] === "1";
  delete o.env[INBOX_LOGIN_ITEM_ENV];
  if (!marked || o.platform === "win32") return "skipped";
  const sets = await o.itemSetsPath().catch(() => null);
  if (sets !== false) {
    o.log(sets ? "Inbox login item: the login item sets PATH; keeping it as it is." : "Inbox login item: could not tell whether the login item sets PATH; keeping PATH as it is.");
    return "kept";
  }
  const login = await o.readLogin().catch(() => null);
  const shellPath = login ? envPathOf(login, o.platform) : undefined;
  if (!shellPath) {
    o.log("Inbox login item: could not read the login shell's PATH; keeping PATH as it is.");
    return "failed";
  }
  const own = o.env.PATH;
  o.env.PATH = mergeLoginItemPath(shellPath, own, o.platform);
  const added = pathFoldersOf(o.env.PATH, o.platform).length - new Set(pathFoldersOf(own, o.platform)).size;
  o.log(`Inbox login item: PATH from the login shell, ${added} more folder${added === 1 ? "" : "s"}.`);
  return "applied";
}

/**
 * The login shell's env, read as a launch reads it (`createLoginEnv`: `$SHELL` from `env`, else the account's; 5 s
 * unless `timeoutMs`), or null when the shell failed or did not answer in time.
 */
export function readLoginShellEnv(o: { platform: NodeJS.Platform; home: string; env: () => Readonly<Record<string, string | undefined>>; timeoutMs?: number }) {
  const read = createLoginEnv({
    run: (argv, r) => createAgentEnvironmentFor({ platform: o.platform, homeDir: o.home, env: r.env }).run(argv, { timeoutMs: r.timeoutMs }),
    env: o.env,
    timeoutMs: o.timeoutMs,
  });
  return async (): Promise<Readonly<Record<string, string>> | null> => {
    const login = await read();
    return LOGIN_ENV_FALLBACKS.has(login) ? null : login;
  };
}

/** This process's start: `process.env`, the account's login shell, the login item's own file. */
export function applyLoginItemPathAtStart(): Promise<LoginItemPathOutcome> {
  // A sandboxed test Inbox reads no shell (inbox.ts `loginEnv`): its PATH stays what the test gave it.
  if (process.env.PLANNOTATOR_TEST_SANDBOX || process.env[INBOX_LOGIN_ITEM_ENV] === undefined) return Promise.resolve("skipped");
  const platform = process.platform;
  return applyLoginItemPath({
    env: process.env,
    platform,
    itemSetsPath: () => loginItemSetsPath({ platform, home: homedir(), env: process.env, run: loginCommandWithin(2_000) }),
    readLogin: readLoginShellEnv({ platform, home: homedir(), env: () => process.env }),
    log: (line) => process.stderr.write(`${line}\n`),
  });
}
