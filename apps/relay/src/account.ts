/**
 * One user's removals at the relay: a Durable Object per user id
 * (`idFromName` of the sign-in service's user id), on SQLite storage, so a
 * removal is seen by every request wherever it lands and survives the object
 * being unloaded. It holds only the ledger in src/accounts/ledger.ts, and
 * deletes its storage when the last row is forgotten. Reached only through
 * RPC from the Worker after the service token is verified: no path of its own.
 */
import { DurableObject } from "cloudflare:workers";
import { RemovalLedger } from "./accounts/ledger";
import { ACCOUNT_ID } from "./accounts/token";
import type { Env } from "./mailbox";

export class Account extends DurableObject<Env> {
  private ledger(): RemovalLedger {
    return new RemovalLedger(this.ctx.storage.sql);
  }

  /** `DELETE /v1/accounts/<user>`: idempotent. */
  async removeAccount(): Promise<void> {
    await this.arm(this.ledger().removeAccount(Date.now()));
  }

  /** `DELETE /v1/accounts/<user>/sign-ins/<sid>`: idempotent, in any order with the account's removal. */
  async removeSignIn(sid: string): Promise<void> {
    if (!ACCOUNT_ID.test(sid)) throw new Error("not a sign-in id");
    await this.arm(this.ledger().removeSignIn(sid, Date.now()));
  }

  /** For a person's token of this user: refuse it when the account or this sign-in was removed. */
  async refuses(sid: string): Promise<boolean> {
    return this.ledger().refuses(sid, Date.now());
  }

  private async arm(due: number): Promise<void> {
    const armed = await this.ctx.storage.getAlarm();
    if (armed === null || armed > due) await this.ctx.storage.setAlarm(due);
  }

  async alarm(): Promise<void> {
    const next = this.ledger().sweep(Date.now());
    if (next === null) await this.ctx.storage.deleteAll();
    else await this.ctx.storage.setAlarm(next);
  }
}
