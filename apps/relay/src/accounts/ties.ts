/**
 * Which account a mailbox and its phones are tied to (the relay and sign-in
 * contract, "Tying mailboxes and phones to an account"), kept in the mailbox's
 * own tables: `account_sub` and `account_sid` beside the mailbox's secret hash
 * and beside each device. Both null: untied, as every mailbox was before. No
 * name, no address, no token.
 *
 * - A mailbox is tied when it is made with a person's token, or claimed with
 *   one later; a device when it is registered with one.
 * - A tied mailbox takes a device only with a token of its own account.
 * - A removal, of the account or of one sign-in: a mailbox tied to it is
 *   untied and every device in it dropped; a device tied to it is dropped. A
 *   mailbox never tied is never touched. The mailbox's secret and its id stay.
 *
 * A tie is written only after the user's Account object (src/account.ts) has
 * listed the mailbox and found neither the account nor that sign-in removed
 * (`tieAfterLink`), with nothing else delivered to the mailbox meanwhile, so a
 * removal sees the mailbox either before the tie or after it, never between.
 */
import type { SqlLike } from "./ledger";

export interface Person {
  sub: string;
  sid: string;
}

export interface Refusal {
  status: 401 | 403 | 409 | 503;
  code: string;
}

/** The tie columns, added once a mailbox is made (never on a probe of an unknown id). Added columns only: code from before reads and writes these tables as it did. */
export function tieSchema(sql: SqlLike): void {
  for (const table of ["mailbox", "devices"]) {
    const columns = sql.exec(`PRAGMA table_info(${table})`).toArray().map((c) => c.name);
    for (const column of ["account_sub", "account_sid"]) if (!columns.includes(column)) sql.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
  }
}

const personOf = (row: Record<string, unknown> | undefined): Person | null =>
  row && typeof row.account_sub === "string" && typeof row.account_sid === "string" ? { sub: row.account_sub, sid: row.account_sid } : null;

export function mailboxTie(sql: SqlLike): Person | null {
  return personOf(sql.exec("SELECT account_sub, account_sid FROM mailbox").toArray()[0]);
}

export function deviceTie(sql: SqlLike, id: string): Person | null {
  return personOf(sql.exec("SELECT account_sub, account_sid FROM devices WHERE id = ?", id).toArray()[0]);
}

export function tieMailbox(sql: SqlLike, person: Person): void {
  sql.exec("UPDATE mailbox SET account_sub = ?, account_sid = ?", person.sub, person.sid);
}

export function tieDevice(sql: SqlLike, id: string, person: Person): void {
  sql.exec("UPDATE devices SET account_sub = ?, account_sid = ? WHERE id = ?", person.sub, person.sid, id);
}

/** A device's rows and everything it holds: its registration and push tokens, its down items and its commands. Its sockets are the caller's. */
export function deleteDeviceRows(sql: SqlLike, id: string): void {
  sql.exec("DELETE FROM devices WHERE id = ?", id);
  sql.exec("DELETE FROM items WHERE device_id = ?", id);
  sql.exec("DELETE FROM commands WHERE device_id = ?", id);
}

/**
 * `POST .../claim`: refused (`409`) when the mailbox is tied to another
 * account, or when it is untied but holds a device tied to another account.
 * Devices with no tie never block a claim.
 */
export function claimRefusal(sql: SqlLike, person: Person): Refusal | null {
  const tie = mailboxTie(sql);
  const conflict = tie
    ? tie.sub !== person.sub
    : sql.exec("SELECT 1 FROM devices WHERE account_sub IS NOT NULL AND account_sub != ? LIMIT 1", person.sub).toArray().length > 0;
  return conflict ? { status: 409, code: "account_conflict" } : null;
}

/** `PUT .../devices/:dev`: an untied mailbox takes a device as before; a tied one only with a token of its own account. */
export function deviceRefusal(sql: SqlLike, person: Person | null): Refusal | null {
  const tie = mailboxTie(sql);
  if (!tie) return null;
  if (!person) return { status: 401, code: "account_required" };
  return person.sub === tie.sub ? null : { status: 403, code: "wrong_account" };
}

/** Whether anything in this mailbox is tied to the account: the mailbox, or a device. */
export function tiedTo(sql: SqlLike, sub: string): boolean {
  return mailboxTie(sql)?.sub === sub || sql.exec("SELECT 1 FROM devices WHERE account_sub = ? LIMIT 1", sub).toArray().length > 0;
}

/**
 * A removal in one mailbox: the account's (`sid` null) or one sign-in's.
 * Unties the mailbox when it is tied to it, and then drops every device in it;
 * drops every device tied to it. Returns the dropped devices (whose sockets the
 * caller closes) and whether anything here is still tied to the account. Safe
 * to repeat: a second call finds nothing.
 */
export function removeTies(sql: SqlLike, sub: string, sid: string | null): { dropped: string[]; stillTied: boolean } {
  const dropped = new Set<string>();
  const tie = mailboxTie(sql);
  if (tie && tie.sub === sub && (sid === null || tie.sid === sid)) {
    sql.exec("UPDATE mailbox SET account_sub = NULL, account_sid = NULL");
    for (const row of sql.exec("SELECT id FROM devices").toArray()) dropped.add(String(row.id));
  }
  const tied = sid === null ? sql.exec("SELECT id FROM devices WHERE account_sub = ?", sub) : sql.exec("SELECT id FROM devices WHERE account_sub = ? AND account_sid = ?", sub, sid);
  for (const row of tied.toArray()) dropped.add(String(row.id));
  for (const id of dropped) deleteDeviceRows(sql, id);
  return { dropped: [...dropped].sort(), stillTied: tiedTo(sql, sub) };
}

/** The user's Account object, asked to list this mailbox for a sign-in: "refused" when the account or the sign-in was removed. */
export type Link = (person: Person) => Promise<"ok" | "refused">;
/** The mailbox object's `blockConcurrencyWhile`: nothing else is delivered to it until the callback ends. */
export type Block = <T>(callback: () => Promise<T>) => Promise<T>;

/**
 * Checks, links, then writes, with nothing else delivered to the mailbox in
 * between. Fails closed: when the Account object cannot be reached, or
 * answers anything but "ok", nothing is tied (`503`, or `401` when removed).
 */
export async function tieAfterLink(person: Person, link: Link, block: Block, check: () => Refusal | null, write: () => void): Promise<Refusal | null> {
  return block(async () => {
    const refused = check();
    if (refused) return refused;
    let linked: unknown;
    try {
      linked = await link(person);
    } catch {
      linked = "failed";
    }
    if (linked === "refused") return { status: 401, code: "unauthorized" } satisfies Refusal;
    if (linked !== "ok") return { status: 503, code: "try_again" } satisfies Refusal;
    write();
    return null;
  });
}
