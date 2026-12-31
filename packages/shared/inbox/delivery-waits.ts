import type { InboxMessage } from "@plannotator/core/inbox-types";

interface Waiting {
  /** The order the messages began to wait in: the order sessions are woken in. */
  at: number;
  sessions: Set<string>;
}

/**
 * Which messages may still wait for each session: its own by address or by the message it answers, and those that tag
 * it, until each is delivered to it. The store moves it as it places a message, so a look for a session reads only its
 * own. Never the whole rule: the store asks that of each one (`pendingFor`).
 */
export class InboxDeliveryWaits {
  private readonly bySession = new Map<string, Set<string>>();
  private readonly waiting = new Map<string, Waiting>();
  /** Those whose answered message was not in memory as they were placed: whose they are is not known yet. */
  private readonly unowned = new Set<string>();
  private last = 0;

  /** `owner` undefined: not known yet. */
  put(message: InboxMessage, owner: string | null | undefined): void {
    const at = this.waiting.get(message.id)?.at ?? ++this.last;
    this.drop(message.id);
    const sessions = new Set<string>();
    this.waiting.set(message.id, { at, sessions });
    if (!message.delivery) {
      if (owner) this.add(message.id, sessions, owner);
      else if (owner === undefined) this.unowned.add(message.id);
    }
    for (const tag of message.tags ?? []) if (!tag.delivery) this.add(message.id, sessions, tag.session);
  }

  owned(id: string, owner: string | null): void {
    if (this.unowned.delete(id) && owner) this.add(id, this.waiting.get(id)!.sessions, owner);
  }

  drop(id: string): void {
    this.unowned.delete(id);
    for (const session of this.waiting.get(id)?.sessions ?? []) {
      const ids = this.bySession.get(session)!;
      ids.delete(id);
      if (ids.size === 0) this.bySession.delete(session);
    }
    this.waiting.delete(id);
  }

  clear(): void {
    for (const kept of [this.bySession, this.waiting, this.unowned]) kept.clear();
  }

  notOwned(): string[] {
    return [...this.unowned];
  }

  sessions(): string[] {
    return [...this.bySession.keys()];
  }

  of(session: string): ReadonlySet<string> {
    return this.bySession.get(session) ?? NONE;
  }

  placeOf(id: string): number {
    return this.waiting.get(id)!.at;
  }

  private add(id: string, sessions: Set<string>, session: string): void {
    sessions.add(session);
    const ids = this.bySession.get(session);
    if (ids) ids.add(id);
    else this.bySession.set(session, new Set([id]));
  }
}

const NONE: ReadonlySet<string> = new Set();
