/**
 * This computer's sign-in to the Plannotator sign-in service (Spaces accounts; the handbook's
 * "Plannotator sign-in service", section "Computer sign-in: the calls"). One module for the `plannotator` command and
 * the Inbox:
 *
 * - `signedIn()`: a computer key is kept (sync; reads the small metadata file each time, so a `plannotator login`
 *   in another process is seen at once).
 * - `computerKey()` / `accountHeaders()`: the `pct_…` key, or `Authorization: Bearer pct_…`, for calls to Spaces
 *   (step 2, the inbound events). Null when signed out.
 * - `relayToken()`: a relay pass (`POST <origin>/v1/relay-token`), kept until shortly before its 15 minutes end and
 *   asked for once however many callers wait on it.
 * - `me()`, `signOut()`, `saveKey()`.
 *
 * The key lives only in the Inbox's secret vault (inbox-secret-vault.ts: Keychain, Secret Service, DPAPI, or a 0600
 * file; a sandboxed run uses the file under its own data dir). Beside it, `<dataDir>/inbox/account.json` (0600) holds
 * what is not secret: the origin, the account id, this computer's sign-in id and name, and when it signed in. The key
 * is never written there, nor to config.json, a log, error text, a child's environment, or an event.
 *
 * A 401 on any call means the computer was removed or its key expired: the key and the metadata are forgotten, and
 * the computer carries on as the free local tool.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { InboxDevices, INBOX_DEVICES_FILE } from "@plannotator/shared/inbox/devices";
import { childPath } from "@plannotator/shared/child-env";
import { normalizeSpacesUrl } from "@plannotator/shared/spaces/url";
import { fileVault, spawnVaultRun, systemSecretVault, type InboxSecretVault } from "./inbox-secret-vault";

/** The account service's production origin (owner's pick, 2026-12-14). `PLANNOTATOR_ACCOUNT_URL` points elsewhere (staging, a test). */
export const PLANNOTATOR_ACCOUNT_ORIGIN = "https://app.plannotator.ai";
/**
 * The production sign-in site is live (owner decision 2026-12-10). False until it launches, then flipped in a one-line
 * PR. While false, signing in is offered only to a computer pointed at a test site (`PLANNOTATOR_ACCOUNT_URL`): no
 * Settings row, no account routes, and `plannotator login` says it isn't available. A computer already signed in keeps
 * working either way. Nothing on the network decides this.
 */
export const ACCOUNT_SIGN_IN_LIVE = false;
/** The vault entry that holds the computer key. */
export const ACCOUNT_VAULT_ACCOUNT = "account:computer_key";
/** Non-secret metadata, under the data dir. */
export const ACCOUNT_META_FILE = join("inbox", "account.json");
/** A relay pass is asked for again this long before it ends. */
export const RELAY_PASS_MARGIN_MS = 60_000;
const RELAY_PASS_LIFE_MS = 15 * 60_000;
const REQUEST_MS = 15_000;
/** A sign-out's untie at the relay waits at most this long. */
const RELAY_UNTIE_MS = 5_000;

/** The one line said when the sign-in service cannot be reached (the commands and the Settings row). */
export const ACCOUNT_UNREACHABLE = "Couldn't reach the sign-in service.";
/** Said when the sign-in service answered a redirect: never followed, never a sign-out. */
export const ACCOUNT_REFUSED = "The sign-in service didn't accept this sign-in.";
/** Said by `plannotator login` (and the window's sign-in) while signing in is off (ACCOUNT_SIGN_IN_LIVE) and this computer is not signed in. */
export const ACCOUNT_NOT_AVAILABLE = "Signing in isn't available yet.";
/** Said when the sign-in worked but this computer could not keep it (the vault or the disk refused). */
export const ACCOUNT_NOT_SAVED = "Couldn't save the sign-in on this computer. Try again.";

/**
 * The origin new sign-ins go to: `PLANNOTATOR_ACCOUNT_URL` when it is `https` (or `http` on this computer), else
 * production once ACCOUNT_SIGN_IN_LIVE, else null: signing in is off.
 */
