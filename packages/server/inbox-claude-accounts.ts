/**
 * Add and Remove for the folder-per-account Accounts page (`experimental.accounts`, docs/agent-guides/inbox-accounts.md).
 *
 * Add starts Claude Code's own sign-in, `claude auth login --claudeai`, in a brand-new folder under
 * `<data dir>/accounts/claude/`, never one that holds a login (a second sign-in there would revoke the first). Claude
 * Code's `BROWSER` is a small script that keeps the link it would open, so no browser opens by itself (the default
 * one is likely signed in to Main). For this computer's own window that link is the answer: signed in through it, the
 * page hands the login back to Claude Code here by itself (`code: false`, as Orca and T3 Code do). Anywhere else (a
 * phone, a linked machine, Windows, or no such link) the answer is the link Claude Code prints, whose page shows a code
 * the window passes on (`code: true`). Plannotator never sees or stores the login.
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
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { runUntilExit, windowsShimOf, type AgentEnvironment } from "./inbox-agents";
import { INBOX_ACCOUNTS_HARD_LIMIT_MS } from "./inbox-accounts";
import { claudeAccountDir, FOLDER_ID, readClaudeAccountFolders, runFolder, withoutLoginVariables } from "./inbox-claude-usage";

/** A sign-in the person left: past this, it is stopped and its folder, which holds no login yet, is deleted. */
export const CLAUDE_SIGN_IN_LIMIT_MS = 15 * 60_000;
/** How long Add waits for Claude Code to print the sign-in link. */
export const CLAUDE_SIGN_IN_LINK_WAIT_MS = 15_000;
const NAME_MAX = 80;
const CODE_MAX = 512;

export type ClaudeSignIn =
  /** `code`: whether the page at `url` shows a code to pass on, or hands the login back by itself. */
  | { state: "signing_in"; url: string | null; code: boolean }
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
const LINK = /https:\/\/\S+(?=\s)/;
/** How long a printed link waits for the link that hands back by itself, before it is the answer. */
const OPENED_LINK_GRACE_MS = 3_000;

/** A claude.ai sign-in link that hands the login back to Claude Code on this computer (its `redirect_uri` is local). */
export function handsBackHere(link: string): boolean {
  try {
    const url = new URL(link.trim());
    const back = new URL(url.searchParams.get("redirect_uri") ?? "");
    return url.protocol === "https:" && /(^|\.)claude\.(ai|com)$/.test(url.hostname) && ["localhost", "127.0.0.1"].includes(back.hostname);
  } catch {
    return false;
  }
}

export interface ClaudeAccountsOptions {
  environment: AgentEnvironment;
  dataDir: string;
  /** Defaults above; tests give short ones. */
  signInLimitMs?: number;
  linkWaitMs?: number;
  hardLimitMs?: number;
}

type SignIn = { name: string; state: ClaudeSignIn; child: ChildProcess | null; cancelled: boolean; codeSent: boolean; afterCode: ReturnType<typeof setTimeout> | null };

