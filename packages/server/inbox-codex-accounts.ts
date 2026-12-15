/**
 * Codex accounts, one `CODEX_HOME` folder each (docs/agent-guides/inbox-accounts.md): their read, and Add and Remove,
 * all only while `experimental.accounts` is on. Off, only Main is read, as before there were several.
 *
 * Main is the Codex home a launch uses, read by `inbox-codex-account.ts` and never changed here. An added account's
 * folder is `<data dir>/accounts/codex/<id>`. Codex itself does every step through a `codex app-server` started with
 * that folder: `account/read`, `account/login/start`, `account/login/cancel`, `account/logout`. Plannotator never reads
 * or stores a login.
 *
 * Add signs in to a brand-new folder, never one that holds a login. For this computer's own window the link hands the
 * login back to Codex here by itself; that needs Codex's one local port, and a second such sign-in cancels the first
 * (checked with Codex 0.177.4), so a phone, a linked machine or a second sign-in at once gets a page where the person
 * types a short code (`userCode`). Codex opens no browser for either.
 */
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { CodexAppServerProcess } from "@plannotator/ai/providers/codex-app-server";
import type { InboxCodexAccount, InboxCodexAccountRow, InboxCodexAccountsRead, InboxCodexLimit, InboxMachineCodexAccountsRead } from "@plannotator/core/inbox-types";
import { accountDir, FOLDER_ID, listAccount, newAccountId, readAccountFolders, readAccountList, unlistAccount } from "./inbox-account-folders";
import { codexHome, type AgentEnvironment } from "./inbox-agents";
import { createInboxCodexAccount, type InboxCodexAccountReader } from "./inbox-codex-account";
import { codexCliCandidates } from "./inbox-codex-wake";

/** A sign-in the person left: past this, it is stopped and its folder, which holds no login yet, is deleted. */
export const CODEX_SIGN_IN_LIMIT_MS = 15 * 60_000;
/** Codex's start, and each of its answers but a sign-out. */
const CODEX_MS = 15_000;
/** A sign-out asks OpenAI. */
const SIGN_OUT_MS = 30_000;
const LINE_MAX = 1024 * 1024;

/** Set in the environment, these outrank a folder's own login. */
const LOGIN_VARIABLES = ["OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"] as const;

export type CodexSignIn =
  /** `userCode`: what the person types on the page at `url`; absent when that page hands the login back by itself. */
  | { state: "signing_in"; url: string | null; code: false; userCode?: string }
  | { state: "done" }
  | { state: "duplicate"; sameAs: number }
  | { state: "failed" };

export type CodexRemove = { state: "removed" } | { state: "not_found" } | { state: "failed" };

/** Whose login a folder holds, compared only here and never passed on. */
interface Who {
  userId: string | null;
  email: string | null;
  workspace: string | null;
  plan: string | null;
}

const word = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);

function whoOf(answer: unknown): Who | null {
  const read = (answer ?? {}) as { account?: { type?: unknown; email?: unknown; workspaceName?: unknown; planType?: unknown } | null; userId?: unknown };
  if (read.account?.type !== "chatgpt") return null;
  return { userId: word(read.userId), email: word(read.account.email)?.toLowerCase() ?? null, workspace: word(read.account.workspaceName), plan: word(read.account.planType) };
}

/** One person's two ChatGPT workspaces are two accounts with limits of their own: without both names, their plans tell them apart. */
function sameAccount(a: Who, b: Who): boolean {
  const person = a.userId && b.userId ? a.userId === b.userId : a.email !== null && a.email === b.email;
  return person && (a.workspace && b.workspace ? a.workspace === b.workspace : a.plan === b.plan);
}

