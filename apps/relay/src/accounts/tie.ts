/**
 * Tying a mailbox to a person's account (contract section 4, "Accounts: a
 * signed-in computer ties its mailbox"). The Inbox shows its relay pass
 * (src/accounts/pass.ts) in `X-Plannotator-Account` on `POST /v1/mailboxes`
 * and `POST /v1/mailboxes/<id>/claim`; the Worker checks it there and nowhere
 * else, and never forwards it to a mailbox object.
 *
 * A tie is two ids, written twice: `account_sub` and `account_sid` on the
 * mailbox's own row (the truth), and the mailbox id in that account's
 * Account object (src/account.ts), the index that answers "which mailboxes
 * are this account's". The index is written first and cleared last, so every
 * tied mailbox is in its account's index; the index may name a mailbox that
 * has since been untied, so whoever reads it confirms with the mailbox.
 * No name, no email, no pass.
 */
import { keysFor, accountOrigin, type Keys } from "./keys";
import { verifyPass, type Person } from "./pass";

export const ACCOUNT_HEADER = "x-plannotator-account";

export interface PassDeps {
  origin: string | null;
  keys: (origin: string) => Keys;
  /** Milliseconds since the epoch. */
  now: () => number;
}

export const passDeps = (env: { ACCOUNT_ORIGIN?: string }): PassDeps => ({ origin: accountOrigin(env.ACCOUNT_ORIGIN), keys: keysFor, now: Date.now });

export interface TieRefusal {
  status: 401 | 404 | 409 | 429 | 503;
  code: string;
}

/**
 * The person the request's pass names: null without the header; a refusal
 * for a header that is empty or fails any check (`401 pass_invalid`), or when
 * the keys cannot be read or ACCOUNT_ORIGIN is not set
 * (`503 accounts_unavailable`). The log line names the check, never a value.
 */
export async function presentedPass(req: Request, deps: PassDeps): Promise<{ person: Person | null } | { refusal: TieRefusal }> {
  const header = req.headers.get(ACCOUNT_HEADER);
  if (header === null) return { person: null };
  const token = header.trim();
  if (!deps.origin) {
    console.log("relay: pass 503 not_configured");
    return { refusal: { status: 503, code: "accounts_unavailable" } };
  }
  const verdict = token ? await verifyPass(token, { origin: deps.origin, keys: deps.keys(deps.origin), now: deps.now() / 1000 }) : ({ ok: false, status: 401, reason: "empty" } as const);
  if (!verdict.ok) {
    console.log(`relay: pass ${verdict.status} ${verdict.reason}`);
    return { refusal: verdict.status === 503 ? { status: 503, code: "accounts_unavailable" } : { status: 401, code: "pass_invalid" } };
  }
  return { person: { sub: verdict.sub, sid: verdict.sid } };
}

