/**
 * What the relay keeps about one user's removals (the relay and sign-in
 * contract, "What each route removes"), in that user's Account object
 * (src/account.ts): that the account was removed, and which sign-ins were,
 * each with the time it may be forgotten. Nothing else: no token, no `jti`,
 * no name or address.
 *
 * - A removed sign-in is kept REMOVED_SIGN_IN_KEEP_MS (1 hour). The contract
 *   asks for at least 15 minutes; a person's token can be accepted up to 15
 *   minutes plus CLOCK_SKEW_SECONDS after it was issued, and more when the
 *   service's clock runs ahead, so the relay keeps it longer.
 * - A removed account is kept REMOVED_ACCOUNT_KEEP_MS (30 days, the longest
 *   the relay keeps anything), and refuses every sign-in of that user.
 * - A repeat only moves the time to forget later; any order of removals ends
 *   in the same rows. An alarm deletes what is due, and the object's storage
 *   when nothing is left.
 */
export const REMOVED_SIGN_IN_KEEP_MS = 60 * 60_000;
export const REMOVED_ACCOUNT_KEEP_MS = 30 * 24 * 60 * 60_000;

/** The part of a Durable Object's `ctx.storage.sql` the ledger uses. */
export interface SqlLike {
  exec(query: string, ...bindings: (string | number | null)[]): { toArray(): Record<string, unknown>[] };
}

export class RemovalLedger {
  constructor(private readonly sql: SqlLike) {}

  private made(): boolean {
    return this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'sign_ins_removed'").toArray().length > 0;
  }

  private schema(): void {
    this.sql.exec("CREATE TABLE IF NOT EXISTS account_removed (id INTEGER PRIMARY KEY CHECK (id = 1), until INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS sign_ins_removed (sid TEXT PRIMARY KEY, until INTEGER NOT NULL)");
  }

  /** The account was deleted. Returns when the next row is due to be forgotten. */
  removeAccount(now: number): number {
    this.schema();
    this.sql.exec("INSERT INTO account_removed (id, until) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET until = MAX(until, excluded.until)", now + REMOVED_ACCOUNT_KEEP_MS);
    return this.nextDue()!;
  }

  /** One sign-in was signed out or its computer removed. Returns when the next row is due to be forgotten. */
  removeSignIn(sid: string, now: number): number {
    this.schema();
    this.sql.exec("INSERT INTO sign_ins_removed (sid, until) VALUES (?, ?) ON CONFLICT (sid) DO UPDATE SET until = MAX(until, excluded.until)", sid, now + REMOVED_SIGN_IN_KEEP_MS);
    return this.nextDue()!;
  }

  /** Whether a person's token for this user and sign-in must be refused: the account or that sign-in was removed, and is still remembered. */
  refuses(sid: string, now: number): boolean {
    if (!this.made()) return false;
    if (this.sql.exec("SELECT 1 FROM account_removed WHERE until > ?", now).toArray().length > 0) return true;
    return this.sql.exec("SELECT 1 FROM sign_ins_removed WHERE sid = ? AND until > ?", sid, now).toArray().length > 0;
  }

  /** Forgets what is due. Returns when the next row is due, or null when nothing is left. */
  sweep(now: number): number | null {
    if (!this.made()) return null;
    this.sql.exec("DELETE FROM account_removed WHERE until <= ?", now);
    this.sql.exec("DELETE FROM sign_ins_removed WHERE until <= ?", now);
    return this.nextDue();
  }

  private nextDue(): number | null {
    const row = this.sql.exec("SELECT MIN(until) AS due FROM (SELECT until FROM account_removed UNION ALL SELECT until FROM sign_ins_removed)").toArray()[0];
    return typeof row?.due === "number" ? row.due : null;
  }
}