export function accountOrigin(env: Readonly<Record<string, string | undefined>> = process.env, live: boolean = ACCOUNT_SIGN_IN_LIVE): string | null {
  const raw = env.PLANNOTATOR_ACCOUNT_URL?.trim();
  if (raw) return normalizeSpacesUrl(raw);
  return live ? PLANNOTATOR_ACCOUNT_ORIGIN : null;
}

/** Phones and cloud agents paired with this computer (devices.jsonl; `machine` and `agent` as inbox-devices.ts names them). */
export function pairedDevices(dataDir: string): { phones: number; agents: number } {
  if (!existsSync(join(dataDir, "inbox", INBOX_DEVICES_FILE))) return { phones: 0, agents: 0 };
  const list = InboxDevices.open(dataDir).list();
  return { phones: list.filter((d) => d.platform !== "machine" && d.platform !== "agent").length, agents: list.filter((d) => d.platform === "agent").length };
}

/** The one line a sign-out says (the command and the Settings row): true about the phones and cloud agents it disconnected. */
export function signedOutWords(outcome: { reached: boolean; dropped: { phones: number; agents: number } }): string {
  if (!outcome.reached) return "Signed out on this computer. Couldn't reach the sign-in service to end the sign-in there.";
  const { phones, agents } = outcome.dropped;
  if (phones > 0 && agents > 0) return "Signed out. Phones and cloud agents paired with this computer were disconnected; pair them again to use them.";
  if (phones > 0) return "Signed out. Phones paired with this computer were disconnected; pair them again to use them.";
  if (agents > 0) return "Signed out. Cloud agents connected to this computer were disconnected; connect them again to use them.";
  return "Signed out.";
}

/** Text from the sign-in service, as it is printed or drawn: control characters (terminal escapes) out. */
export const plainText = (value: string): string => value.replace(/[\u0000-\u001f\u007f-\u009f]/g, "");

export interface AccountMeta {
  v: 1;
  origin: string;
  account_id: string;
  computer_id: string;
  computer_name: string;
  signed_in_at: string;
}

/** `GET /v1/me`. */
export interface AccountMe {
  id: string;
  name: string;
  email: string;
  computer: { id: string; name: string };
}

/** The sign-in service could not be reached, or answered with a server error. Its words never carry the key. */
export class AccountUnreachableError extends Error {
  constructor(message: string = ACCOUNT_UNREACHABLE) {
    super(message);
  }
}

/** The sign-in service answered a redirect (3xx): not followed, the key kept, and the call refused. */
export class AccountRedirectError extends AccountUnreachableError {
  constructor() {
    super(ACCOUNT_REFUSED);
  }
}

/** A sign-in the service gave could not be kept on this computer (the vault or the disk refused it). */
export class AccountSaveError extends Error {
  constructor() {
    super(ACCOUNT_NOT_SAVED);
  }
}

export type AccountFetch =(url: string, init: RequestInit) => Promise<Response>;

/** The store this computer keeps the key in; a sandboxed run (PLANNOTATOR_TEST_SANDBOX) keeps it in a file under its data dir. */
export function defaultAccountVault(dataDir: string, env: Readonly<Record<string, string | undefined>> = process.env): InboxSecretVault {
  const dir = join(dataDir, "inbox", "secrets");
  if (env.PLANNOTATOR_TEST_SANDBOX) return fileVault(dir);
  return systemSecretVault({ platform: process.platform, dir, run: spawnVaultRun, env, which: (cmd) => Bun.which(cmd, { PATH: childPath() }) ?? null });
}