/** An account id for a log line: the first 12 hex of its SHA-256, never the id. */
export async function accountTag(sub: string): Promise<string> {
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(sub)));
  return Array.from(digest.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** The part of `SqlStorage` used here (a bun:sqlite stand-in in the unit tests). */
export interface SqlLike {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

/** The tie columns on the mailbox row: added columns only, so code from before reads and writes the table as it did. */
export function tieSchema(sql: SqlLike): void {
  const columns = sql.exec("PRAGMA table_info(mailbox)").toArray().map((c) => c.name);
  for (const column of ["account_sub", "account_sid"]) if (!columns.includes(column)) sql.exec(`ALTER TABLE mailbox ADD COLUMN ${column} TEXT`);
}

export function mailboxTie(sql: SqlLike): Person | null {
  const row = sql.exec("SELECT account_sub, account_sid FROM mailbox").toArray()[0];
  return row && typeof row.account_sub === "string" && typeof row.account_sid === "string" ? { sub: row.account_sub, sid: row.account_sid } : null;
}

export function writeTie(sql: SqlLike, person: Person | null): void {
  sql.exec("UPDATE mailbox SET account_sub = ?, account_sid = ?", person?.sub ?? null, person?.sid ?? null);
}

/** At most this many mailboxes tied to one account; one more is `429 too_many_mailboxes` (an untie makes room). */
export const ACCOUNT_TIES_MAX = 50;
export const TOO_MANY: TieRefusal = { status: 429, code: "too_many_mailboxes" };

/** The Account object's index (src/account.ts): `mailbox` listed under `sid`; false, and nothing written, when the account already lists ACCOUNT_TIES_MAX others. */
export function indexTie(sql: SqlLike, mailbox: string, sid: string, now: number): boolean {
  sql.exec("CREATE TABLE IF NOT EXISTS ties (mailbox TEXT PRIMARY KEY, sid TEXT NOT NULL, tied_at INTEGER NOT NULL)");
  const listed = sql.exec("SELECT 1 FROM ties WHERE mailbox = ?", mailbox).toArray().length > 0;
  if (!listed && Number(sql.exec("SELECT COUNT(*) AS n FROM ties").toArray()[0]?.n) >= ACCOUNT_TIES_MAX) return false;
  sql.exec("INSERT INTO ties (mailbox, sid, tied_at) VALUES (?, ?, ?) ON CONFLICT (mailbox) DO UPDATE SET sid = excluded.sid, tied_at = excluded.tied_at", mailbox, sid, now);
  return true;
}

/** The Account objects, by account: the index of each account's mailboxes. `tie` is false when the account is full. */
export interface TieIndex {
  tie(sub: string, mailbox: string, sid: string): Promise<boolean>;
  untie(sub: string, mailbox: string): Promise<void>;
}

/**
 * Runs what it is given one at a time, in the order given. A mailbox's claims
 * and unties go through one: a Durable Object takes other requests while one
 * awaits the Account object, and an untie landing inside a claim would leave
 * the mailbox tied but out of its index.
 */
export function oneAtATime(): <T>(run: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (run) => {
    const next = last.then(run, run);
    last = next.catch(() => {});
    return next;
  };
}

const CONFLICT: TieRefusal = { status: 409, code: "account_conflict" };

/**
 * `POST .../claim` in the mailbox: an untied mailbox, or one tied to the same
 * account (a new sign-in on this computer, or the same one again), is tied to
 * this pass's sign-in; one tied to another account is `409 account_conflict`
 * and stays as it is. The index first, every time (so a claim repairs a
 * missing entry): when it cannot be written, nothing is tied
 * (`503 try_again`), and when the account is full, `429 too_many_mailboxes`.
 * Another claim may land while the index is written, so the mailbox is read
 * again before the tie is written.
 */
export async function claimMailbox(sql: SqlLike, person: Person, mailbox: string, index: TieIndex): Promise<TieRefusal | null> {
  const before = mailboxTie(sql);
  if (before && before.sub !== person.sub) {
    console.log(`relay: claim ${mailbox} 409`);
    return CONFLICT;
  }
  try {
    if (!(await index.tie(person.sub, mailbox, person.sid))) {
      console.log(`relay: claim ${mailbox} 429 full`);
      return TOO_MANY;
    }
  } catch {
    console.log(`relay: claim ${mailbox} 503 index`);
    return { status: 503, code: "try_again" };
  }
  const now = mailboxTie(sql);
  if (now && now.sub !== person.sub) {
    await index.untie(person.sub, mailbox).catch(() => {});
    console.log(`relay: claim ${mailbox} 409`);
    return CONFLICT;
  }
  writeTie(sql, person);
  console.log(`relay: tie ${mailbox} account ${await accountTag(person.sub)}`);
  return null;
}

/** `DELETE .../claim` in the mailbox: untied here first, then out of the account's index (a failure there leaves only a stale index entry). Untied already: nothing to do. */
export async function untieMailbox(sql: SqlLike, mailbox: string, index: TieIndex): Promise<void> {
  const tie = mailboxTie(sql);
  if (!tie) return;
  writeTie(sql, null);
  const tag = await accountTag(tie.sub);
  await index.untie(tie.sub, mailbox).catch(() => console.log(`relay: untie ${mailbox} index not updated`));
  console.log(`relay: untie ${mailbox} account ${tag}`);
}