export function createClaudeAccounts({ environment, dataDir, signInLimitMs = CLAUDE_SIGN_IN_LIMIT_MS, linkWaitMs = CLAUDE_SIGN_IN_LINK_WAIT_MS, hardLimitMs = INBOX_ACCOUNTS_HARD_LIMIT_MS }: ClaudeAccountsOptions) {
  const listFile = join(dataDir, "inbox", "accounts.json");
  const signIns = new Map<string, SignIn>();

  /** The list as it is; null when it is there but not a list this can read, so nothing overwrites what it holds. */
  const readList = (): Record<string, unknown> | null => {
    if (!existsSync(listFile)) return {};
    try {
      const parsed = JSON.parse(readFileSync(listFile, "utf8")) as unknown;
      return isRecord(parsed) ? parsed : null;
    } catch {
      return null;
    }
  };
  /** Replaced by rename, so a read never meets half a file. Other tools' lists (`codex`) are kept as they are. */
  const writeClaude = (change: (rows: unknown[]) => unknown[]): boolean => {
    const list = readList();
    if (!list) return false;
    const rows = change(Array.isArray(list.claude) ? list.claude : []);
    mkdirSync(dirname(listFile), { recursive: true });
    const temp = `${listFile}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify({ ...list, claude: rows }, null, 2) + "\n", { mode: 0o600 });
    renameSync(temp, listFile);
    return true;
  };

  /** Main's `.claude.json`: in its config folder when one is set, else in the home folder (as Claude Code keeps it). */
  const mainAccountFile = () => {
    const dir = environment.env.CLAUDE_CONFIG_DIR;
    return dir ? join(dir, ".claude.json") : join(environment.homeDir, ".claude.json");
  };

  const folderEnv = (dir: string) => ({ ...withoutLoginVariables(environment.env), CLAUDE_CONFIG_DIR: dir });

  /** `claude auth logout` in that folder, never killed before the hard limit (it writes the login). */
  const signOut = async (dir: string): Promise<boolean> => {
    const claude = environment.which("claude");
    if (!claude) return false;
    const run = await runUntilExit([claude, "auth", "logout"], folderEnv(dir), hardLimitMs, { cwd: runFolder(environment), platform: environment.platform, which: environment.which });
    return !run.timedOut && run.exitCode === 0;
  };

  /**
   * A sign-in ended. A folder that holds a login is deleted only once signed out, and kept (listed, so the person can
   * Remove it again) when the sign-out fails; the one exception is the same account again, below. Its exit code is not
   * read: a login it saved is what counts.
   */
  const finish = async (id: string, entry: SignIn, dir: string) => {
    if (signIns.get(id) !== entry || entry.state.state !== "signing_in" || entry.child === null) return;
    entry.child = null;
    const reachedLink = entry.state.url !== null;
    const signedIn = accountIdIn(join(dir, ".claude.json"));
    const keep = () => writeClaude((rows) => [...rows, { id, name: entry.name, addedAt: new Date().toISOString() }]);
    try {
      if (!signedIn) {
        // Stopped after it showed a link, it may have been saving a login (the link that hands back brings one in with
        // no code typed, and the Keychain may hold it before `.claude.json` names it): signed out first, so none stays.
        if (reachedLink) await signOut(dir).catch(() => false);
        rmSync(dir, { recursive: true, force: true });
        if (entry.cancelled) signIns.delete(id);
        else entry.state = { state: "failed" };
        return;
      }
      if (entry.cancelled) {
        // Cancelled after a code went in, it finished signing in: signed out before the folder goes, or kept.
        if (await signOut(dir)) rmSync(dir, { recursive: true, force: true });
        else keep();
        signIns.delete(id);
        return;
      }
      // Numbered as the usage read numbers its rows: Main 1, then the list in order.
      const folders = readClaudeAccountFolders(dataDir);
      const others = [mainAccountFile(), ...folders.map((folder) => join(claudeAccountDir(dataDir, folder.id), ".claude.json"))];
      const same = others.findIndex((file) => accountIdIn(file) === signedIn);
      if (same >= 0) {
        // Not signed out: that would ask Anthropic to revoke a login of the same account the person keeps.
        rmSync(dir, { recursive: true, force: true });
        entry.state = { state: "duplicate", sameAs: same + 1 };
        return;
      }
      if (!keep()) throw new Error("accounts.json unreadable");
      entry.state = { state: "done" };
    } catch {
      // Not listed: signed out and gone, or, if it cannot be signed out, its folder stays for the next sweep to sign out.
      if (!signedIn || (await signOut(dir).catch(() => false))) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      entry.state = { state: "failed" };
    }
  };

  /**
   * A folder no one lists is a sign-in an earlier Inbox left (it stopped mid sign-in, and its `claude auth login` may
   * have saved a login since). Past any sign-in's time it goes: an empty one at once, the same account as Main or a
   * listed one without signing out (as a duplicate), a new login signed out first and kept until that works. Never a
   * link (it could lead to Main's folder), never one going here, never with a list it cannot read.
   */
  let sweeping: Promise<void> | null = null;
  const sweep = (): Promise<void> =>
    (sweeping ??= (async () => {
      const root = join(dataDir, "accounts", "claude");
      if (!existsSync(root) || readList() === null) return;
      let ids: string[];
      try {
        ids = readdirSync(root);
      } catch {
        return;
      }
      const listed = new Set(readClaudeAccountFolders(dataDir).map((folder) => folder.id));
      const known = () => [mainAccountFile(), ...[...listed].map((id) => join(claudeAccountDir(dataDir, id), ".claude.json"))].map(accountIdIn);
      const oldest = Date.now() - (signInLimitMs + hardLimitMs + 60_000);
      const real = (path: string | undefined) => {
        try {
          return path ? realpathSync(path) : null;
        } catch {
          return null;
        }
      };
      const mainDir = real(environment.env.CLAUDE_CONFIG_DIR);
      for (const id of ids) {
        const dir = join(root, id);
        if (!FOLDER_ID.test(id) || listed.has(id) || signIns.has(id)) continue;
        try {
          const stat = lstatSync(dir);
          if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mtimeMs > oldest || (mainDir !== null && real(dir) === mainDir)) continue;
          const signedIn = accountIdIn(join(dir, ".claude.json"));
          // A repeat of an account kept is never signed out. Anything else is: a folder whose sign-in died mid-save may
          // hold a login its `.claude.json` does not name yet. Only one that shows a login stays when that fails.
          const gone = (signedIn && known().includes(signedIn)) || (await signOut(dir)) || (!signedIn && !existsSync(join(dir, ".credentials.json")));
          if (gone) rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
        } catch {
          // Left for the next sweep.
        }
      }
    })().finally(() => {
      sweeping = null;
    }));
  void sweep();

  /** A temp folder holding the stand-in for a browser, which keeps the link it is given; null if it can't be made. */
  const makeOpener = (): string | null => {
    let opener: string | null = null;
    try {
      opener = mkdtempSync(join(tmpdir(), "pn-claude-sign-in-"));
      if (opener.includes("'")) throw new Error("a path the script can't quote");
      writeFileSync(join(opener, "browser"), `#!/bin/sh\nprintf '%s' "$1" > '${opener}/link.part' && /bin/mv '${opener}/link.part' '${opener}/link'\n`, { mode: 0o700 });
      return opener;
    } catch {
      if (opener) rmSync(opener, { recursive: true, force: true });
      return null;
    }
  };

  return {
    /** Folders an earlier Inbox left mid sign-in, cleared (on start and before each Add). */
    sweep,

    /** Start a sign-in; answers once its link is known, or after `linkWaitMs` without one. `here`: this computer's own window. */
    async add(name: string, { here = false }: { here?: boolean } = {}): Promise<{ id: string } & ClaudeSignIn> {
      const claude = environment.which("claude");
      const argv = [claude ?? "claude", "auth", "login", "--claudeai"];
      const shim = claude ? windowsShimOf(argv, environment.platform, environment.which) : null;
      if (!claude || (shim && "refused" in shim)) return { id: "", state: "failed" };
      const [command, ...args] = shim ? shim.argv : argv;
      // Not waited for: a leftover whose sign-out keeps failing never holds up an Add.
      void sweep();
      const id = newId(name);
      const dir = claudeAccountDir(dataDir, id);
      try {
        mkdirSync(dirname(dir), { recursive: true });
        // A new, empty folder every time: never one that holds a login.
        mkdirSync(dir, { mode: 0o700 });
      } catch {
        return { id: "", state: "failed" };
      }
      const entry: SignIn = { name, state: { state: "signing_in", url: null, code: true }, child: null, cancelled: false, codeSent: false, afterCode: null };
      signIns.set(id, entry);
      // Windows has no portable stand-in for a browser: there Claude Code opens one as it always did. Wherever the
      // stand-in can't be made, it is the printed link and its code.
      const opener = environment.platform === "win32" ? null : makeOpener();
      const opened = opener ? join(opener, "link") : null;
      const env: Record<string, string | undefined> = folderEnv(dir);
      if (opener) env.BROWSER = join(opener, "browser");
      const dropOpener = () => opener && rmSync(opener, { recursive: true, force: true });
      let child: ChildProcess;
      try {
        child = spawnChild(command!, args, { cwd: runFolder(environment), env: env as NodeJS.ProcessEnv, stdio: ["pipe", "pipe", "ignore"], windowsHide: true });
      } catch {
        dropOpener();
        rmSync(dir, { recursive: true, force: true });
        entry.state = { state: "failed" };
        return { id, ...entry.state };
      }
      entry.child = child;
      child.stdin?.on("error", () => {});
      // Left this long with no code given, it is stopped: no login can be on its way in.
      const gaveUp = setTimeout(() => {
        if (entry.child === child && !entry.codeSent) child.kill("SIGTERM");
      }, signInLimitMs);
      gaveUp.unref?.();
      const ended = () => {
        clearTimeout(gaveUp);
        dropOpener();
        if (entry.afterCode) clearTimeout(entry.afterCode);
        void finish(id, entry, dir);
      };
      // A spawn that fails after starting (not executable, gone since `which`) ends it as a failed sign-in.
      child.on("error", ended);
      child.on("close", ended);
      await new Promise<void>((resolve) => {
        let printed: string | null = null;
        let grace: ReturnType<typeof setTimeout> | null = null;
        const settle = (url: string | null, code: boolean) => {
          clearTimeout(wait);
          clearInterval(look);
          if (grace) clearTimeout(grace);
          if (url && entry.state.state === "signing_in" && entry.state.url === null) entry.state = { state: "signing_in", url, code };
          resolve();
        };
        const wait = setTimeout(() => settle(printed, true), linkWaitMs);
        // Only this computer's window can be handed back to, by the link Claude Code tried to open.
        const look = setInterval(() => {
          if (!here || !opened || !existsSync(opened)) return;
          const link = readFileSync(opened, "utf8");
          if (handsBackHere(link)) settle(link.trim(), false);
        }, 50);
        let seen = "";
        child.stdout?.on("data", (chunk: Buffer) => {
          if (seen.length > 64 * 1024 || printed !== null) return;
          seen += chunk.toString("utf8");
          // Only a whole link: one followed by the end of its line.
          printed = LINK.exec(seen)?.[0] ?? null;
          if (printed === null) return;
          if (!here || !opener) settle(printed, true);
          else grace = setTimeout(() => settle(printed, true), OPENED_LINK_GRACE_MS);
        });
        child.on("close", () => settle(null, true));
        child.on("error", () => settle(null, true));
      });
      // No link at all: nothing the person can finish. With no code given no login can be on its way, so it is stopped
      // and its folder goes (`finish`), rather than waiting out the sign-in limit.
      if (entry.state.state === "signing_in" && entry.state.url === null && entry.child === child) {
        const closed = new Promise<void>((resolve) => {
          child.once("close", () => resolve());
          setTimeout(resolve, 2_000).unref?.();
        });
        child.kill("SIGTERM");
        await closed;
      }
      return { id, ...entry.state };
    },

    status(id: string): ClaudeSignIn | null {
      return signIns.get(id)?.state ?? null;
    },

    /** The code the sign-in page shows, typed where Claude Code asks for it. */
    code(id: string, code: string): boolean {
      const entry = signIns.get(id);
      const clean = code.trim();
      if (!entry?.child?.stdin || entry.cancelled || entry.state.state !== "signing_in" || !clean || clean.length > CODE_MAX || /\s/.test(clean)) return false;
      const child = entry.child;
      // Once a code went in it may be saving the login, so neither the sign-in limit nor a cancel stops it; past the
      // hard limit it is stuck, not saving, and is stopped (its close signs out whatever it saved).
      if (!entry.codeSent) {
        entry.afterCode = setTimeout(() => {
          if (entry.child === child) child.kill("SIGTERM");
        }, hardLimitMs);
        entry.afterCode.unref?.();
      }
      entry.codeSent = true;
      child.stdin!.write(`${clean}\n`);
      return true;
    },

    /** Cancel a sign-in going, or sign an added account out and delete its folder. */
    async remove(id: string): Promise<ClaudeRemove> {
      const entry = signIns.get(id);
      if (entry?.child) {
        entry.cancelled = true;
        // With no code given no login can be on its way in, so stopping it loses nothing. With one given it may be
        // saving the login now: it ends by itself (or at the hard limit), and its close signs out whatever it saved.
        if (!entry.codeSent) entry.child.kill("SIGTERM");
        return { state: "removed" };
      }
      if (!readClaudeAccountFolders(dataDir).some((folder) => folder.id === id)) return { state: "not_found" };
      if (!readList()) return { state: "failed" };
      const dir = claudeAccountDir(dataDir, id);
      // Still signed in (or no `claude` to sign it out): keep it, so the person can try again.
      if (existsSync(dir) && !(await signOut(dir))) return { state: "failed" };
      if (!writeClaude((rows) => rows.filter((row) => !(isRecord(row) && row.id === id)))) return { state: "failed" };
      rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
      signIns.delete(id);
      return { state: "removed" };
    },
  };
}
