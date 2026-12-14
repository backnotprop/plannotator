/**
 * Add and Remove for the folder-per-account Accounts page (`experimental.accounts`, docs/agent-guides/inbox-accounts.md).
 *
 * Add starts Claude Code's own sign-in, `claude auth login --claudeai`, in a brand-new folder under
 * `<data dir>/accounts/claude/`, never one that holds a login (a second sign-in there would revoke the first). Claude
 * Code opens the sign-in page itself and prints its link; the window shows it to copy, and passes on a code when the
 * page shows one instead of finishing by itself. Plannotator never sees or stores the login.
 *
 * Once it exits signed in, the folder's account id (`oauthAccount.accountUuid` in its `.claude.json`, compared only
 * here and never passed on) is checked against Main's and every added folder's. The same account again is not added:
 * its new folder is deleted without signing out, so nothing can reach the login it repeats. Otherwise the account is
 * appended to `<data dir>/inbox/accounts.json` and the usage read (inbox-claude-usage.ts) shows it.
 *
 * Remove signs that folder out with `claude auth logout` (never killed before the hard limit: it writes the login),
 * then deletes the folder and its entry. Main is not on the list and cannot be removed.
 */

import { spawn as spawnChild, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { runUntilExit, type AgentEnvironment } from "./inbox-agents";
import { INBOX_ACCOUNTS_HARD_LIMIT_MS } from "./inbox-accounts";
import { claudeAccountDir, readClaudeAccountFolders, withoutLoginVariables } from "./inbox-claude-usage";

/** A sign-in the person left: past this, it is stopped and its folder, which holds no login yet, is deleted. */
export const CLAUDE_SIGN_IN_LIMIT_MS = 15 * 60_000;
/** How long Add waits for Claude Code to print the sign-in link. */
export const CLAUDE_SIGN_IN_LINK_WAIT_MS = 15_000;
const NAME_MAX = 80;
const CODE_MAX = 512;

export type ClaudeSignIn =
  | { state: "signing_in"; url: string | null }
  | { state: "done" }
  | { state: "duplicate"; sameAs: number }
  | { state: "failed" };

export type ClaudeRemove = { state: "removed" } | { state: "not_found" } | { state: "failed" };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

/** The name the person typed, trimmed; null when empty, too long, or one line it is not. */
export function accountName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim();
  return name && name.length <= NAME_MAX && !/[\u0000-\u001f\u007f]/.test(name) ? name : null;
}

/** A new folder id: the name's letters and digits, then a random tail, always a `FOLDER_ID`. */
function newId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "account";
  return `${slug}-${randomBytes(4).toString("hex")}`;
}

/** The account id a signed-in folder's `.claude.json` names, or null. */
function accountIdIn(file: string): string | null {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    const account = isRecord(parsed) && isRecord(parsed.oauthAccount) ? parsed.oauthAccount : null;
    return account && typeof account.accountUuid === "string" && account.accountUuid ? account.accountUuid : null;
  } catch {
    return null;
  }
}

/** The sign-in link Claude Code prints. */
const LINK = /https:\/\/\S+/;

export interface ClaudeAccountsOptions {
  environment: AgentEnvironment;
  dataDir: string;
  /** Defaults above; tests give short ones. */
  signInLimitMs?: number;
  linkWaitMs?: number;
  hardLimitMs?: number;
}