interface SignIn {
  name: string;
  state: CodexSignIn;
  codex: CodexAppServerProcess;
  /** It holds Codex's local port. */
  byLink: boolean;
  loginId: string | null;
  cancelled: boolean;
  /** Ends it, once; resolves when its folder is settled. */
  finish: (signedIn: boolean) => Promise<void>;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const PEER_ROWS_MAX = 200;
const short = (value: unknown, max: number): string | null => (typeof value === "string" && value !== "" && value.length <= max ? value : null);

function peerAccount(value: unknown): InboxCodexAccount | null {
  if (!isRecord(value)) return null;
  if (value.state === "signed_out" || value.state === "missing" || value.state === "unknown") return { state: value.state };
  if (value.state !== "signed_in" || (value.kind !== "chatgpt" && value.kind !== "api_key" && value.kind !== "other")) return null;
  const limits = Array.isArray(value.limits)
    ? value.limits.slice(0, 8).flatMap((limit): InboxCodexLimit[] =>
        isRecord(limit) && typeof limit.used_percent === "number" && Number.isFinite(limit.used_percent)
          ? [{ used_percent: limit.used_percent, window_mins: typeof limit.window_mins === "number" && Number.isFinite(limit.window_mins) ? limit.window_mins : null, resets_at: short(limit.resets_at, 64) }]
          : [],
      )
    : null;
  return { state: "signed_in", kind: value.kind, plan: short(value.plan, 40), limits };
}

/** A linked machine's answer, picked by name here too: it may be older, newer or hostile. A shape this build can't read is a version apart. */
export function parsePeerCodexAccounts(value: unknown): InboxMachineCodexAccountsRead {
  if (!isRecord(value) || value.state !== "accounts" || !Array.isArray(value.accounts)) return { state: "needs_update" };
  const accounts: InboxCodexAccountRow[] = [];
  for (const row of value.accounts.slice(0, PEER_ROWS_MAX)) {
    const account = isRecord(row) ? peerAccount(row.account) : null;
    const name = isRecord(row) ? short(row.name, 80) : null;
    if (!isRecord(row) || !account || !name || !Number.isInteger(row.number)) return { state: "needs_update" };
    accounts.push({ number: row.number as number, name, ...(typeof row.id === "string" && FOLDER_ID.test(row.id) ? { id: row.id } : {}), account });
  }
  return { state: "accounts", accounts };
}

export interface CodexAccountsOptions {
  /** Clear leftovers as the Inbox starts (default). Not while `experimental.accounts` is off: each Add clears them too. */
  sweepAtStart?: boolean;
  environment: () => AgentEnvironment;
  /** Main's reader: the same one Settings → Agents uses, so the two share a run. */
  main: InboxCodexAccountReader;
  dataDir: string;
  extraClis?: readonly string[];
  /** Tests give a short one. */
  signInLimitMs?: number;
}

export function createCodexAccounts({ sweepAtStart = true, environment, main, dataDir, extraClis, signInLimitMs = CODEX_SIGN_IN_LIMIT_MS }: CodexAccountsOptions) {
  const signIns = new Map<string, SignIn>();
  const readers = new Map<string, InboxCodexAccountReader>();
  const running = new Set<CodexAppServerProcess>();
  let stopped = false;

  const folderEnvironment = (dir: string): AgentEnvironment => {
    const base = environment();
    const env: Record<string, string | undefined> = { ...base.env, CODEX_HOME: dir };
    for (const name of LOGIN_VARIABLES) delete env[name];
    return { ...base, env };
  };

  const launch = (dir: string | null): { codex: CodexAppServerProcess; start: () => Promise<void> } | null => {
    const env = dir ? folderEnvironment(dir) : environment();
    const path = codexCliCandidates(env, extraClis)[0];
    if (!path) return null;
    const codex = new CodexAppServerProcess(LINE_MAX);
    return { codex, start: () => codex.start(path, dataDir, CODEX_MS, { ...env.env, CODEX_HOME: codexHome(env) }) };
  };

  /** One short Codex on that folder (`null`: Main's home). It throws when there is no Codex or it does not answer. */
  const withCodex = async <T>(dir: string | null, ask: (codex: CodexAppServerProcess) => Promise<T>): Promise<T> => {
    const launched = launch(dir);
    if (!launched || stopped) throw new Error("no codex");
    running.add(launched.codex);
    try {
      await launched.start();
      return await ask(launched.codex);
    } finally {
      running.delete(launched.codex);
      launched.codex.kill();
    }
  };

  const askWho = async (codex: CodexAppServerProcess) => whoOf(await codex.sendAndWait({ method: "account/read", params: {} }, CODEX_MS));
  const whoIn = (dir: string | null): Promise<Who | null> => withCodex(dir, askWho).catch(() => null);
  const askSignOut = (codex: CodexAppServerProcess) => codex.sendAndWait({ method: "account/logout" }, SIGN_OUT_MS);
  const signOut = (dir: string): Promise<boolean> => withCodex(dir, askSignOut).then(() => true, () => false);
  const drop = (dir: string) => rmSync(dir, { recursive: true, force: true, maxRetries: 3 });

  /** The row, numbered as `read` numbers them, whose account `who` is; -1 for none. */
  const rowOf = async (who: Who): Promise<number> => {
    const kept = await Promise.all([whoIn(null), ...readAccountFolders(dataDir, "codex").map((folder) => whoIn(accountDir(dataDir, "codex", folder.id)))]);
    return kept.findIndex((other) => other !== null && sameAccount(who, other));
  };

  /**
   * A folder no one lists is a sign-in an earlier Inbox left (it stopped mid sign-in, and Codex may have saved a login).
   * Past any sign-in's time it goes: the same account as a listed one without signing out (as a duplicate), any other
   * signed out first, and one that shows a login is kept while that fails. Never a link, never one going here, never
   * with a list it cannot read.
   */
  let sweeping: Promise<void> | null = null;
  const sweep = (): Promise<void> =>
    (sweeping ??= (async () => {
      const root = join(dataDir, "accounts", "codex");
      if (!existsSync(root) || readAccountList(dataDir) === null) return;
      const oldest = Date.now() - (signInLimitMs + SIGN_OUT_MS + 60_000);
      for (const id of readdirSync(root)) {
        const dir = join(root, id);
        if (!FOLDER_ID.test(id) || signIns.has(id) || readAccountFolders(dataDir, "codex").some((folder) => folder.id === id)) continue;
        try {
          const stat = lstatSync(dir);
          if (!stat.isDirectory() || stat.isSymbolicLink() || stat.mtimeMs > oldest) continue;
          const who = await whoIn(dir);
          if ((who && (await rowOf(who)) >= 0) || (await signOut(dir)) || (!who && !existsSync(join(dir, "auth.json")))) drop(dir);
        } catch {
          // Left for the next sweep.
        }
      }
    })()
      .catch(() => {})
      .finally(() => {
        sweeping = null;
      }));
  if (sweepAtStart) void sweep();

  const readerOf = (id: string): InboxCodexAccountReader => {
    const kept = readers.get(id);
    if (kept) return kept;
    const reader = createInboxCodexAccount({ environment: () => folderEnvironment(accountDir(dataDir, "codex", id)), dataDir, ...(extraClis ? { extraClis } : {}) });
    readers.set(id, reader);
    return reader;
  };
  const forget = (id: string) => {
    readers.get(id)?.stop();
    readers.delete(id);
  };

  return {
    sweep,

    /** Main first, then, with `added`, each added account in the list's order, each read by Codex from its own folder. */
    async read({ added: withAdded = true }: { added?: boolean } = {}): Promise<InboxCodexAccountsRead> {
      const folders = withAdded ? readAccountFolders(dataDir, "codex") : [];
      const [mainAccount, ...added] = await Promise.all([main.read(), ...folders.map((folder) => readerOf(folder.id).read())]);
      return {
        state: "accounts",
        accounts: [{ number: 1, name: "Main", account: mainAccount! }, ...folders.map((folder, index) => ({ number: index + 2, name: folder.name, id: folder.id, account: added[index]! }))],
      };
    },

    /** Start a sign-in; answers once its link is known. `here`: this computer's own window. */
    async add(name: string, { here = false }: { here?: boolean } = {}): Promise<{ id: string } & CodexSignIn> {
      // Not waited for: a leftover whose sign-out keeps failing never holds up an Add.
      void sweep();
      const id = newAccountId(name);
      const dir = accountDir(dataDir, "codex", id);
      const launched = launch(dir);
      if (!launched) return { id: "", state: "failed" };
      try {
        mkdirSync(dirname(dir), { recursive: true });
        // A new, empty folder every time: never one that holds a login.
        mkdirSync(dir, { mode: 0o700 });
      } catch {
        return { id: "", state: "failed" };
      }
      const { codex, start } = launched;

      const settle = async (signedIn: boolean) => {
        clearTimeout(gaveUp);
        /** Signed out, whatever it shows (it may have saved a login as it was stopped), then deleted; one that shows a login is kept for the sweep when that fails. */
        const clear = async () => {
          const out = codex.alive ? await askSignOut(codex).then(() => true, () => false) : await signOut(dir);
          codex.kill();
          if (out || (!stopped && !existsSync(join(dir, "auth.json")))) drop(dir);
        };
        try {
          const who = signedIn && !entry.cancelled ? await askWho(codex) : null;
          const same = who ? await rowOf(who) : -1;
          if (!who || entry.cancelled) {
            await clear();
            entry.state = { state: "failed" };
          } else if (same >= 0) {
            // Not signed out: that asks OpenAI to end a login of an account the person keeps.
            codex.kill();
            drop(dir);
            entry.state = { state: "duplicate", sameAs: same + 1 };
          } else if (listAccount(dataDir, "codex", { id, name })) entry.state = { state: "done" };
          else throw new Error("accounts.json unreadable");
        } catch {
          await clear().catch(() => {});
          entry.state = { state: "failed" };
        } finally {
          codex.kill();
          running.delete(codex);
          if (entry.cancelled) signIns.delete(id);
        }
      };
      let settled: Promise<void> | null = null;
      const entry: SignIn = {
        name,
        state: { state: "signing_in", url: null, code: false },
        codex,
        byLink: here && ![...signIns.values()].some((other) => other.byLink && other.state.state === "signing_in"),
        loginId: null,
        cancelled: false,
        finish: (signedIn) => (settled ??= settle(signedIn)),
      };
      const gaveUp = setTimeout(() => void entry.finish(false), signInLimitMs);
      gaveUp.unref?.();
      signIns.set(id, entry);
      running.add(codex);
      codex.onEvent(({ method, params }) => {
        if (method === "process_exited") void entry.finish(false);
        // This Codex has one sign-in, so a completion is its own, also one that comes before its id is known here.
        else if (method === "account/login/completed") void entry.finish((params as { success?: unknown } | undefined)?.success === true);
      });
      try {
        await start();
        const started = (await codex.sendAndWait({ method: "account/login/start", params: { type: entry.byLink ? "chatgpt" : "chatgptDeviceCode" } }, CODEX_MS)) as Record<string, unknown>;
        entry.loginId = word(started.loginId);
        const url = word(entry.byLink ? started.authUrl : started.verificationUrl);
        const userCode = entry.byLink ? null : word(started.userCode)?.trim();
        if (!url?.startsWith("https://") || (!entry.byLink && (!userCode || userCode.length > 64))) throw new Error("no sign-in link");
        if (entry.state.state === "signing_in") entry.state = { state: "signing_in", url, code: false, ...(userCode ? { userCode } : {}) };
      } catch {
        await entry.finish(false);
      }
      return { id, ...entry.state };
    },

    status(id: string): CodexSignIn | null {
      return signIns.get(id)?.state ?? null;
    },

    /** Cancel a sign-in going, or sign an added account out and delete its folder. */
    async remove(id: string): Promise<CodexRemove> {
      const entry = signIns.get(id);
      if (entry?.state.state === "signing_in") {
        entry.cancelled = true;
        if (entry.loginId) await entry.codex.sendAndWait({ method: "account/login/cancel", params: { loginId: entry.loginId } }, CODEX_MS).catch(() => {});
        await entry.finish(false);
        return { state: "removed" };
      }
      if (!readAccountFolders(dataDir, "codex").some((folder) => folder.id === id)) return { state: "not_found" };
      const dir = accountDir(dataDir, "codex", id);
      forget(id);
      // Still signed in (or no Codex to sign it out): keep it, so the person can try again.
      if (existsSync(dir) && !(await signOut(dir))) return { state: "failed" };
      if (!unlistAccount(dataDir, "codex", id)) return { state: "failed" };
      drop(dir);
      signIns.delete(id);
      return { state: "removed" };
    },

    /** The Inbox is stopping: no Codex of a sign-in outlives it. Their folders are the next sweep's. */
    stop() {
      stopped = true;
      for (const id of [...readers.keys()]) forget(id);
      for (const codex of running) codex.kill(true);
      running.clear();
    },
  };
}

export type CodexAccounts = ReturnType<typeof createCodexAccounts>;
