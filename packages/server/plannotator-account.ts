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
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { childPath } from "@plannotator/shared/child-env";
import { normalizeSpacesUrl } from "@plannotator/shared/spaces/url";
import { fileVault, spawnVaultRun, systemSecretVault, type InboxSecretVault } from "./inbox-secret-vault";

/** The sign-in service's production origin, as the handbook names it. `PLANNOTATOR_ACCOUNT_URL` points elsewhere (staging, a test). */
export const PLANNOTATOR_ACCOUNT_ORIGIN = "https://spaces.plannotator.ai";
/** The vault entry that holds the computer key. */
export const ACCOUNT_VAULT_ACCOUNT = "account:computer_key";
/** Non-secret metadata, under the data dir. */
export const ACCOUNT_META_FILE = join("inbox", "account.json");
/** A relay pass is asked for again this long before it ends. */
export const RELAY_PASS_MARGIN_MS = 60_000;
const RELAY_PASS_LIFE_MS = 15 * 60_000;
const REQUEST_MS = 15_000;

/** The one line said when the sign-in service cannot be reached (the commands and the Settings row). */
export const ACCOUNT_UNREACHABLE = "Couldn't reach the sign-in service.";

/** The origin new sign-ins go to: `PLANNOTATOR_ACCOUNT_URL` when it is `https` (or `http` on this computer), else production. */
export function accountOrigin(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const raw = env.PLANNOTATOR_ACCOUNT_URL?.trim();
  return (raw && normalizeSpacesUrl(raw)) || PLANNOTATOR_ACCOUNT_ORIGIN;
}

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
  constructor() {
    super(ACCOUNT_UNREACHABLE);
  }
}

export type AccountFetch = (url: string, init: RequestInit) => Promise<Response>;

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
  return { id: str(body.id), name: str(body.name), email: str(body.email), computer: { id: str(computer.id), name: str(computer.name) } };
}

export interface PlannotatorAccountOptions {
  dataDir: string;
  env?: Readonly<Record<string, string | undefined>>;
  vault?: InboxSecretVault;
  fetch?: AccountFetch;
  now?: () => number;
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

  const meta = (): AccountMeta | null => {
    try {
      const value = JSON.parse(readFileSync(metaPath, "utf8")) as AccountMeta;
      return value?.v === 1 && typeof value.origin === "string" && typeof value.computer_id === "string" ? value : null;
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

  /** Removed, expired, or signed out: the key and the metadata go, and nothing else changes. */
  const forget = async (): Promise<void> => {
    const had = meta() !== null;
    rmSync(metaPath, { force: true });
    await vault.remove(ACCOUNT_VAULT_ACCOUNT).catch(() => {});
    lastMe = null;
    pass = null;
    if (had) changed();
  };

  const computerKey = async (): Promise<string | null> => {
    if (!meta()) return null;
    const key = (await vault.get(ACCOUNT_VAULT_ACCOUNT).catch(() => null))?.trim() ?? "";
    return key.startsWith("pct_") ? key : null;
  };

  /** One call with the key. Null when signed out (no key, or a 401, which forgets it). Throws when unreachable. */
  const authed = async (method: string, path: string, key?: string, origin?: string): Promise<Response | null> => {
    const bearer = key ?? (await computerKey());
    const base = origin ?? meta()?.origin;
    if (!bearer || !base) return null;
    let answer: Response;
    try {
      answer = await doFetch(`${base}${path}`, { method, headers: { Authorization: `Bearer ${bearer}`, Accept: "application/json" }, signal: AbortSignal.timeout(REQUEST_MS) });
    } catch {
      throw new AccountUnreachableError();
    }
    if (answer.status === 401) {
      if (!key) await forget();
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
    origin: (): string => accountOrigin(env),
    meta,
    signedIn: (): boolean => meta() !== null,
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
    /** `GET /v1/me`. Null when signed out (a 401 forgets the key). Throws AccountUnreachableError. */
    async me(): Promise<AccountMe | null> {
      const me = await readMe(await authed("GET", "/v1/me"));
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
      await vault.set(ACCOUNT_VAULT_ACCOUNT, key);
      writeMeta({ v: 1, origin, account_id: me.id, computer_id: me.computer.id, computer_name: me.computer.name, signed_in_at: new Date(now()).toISOString() });
      lastMe = { computerId: me.computer.id, me };
      pass = null;
      changed();
      return me;
    },
    /**
     * A relay pass (`POST /v1/relay-token`): kept until RELAY_PASS_MARGIN_MS before it ends, and one request however
     * many ask at once. Null when signed out. Throws AccountUnreachableError.
     */
    relayToken(): Promise<string | null> {
      const current = meta();
      if (!current) return Promise.resolve(null);
      if (pass && pass.computerId === current.computer_id && now() < pass.until - RELAY_PASS_MARGIN_MS) return Promise.resolve(pass.token);
      asking ??= (async () => {
        try {
          const answer = await authed("POST", "/v1/relay-token");
          if (!answer) return null;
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
    /** `POST /v1/sign-out`, then forget the key whatever it answered. `reached`: the service heard it (204, or 401 for a key already gone). */
    async signOut(): Promise<{ reached: boolean }> {
      let reached = false;
      if (meta()) {
        try {
          const answer = await authed("POST", "/v1/sign-out");
          reached = answer === null || answer.ok;
        } catch {
          reached = false;
        }
      }
      await forget();
      return { reached };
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
