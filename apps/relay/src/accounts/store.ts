/**
 * What one user's Account object (src/account.ts) keeps, and its alarm:
 *
 * - the removal ledger (src/accounts/ledger.ts): that the account was removed
 *   (30 days) and which sign-ins were (1 hour each);
 * - `links`: the ids of the mailboxes where something is tied to this account
 *   (the mailbox itself, or a device in it), so a removal can find them. Each
 *   row has a `gen`, a new one on every link from a counter that only goes
 *   up, so a removal forgets a mailbox only when nothing linked it again while
 *   the removal was visiting it.
 *
 * `link` checks the ledger and lists the mailbox in one step, so once a
 * removal is recorded no new tie for that account or sign-in is listed. The
 * alarm forgets ledger rows when they are due, and deletes the object's
 * storage only when the ledger is empty AND no mailbox is listed: a tie lasts
 * until a removal, however long that is.
 */
import { RemovalLedger, type SqlLike } from "./ledger";

/** The part of a Durable Object's `ctx.storage` the alarm uses. */
export interface AlarmStorage {
  getAlarm(): Promise<number | null>;
  setAlarm(at: number): Promise<void>;
  deleteAll(): Promise<void>;
}

export interface Linked {
  mailbox: string;
  gen: number;
}

export class AccountStore {
  private readonly ledger: RemovalLedger;

  constructor(
    private readonly sql: SqlLike,
    private readonly storage: AlarmStorage,
    private readonly now: () => number = Date.now,
  ) {
    this.ledger = new RemovalLedger(sql);
  }

  private hasLinks(): boolean {
    return this.sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'links'").toArray().length > 0;
  }

  /** The mailboxes listed for this account. */
  links(): Linked[] {
    if (!this.hasLinks()) return [];
    return this.sql.exec("SELECT mailbox, gen FROM links ORDER BY mailbox").toArray().map((row) => ({ mailbox: String(row.mailbox), gen: Number(row.gen) }));
  }

  /**
   * Lists a mailbox for a tie by this sign-in; "refused" (and nothing listed)
   * when the account or the sign-in was removed. Its `gen` comes from
   * `link_gen`, a counter that only goes up, so a mailbox forgotten and linked
   * again never gets a number a removal still holds. (MAX(gen) + 1 over the
   * rows would give the old number back once the row is gone, and a late
   * `forget` would then unlist a fresh tie.) The counter starts above any
   * `gen` already listed.
   */
  link(mailbox: string, sid: string): "ok" | "refused" {
    if (this.ledger.refuses(sid, this.now())) return "refused";
    this.sql.exec("CREATE TABLE IF NOT EXISTS links (mailbox TEXT PRIMARY KEY, gen INTEGER NOT NULL)");
    this.sql.exec("CREATE TABLE IF NOT EXISTS link_gen (id INTEGER PRIMARY KEY CHECK (id = 1), gen INTEGER NOT NULL)");
    this.sql.exec("INSERT INTO link_gen (id, gen) VALUES (1, (SELECT COALESCE(MAX(gen), 0) + 1 FROM links)) ON CONFLICT (id) DO UPDATE SET gen = gen + 1");
    this.sql.exec("INSERT INTO links (mailbox, gen) VALUES (?, (SELECT gen FROM link_gen WHERE id = 1)) ON CONFLICT (mailbox) DO UPDATE SET gen = excluded.gen", mailbox);
    return "ok";
  }

  /** A removal found nothing left tied in this mailbox: unlisted, unless it was linked again since (`gen` moved). */
  forget(mailbox: string, gen: number): void {
    if (this.hasLinks()) this.sql.exec("DELETE FROM links WHERE mailbox = ? AND gen = ?", mailbox, gen);
  }

  /** `DELETE /v1/accounts/<user>`: recorded, then the listed mailboxes to visit. Idempotent. */
  async removeAccount(): Promise<Linked[]> {
    await this.arm(this.ledger.removeAccount(this.now()));
    return this.links();
  }

  /** `DELETE /v1/accounts/<user>/sign-ins/<sid>`: recorded, then the listed mailboxes to visit. Idempotent. */
  async removeSignIn(sid: string): Promise<Linked[]> {
    await this.arm(this.ledger.removeSignIn(sid, this.now()));
    return this.links();
  }

  refuses(sid: string): boolean {
    return this.ledger.refuses(sid, this.now());
  }

  private async arm(due: number): Promise<void> {
    const armed = await this.storage.getAlarm();
    if (armed === null || armed > due) await this.storage.setAlarm(due);
  }

  /**
   * Forgets the ledger rows that are due; the storage goes only when nothing is
   * left at all. That also resets `link_gen`, which is safe then: every removal
   * records its ledger row before it reads the list, and keeps it at least an
   * hour, so no removal that could still send a `forget` is in flight.
   */
  async alarm(): Promise<void> {
    const next = this.ledger.sweep(this.now());
    if (next !== null) await this.storage.setAlarm(next);
    else if (this.links().length === 0) await this.storage.deleteAll();
  }
}