export function createClaudeAccounts({ environment, dataDir, signInLimitMs = CLAUDE_SIGN_IN_LIMIT_MS, linkWaitMs = CLAUDE_SIGN_IN_LINK_WAIT_MS, hardLimitMs = INBOX_ACCOUNTS_HARD_LIMIT_MS }: ClaudeAccountsOptions) {
  const listFile = join(dataDir, "inbox", "accounts.json");
  const signIns = new Map<string, { name: string; state: ClaudeSignIn; child: ChildProcess | null; cancelled?: boolean }>();

  const readList = (): Record<string, unknown> => {
    try {
      const parsed = JSON.parse(readFileSync(listFile, "utf8")) as unknown;
      return isRecord(parsed) ? parsed : {};
    } catch {
      return {};
    }
  };
  /** Replaced by rename, so a read never meets half a file. Other tools' lists (`codex`) are kept as they are. */
  const writeClaude = (change: (rows: unknown[]) => unknown[]) => {
    const list = readList();
    const rows = change(Array.isArray(list.claude) ? list.claude : []);
    mkdirSync(dirname(listFile), { recursive: true });
    const temp = `${listFile}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ ...list, claude: rows }, null, 2) + "\n", { mode: 0o600 });
    renameSync(temp, listFile);
  };

  /** Main's `.claude.json`: in its config folder when one is set, else in the home folder (as Claude Code keeps it). */
  const mainAccountFile = () => {
    const dir = environment.env.CLAUDE_CONFIG_DIR;
    return dir ? join(dir, ".claude.json") : join(environment.homeDir, ".claude.json");
  };

  const finish = (id: string, name: string, dir: string, exitCode: number | null) => {
    const entry = signIns.get(id);
    if (!entry || entry.state.state !== "signing_in") return;
    entry.child = null;
    if (entry.cancelled) {
      // The person cancelled it: whatever it reached, the folder goes and the sign-in is forgotten.
      rmSync(dir, { recursive: true, force: true });
      signIns.delete(id);
      return;
    }
    const signedIn = exitCode === 0 ? accountIdIn(join(dir, ".claude.json")) : null;
    if (!signedIn) {
      // No login was saved: the folder holds nothing to sign out.
      rmSync(dir, { recursive: true, force: true });
      entry.state = { state: "failed" };
      return;
    }
    const folders = readClaudeAccountFolders(dataDir);
    // Numbered as the usage read numbers its rows: Main 1, then the list in order.
    const others = [mainAccountFile(), ...folders.map((folder) => join(claudeAccountDir(dataDir, folder.id), ".claude.json"))];
    const same = others.findIndex((file) => accountIdIn(file) === signedIn);
    if (same >= 0) {
      // Not signed out: that would ask Anthropic to revoke a login of the same account the person keeps.
      rmSync(dir, { recursive: true, force: true });
      entry.state = { state: "duplicate", sameAs: same + 1 };
      return;
    }
    writeClaude((rows) => [...rows, { id, name, addedAt: new Date().toISOString() }]);
    entry.state = { state: "done" };
  };

  return {
    /** Start a sign-in; answers once Claude Code printed its link, or after `linkWaitMs` without one. */
    async add(name: string): Promise<{ id: string } & ClaudeSignIn> {
      const claude = environment.which("claude");
      if (!claude) return { id: "", state: "failed" };
      const id = newId(name);
      const dir = claudeAccountDir(dataDir, id);
      mkdirSync(dirname(dir), { recursive: true });
      // A new, empty folder every time: never one that holds a login.
      mkdirSync(dir, { mode: 0o700 });
      const entry: { name: string; state: ClaudeSignIn; child: ChildProcess | null; cancelled?: boolean } = { name, state: { state: "signing_in", url: null }, child: null };
      signIns.set(id, entry);
      let child: ChildProcess;
      try {
        child = spawnChild(claude, ["auth", "login", "--claudeai"], {
          cwd: environment.homeDir,
          env: { ...withoutLoginVariables(environment.env), CLAUDE_CONFIG_DIR: dir } as NodeJS.ProcessEnv,
          stdio: ["pipe", "pipe", "ignore"],
          windowsHide: true,
        });
      } catch {
        finish(id, name, dir, null);
        return { id, ...entry.state };
      }
      entry.child = child;
      child.stdin?.on("error", () => {});
      const gaveUp = setTimeout(() => {
        if (entry.child === child) child.kill("SIGTERM");
      }, signInLimitMs);
      const link = new Promise<void>((resolve) => {
        const wait = setTimeout(resolve, linkWaitMs);
        let seen = "";
        child.stdout?.on("data", (chunk: Buffer) => {
          if (seen.length > 64 * 1024) return;
          seen += chunk.toString("utf8");
          const url = LINK.exec(seen)?.[0];
          if (url && entry.state.state === "signing_in" && entry.state.url === null) {
            entry.state = { state: "signing_in", url };
            clearTimeout(wait);
            resolve();
          }
        });
        child.on("close", () => {
          clearTimeout(wait);
          resolve();
        });
      });
      child.on("close", (code) => {
        clearTimeout(gaveUp);
        finish(id, name, dir, code);
      });
      await link;
      return { id, ...entry.state };
    },

    status(id: string): ClaudeSignIn | null {
      return signIns.get(id)?.state ?? null;
    },

    /** The code the sign-in page shows, typed where Claude Code asks for it. */
    code(id: string, code: string): boolean {
      const entry = signIns.get(id);
      const clean = code.trim();
      if (!entry?.child?.stdin || entry.state.state !== "signing_in" || !clean || clean.length > CODE_MAX || /\s/.test(clean)) return false;
      entry.child.stdin.write(`${clean}\n`);
      return true;
    },

    /** Cancel a sign-in going, or sign an added account out and delete its folder. */
    async remove(id: string): Promise<ClaudeRemove> {
      const entry = signIns.get(id);
      if (entry?.child) {
        // No login saved yet: stopping it loses nothing. Its close deletes the folder.
        entry.cancelled = true;
        entry.child.kill("SIGTERM");
        return { state: "removed" };
      }
      if (!readClaudeAccountFolders(dataDir).some((folder) => folder.id === id)) return { state: "not_found" };
      const dir = claudeAccountDir(dataDir, id);
      const claude = environment.which("claude");
      if (claude && existsSync(dir)) {
        const run = await runUntilExit([claude, "auth", "logout"], { ...withoutLoginVariables(environment.env), CLAUDE_CONFIG_DIR: dir }, hardLimitMs, {
          cwd: environment.homeDir,
          platform: environment.platform,
          which: environment.which,
        });
        // Still signed in: keep it, so the person can try again.
        if (run.timedOut || run.exitCode !== 0) return { state: "failed" };
      }
      rmSync(dir, { recursive: true, force: true });
      writeClaude((rows) => rows.filter((row) => !(isRecord(row) && row.id === id)));
      signIns.delete(id);
      return { state: "removed" };
    },
  };
}