/** A JWT's claims, read without checking it (the relay checks it); null when it is not one. */
export function jwtClaims(token: string): Record<string, unknown> | null {
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const claims = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as unknown;
    return claims && typeof claims === "object" ? (claims as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const str = (value: unknown): string => (typeof value === "string" ? value : "");

function parseMe(value: unknown): AccountMe | null {
  if (!value || typeof value !== "object") return null;
  const body = value as Record<string, unknown>;
  const computer = (body.computer && typeof body.computer === "object" ? body.computer : {}) as Record<string, unknown>;
  if (!str(body.id)) return null;
  // Names come from Apple, Google or GitHub, or the person: printed in a terminal and drawn, so no control characters.
  return { id: str(body.id), name: plainText(str(body.name)), email: plainText(str(body.email)), computer: { id: str(computer.id), name: plainText(str(computer.name)) } };
}

export interface PlannotatorAccountOptions {
  dataDir: string;
  env?: Readonly<Record<string, string | undefined>>;
  vault?: InboxSecretVault;
  fetch?: AccountFetch;
  now?: () => number;
  /** Tests: ACCOUNT_SIGN_IN_LIVE as if flipped. */
  live?: boolean;
}

export type PlannotatorAccount = ReturnType<typeof createPlannotatorAccount>;

export function createPlannotatorAccount(options: PlannotatorAccountOptions) {
  const env = options.env ?? process.env;
  const vault = options.vault ?? defaultAccountVault(options.dataDir, env);
  const doFetch: AccountFetch = options.fetch ?? ((url, init) => fetch(url, init));
  const now = options.now ?? Date.now;
  const metaDir = join(options.dataDir, "inbox");
  const metaPath = join(options.dataDir, ACCOUNT_META_FILE);
  const listeners = new Set<() => void>();
  /** The last `/v1/me` answer in this process, for the Settings row (name and email are never written to disk). */
  let lastMe: { computerId: string; me: AccountMe } | null = null;
  let pass: { token: string; until: number; computerId: string } | null = null;
  let asking: Promise<string | null> | null = null;
  /** The service answered 429 for a pass: none is asked for again before this (its Retry-After). */
  let passHeldUntil = 0;

  const meta = (): AccountMeta | null => {
    try {
      const value = JSON.parse(readFileSync(metaPath, "utf8")) as AccountMeta;
      // The origin is checked again as read back: `https`, or `http` on this computer only, before any call goes to it.
      return value?.v === 1 && typeof value.origin === "string" && normalizeSpacesUrl(value.origin) === value.origin && typeof value.computer_id === "string" ? value : null;
    } catch {
      return null;
    }
  };

  const writeMeta = (value: AccountMeta) => {
    mkdirSync(metaDir, { recursive: true, mode: 0o700 });
    const temp = `${metaPath}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 });
    try {
      chmodSync(temp, 0o600);
    } catch {
      // A filesystem without modes.
    }
    renameSync(temp, metaPath);
  };

  const changed = () => {
    for (const listener of listeners) listener();
  };

  const relayTied = (): boolean => {
    try {
      const value = JSON.parse(readFileSync(join(metaDir, "relay.json"), "utf8")) as { account?: unknown } | null;
      return !!value?.account;
    } catch {
      return false;
    }
  };

  /**
   * relay.json's `account` (inbox-relay.ts, the account the mailbox was tied to) goes with the key, even when a
   * sign-out did not reach the service, so a later sign-in, as anyone, starts clean. The relay is told too, best
   * effort (`DELETE <relay>/v1/mailboxes/<id>/claim` with the mailbox's own secret), so a later sign-in as another
   * account is not refused there. An Inbox running in another process sees the sign-out and drops its copy too.
   */
  const untieRelay = async (): Promise<void> => {
    const path = join(metaDir, "relay.json");
    let rest: Record<string, unknown>;
    try {
      const value = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown> | null;
      if (!value || typeof value !== "object" || !("account" in value)) return;
      const { account: _tie, ...kept } = value;
      rest = kept;
      const temp = `${path}.${process.pid}.tmp`;
      writeFileSync(temp, `${JSON.stringify(rest, null, 2)}\n`, { mode: 0o600 });
      renameSync(temp, path);
    } catch {
      // No mailbox yet.
      return;
    }
    const { url, mailbox_id: id, secret } = rest;
    if (typeof url !== "string" || typeof id !== "string" || typeof secret !== "string") return;
    await doFetch(`${url}/v1/mailboxes/${id}/claim`, { method: "DELETE", headers: { Authorization: `Bearer ${secret}` }, redirect: "manual", signal: AbortSignal.timeout(RELAY_UNTIE_MS) })
      .then((answer) => answer.body?.cancel())
      .catch(() => {});
  };

  /** Removed, expired, or signed out: the key, the metadata and the relay tie go, and nothing else changes. */
  const forget = async (): Promise<void> => {
    const had = meta() !== null;
    rmSync(metaPath, { force: true });
    await vault.remove(ACCOUNT_VAULT_ACCOUNT).catch(() => {});
    await untieRelay();
    lastMe = null;
    pass = null;
    passHeldUntil = 0;
    if (had) changed();
  };

  const computerKey = async (): Promise<string | null> => {
    if (!meta()) return null;
    const key = (await vault.get(ACCOUNT_VAULT_ACCOUNT).catch(() => null))?.trim() ?? "";
    return key.startsWith("pct_") ? key : null;
  };

  /**
   * One call with the key. Null when signed out (no key, or a 401, which forgets it unless `key` is one not kept yet;
   * `kept`: it is this computer's own). Throws when unreachable.
   */
  const authed = async (method: string, path: string, key?: string, origin?: string, kept = !key): Promise<Response | null> => {
    const bearer = key ?? (await computerKey());
    const base = origin ?? meta()?.origin;
    if (!bearer || !base) return null;
    let answer: Response;
    try {
      // `manual`: a redirect is never followed, so the key never reaches another host and another host's 401 never signs out.
      answer = await doFetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${bearer}`, Accept: "application/json" }, redirect: "manual", signal: AbortSignal.timeout(REQUEST_MS) });
    } catch {
      throw new AccountUnreachableError();
    }
    if ((answer.status >= 300 && answer.status < 400) || answer.type === "opaqueredirect") throw new AccountRedirectError();
    if (answer.status === 401) {
      if (kept) await forget();
      return null;
    }
    if (answer.status >= 500) throw new AccountUnreachableError();
    return answer;
  };

  const readMe = async (answer: Response | null): Promise<AccountMe | null> => {
    if (!answer) return null;
    if (!answer.ok) throw new AccountUnreachableError();
    const me = parseMe(await answer.json().catch(() => null));
    if (!me) throw new AccountUnreachableError();
    return me;
  };

  const account = {
    /** Where a new sign-in goes. */
    /** Where a new sign-in goes; null while signing in is off (ACCOUNT_SIGN_IN_LIVE, no PLANNOTATOR_ACCOUNT_URL). */
    origin: (): string | null => accountOrigin(env, options.live),
    meta,
    signedIn: (): boolean => meta() !== null,
    /** The Settings row and the commands are offered: signing in is on here, or this computer is signed in already. */
    available: (): boolean => accountOrigin(env, options.live) !== null || meta() !== null,
    computerKey,
    /** `Authorization: Bearer pct_…` for a call to Spaces, or null when signed out. */
    async accountHeaders(): Promise<Record<string, string> | null> {
      const key = await computerKey();
      return key ? { Authorization: `Bearer ${key}` } : null;
    },
    /** The last `/v1/me` this process read for the computer signed in now, without asking again. */
    known: (): AccountMe | null => {
      const current = meta();
      return current && lastMe && lastMe.computerId === current.computer_id ? lastMe.me : null;
    },
    /**
     * `GET /v1/me`. Null when signed out (a 401 forgets the key). Throws AccountUnreachableError, also when signed in
     * but the key cannot be read (a locked or unavailable vault): that says nothing about the sign-in itself.
     */
    async me(): Promise<AccountMe | null> {
      const key = await computerKey();
      if (!key) {
        if (meta()) throw new AccountUnreachableError();
        return null;
      }
      const me = await readMe(await authed("GET", "/v1/me", key, undefined, true));
      const current = meta();
      if (!me || !current) return null;
      if (current.account_id !== me.id || current.computer_id !== me.computer.id || current.computer_name !== me.computer.name) {
        writeMeta({ ...current, account_id: me.id, computer_id: me.computer.id, computer_name: me.computer.name });
      }
      lastMe = { computerId: me.computer.id, me };
      return me;
    },
    /**
     * Keep a key just handed out by `/cli/token` or `/cli/device/token`, after `/v1/me` with it says who it is. A key the
     * service refuses at once is not kept. Throws AccountUnreachableError (and keeps nothing) when that read fails.
     */
    async saveKey(key: string, origin: string): Promise<AccountMe> {
      if (!/^pct_[\x21-\x7e]{8,1024}$/.test(key)) throw new Error("The sign-in service sent something that is not a computer key.");
      const me = await readMe(await authed("GET", "/v1/me", key, origin));
      if (!me) throw new Error("The sign-in service did not accept the new key.");
      try {
        await vault.set(ACCOUNT_VAULT_ACCOUNT, key);
        writeMeta({ v: 1, origin, account_id: me.id, computer_id: me.computer.id, computer_name: me.computer.name, signed_in_at: new Date(now()).toISOString() });
      } catch {
        // The vault (a locked Keychain) or the disk would not keep it: said as that, never as the service's refusal.
        throw new AccountSaveError();
      }
      lastMe = { computerId: me.computer.id, me };
      pass = null;
      passHeldUntil = 0;
      changed();
      return me;
    },
    /**
     * A relay pass (`POST /v1/relay-token`, answering `{ token, expires_at }`): kept until RELAY_PASS_MARGIN_MS before
     * it ends, and one request however many ask at once. Null when signed out, and quietly null while the service's
     * 429 holds (its Retry-After, an hour by default): the relay calls then go without a pass. Throws
     * AccountUnreachableError.
     */
    relayToken(): Promise<string | null> {
      const current = meta();
      if (!current || now() < passHeldUntil) return Promise.resolve(null);
      if (pass && pass.computerId === current.computer_id && now() < pass.until - RELAY_PASS_MARGIN_MS) return Promise.resolve(pass.token);
      asking ??= (async () => {
        try {
          const answer = await authed("POST", "/v1/relay-token");
          if (!answer) return null;
          if (answer.status === 429) {
            const wait = Number(answer.headers.get("retry-after"));
            passHeldUntil = now() + (Number.isFinite(wait) && wait > 0 ? wait : 3600) * 1000;
            return null;
          }
          if (!answer.ok) throw new AccountUnreachableError();
          const token = str(((await answer.json().catch(() => null)) as { token?: unknown } | null)?.token);
          if (!token) throw new AccountUnreachableError();
          const exp = jwtClaims(token)?.exp;
          const until = typeof exp === "number" ? exp * 1000 : now() + RELAY_PASS_LIFE_MS;
          pass = { token, until, computerId: current.computer_id };
          return token;
        } finally {
          asking = null;
        }
      })();
      return asking;
    },
    /**
     * `POST /v1/sign-out`, then forget the key whatever it answered. `reached`: the service heard it (204, or 401 for a
     * key already gone). `dropped`: the phones and cloud agents the relay now drops from this computer's mailbox (the
     * contract: a computer's sign-out unties its mailbox and drops every device in it), counted when the service heard
     * it and the mailbox was tied; zero otherwise.
     */
    async signOut(): Promise<{ reached: boolean; dropped: { phones: number; agents: number } }> {
      let reached = false;
      const tied = relayTied();
      const paired = pairedDevices(options.dataDir);
      // A key that cannot be read (a locked or unavailable vault) sends nothing: the service is not reached.
      const key = meta() ? await computerKey() : null;
      if (key) {
        try {
          const answer = await authed("POST", "/v1/sign-out", key);
          reached = answer === null || answer.ok;
        } catch {
          reached = false;
        }
      }
      await forget();
      return { reached, dropped: reached && tied ? paired : { phones: 0, agents: 0 } };
    },
    forget,
    /** Called after a sign-in, a sign-out or a 401 in this process. */
    onChange(listener: () => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return account;
}
