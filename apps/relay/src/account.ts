/**
 * One user's account at the relay: a Durable Object per user id
 * (`idFromName` of the sign-in service's user id), on SQLite storage. It holds
 * the removals the sign-in service sent and the ids of the mailboxes tied to
 * that user (src/accounts/store.ts), and deletes its storage only when both
 * are empty. Reached only through RPC from the Worker and from a mailbox
 * object: no path of its own.
 */
import { DurableObject } from "cloudflare:workers";
import { AccountStore, type Linked } from "./accounts/store";
import { ACCOUNT_ID } from "./accounts/token";
import { MAILBOX_ID, type Env } from "./mailbox";

export class Account extends DurableObject<Env> {
  private store(): AccountStore {
    return new AccountStore(this.ctx.storage.sql, this.ctx.storage);
  }

  /** `DELETE /v1/accounts/<user>`: idempotent; the mailboxes to visit. */
  async removeAccount(): Promise<Linked[]> {
    return this.store().removeAccount();
  }

  /** `DELETE /v1/accounts/<user>/sign-ins/<sid>`: idempotent, in any order with the account's removal; the mailboxes to visit. */
  async removeSignIn(sid: string): Promise<Linked[]> {
    if (!ACCOUNT_ID.test(sid)) throw new Error("not a sign-in id");
    return this.store().removeSignIn(sid);
  }

  /** A mailbox is about to tie something to this user under `sid`: "refused" when the account or the sign-in was removed. */
  async link(mailbox: string, sid: string): Promise<"ok" | "refused"> {
    if (!MAILBOX_ID.test(mailbox) || !ACCOUNT_ID.test(sid)) throw new Error("not a mailbox or sign-in id");
    return this.store().link(mailbox, sid);
  }

  /** A removal left nothing tied to this user in that mailbox. */
  async forget(mailbox: string, gen: number): Promise<void> {
    this.store().forget(mailbox, gen);
  }

  /** For a person's token of this user: refuse it when the account or this sign-in was removed. */
  async refuses(sid: string): Promise<boolean> {
    return this.store().refuses(sid);
  }

  async alarm(): Promise<void> {
    await this.store().alarm();
  }
}
