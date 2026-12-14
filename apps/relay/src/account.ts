/**
 * One account at the relay: a Durable Object per account id (`idFromName` of
 * the `usr_…` id in a verified relay pass), on SQLite storage. It keeps the
 * index of the mailboxes tied to that account (src/accounts/tie.ts): each
 * mailbox id with the sign-in (`sid`) that tied it and when. It deletes its
 * storage when the last one is untied. Reached only through RPC from the
 * mailbox objects: no path of its own.
 *
 * The mailbox's own row is the truth; an entry here may outlive an untie
 * whose index update failed, so a reader confirms with the mailbox.
 */
import { DurableObject } from "cloudflare:workers";
import { SIGN_IN_ID } from "./accounts/pass";
import { indexTie } from "./accounts/tie";
import type { Env } from "./mailbox";

const MAILBOX_ID = /^mbx_[A-Za-z0-9_-]{22}$/;

export interface AccountTie {
  mailbox: string;
  sid: string;
  /** Milliseconds since the epoch. */
  tied_at: number;
}

export class Account extends DurableObject<Env> {
  private table(): SqlStorage {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE IF NOT EXISTS ties (mailbox TEXT PRIMARY KEY, sid TEXT NOT NULL, tied_at INTEGER NOT NULL)");
    return sql;
  }

  /** False, and nothing written, when the account already lists ACCOUNT_TIES_MAX other mailboxes (src/accounts/tie.ts). */
  async tie(mailbox: string, sid: string): Promise<boolean> {
    if (!MAILBOX_ID.test(mailbox) || !SIGN_IN_ID.test(sid)) throw new Error("not a mailbox or sign-in id");
    return indexTie(this.ctx.storage.sql, mailbox, sid, Date.now());
  }

  async untie(mailbox: string): Promise<void> {
    const sql = this.table();
    sql.exec("DELETE FROM ties WHERE mailbox = ?", mailbox);
    if (sql.exec("SELECT 1 FROM ties LIMIT 1").toArray().length === 0) await this.ctx.storage.deleteAll();
  }

  /** The mailboxes tied to this account, oldest tie first. */
  async mailboxes(): Promise<AccountTie[]> {
    const sql = this.ctx.storage.sql;
    if (sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'ties'").toArray().length === 0) return [];
    return sql
      .exec<{ mailbox: string; sid: string; tied_at: number }>("SELECT mailbox, sid, tied_at FROM ties ORDER BY tied_at, mailbox")
      .toArray()
      .map((row) => ({ mailbox: row.mailbox, sid: row.sid, tied_at: row.tied_at }));
  }
}
