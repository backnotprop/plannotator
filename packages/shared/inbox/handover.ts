import { existsSync } from "node:fs";
import type { InboxMessage } from "@plannotator/core/inbox-types";
import { inboxLaunchedSession } from "@plannotator/core/inbox-run-line";
import { inboxClaimDirs, inboxWakeClaimed } from "./claims";
import type { InboxHolder } from "./take-back";

export const INBOX_ASK_HOLD_MS = 10_000;

interface Hand {
  session: string;
  way: string;
  /** Which of the session's connections asked; null: it did not say (an older one). */
  by: string | null;
  until: number | null;
  batch: ReadonlySet<string> | null;
}

export interface InboxHandoverStore {
  readonly dir: string;
  message(id: string): InboxMessage | null;
  /** This message is held now: a Board card it gave goes by that. */
  messageHeld(id: string): void;
  recipientOf(message: InboxMessage): { host: string | null; session: string } | null;
  /** Whether the connection that claimed this message for `session` stopped and will never deliver it. */
  abandoned?(id: string, session: string): boolean;
  /** Take back is ending this session's agent: nothing is handed to it. */
  beingStopped?(session: string): boolean;
}

export interface InboxHandover {
  hand(item: InboxMessage, session: string, way: string): boolean;
  asked(items: readonly InboxMessage[], session: string, by?: string | null): void;
  giveBack(messageId: string, session: string): void;
  /** What this connection last asked for did not go in and waits again. Without `by`, every connection of the session. */
  letGo(session: string, by?: string | null): void;
  holder(message: InboxMessage): InboxHolder | null;
  handedTo(session: string): string[];
  /** Changes to the list's handed state that write no store record. Short Ask holds do not count. */
  handedVersion(): number;
}

export function createInboxHandover(store: InboxHandoverStore, now: () => number): InboxHandover {
  const hands = new Map<string, Hand[]>();
  let version = 0;
  const sessions = new Map<string, Set<string>>();

  const record = (id: string, hand: Hand) => {
    hands.set(id, [...(hands.get(id) ?? []).filter((h) => h.session !== hand.session || h.way !== hand.way || h.by !== hand.by), hand]);
    (sessions.get(id) ?? sessions.set(id, new Set()).get(id)!).add(hand.session);
  };
  // On disk, so a restart of the Inbox still knows it: the wakes' own claims too.
  const claimed = (id: string, session: string) => inboxClaimDirs(store.dir, id, session).some((dir) => existsSync(dir)) || inboxWakeClaimed(store.dir, id, session);
  const delivered = (id: string, session: string) => {
    const message = store.message(id);
    return !message || !!message.delivery || !!message.tags?.some((t) => t.session === session && t.delivery);
  };
  const taken = (id: string, session: string) => delivered(id, session) || claimed(id, session);
  const live = (id: string, hand: Hand) => {
    if (hand.until === null) return true;
    if (now() >= hand.until) return false;
    return ![...(hand.batch ?? [])].some((other) => other !== id && taken(other, hand.session));
  };
  const hostOf = (message: InboxMessage, session: string) => {
    const owner = store.recipientOf(message);
    if (owner?.session === session) return owner.host;
    return message.tags?.find((t) => t.session === session)?.host ?? null;
  };
  const recipients = (message: InboxMessage) => [store.recipientOf(message)?.session, ...(message.tags ?? []).map((t) => t.session)].filter((s): s is string => !!s);

  const hand = (item: InboxMessage, session: string, way: string) => {
    const fresh = store.message(item.id);
    if (!fresh || fresh.taken_back_at || fresh.passed_on || store.beingStopped?.(session) || (fresh.launch?.deleted_at && inboxLaunchedSession(fresh) === session)) return false;
    if (!hands.get(item.id)?.some((h) => h.session === session && h.until === null)) version++;
    record(item.id, { session, way, by: null, until: null, batch: null });
    store.messageHeld(item.id);
    return true;
  };

  return {
    hand,
    handedVersion: () => version,
    asked(items, session, by = null) {
      const open = items.filter((item) => !item.taken_back_at && !taken(item.id, session));
      const batch = new Set(open.map((item) => item.id));
      const until = now() + INBOX_ASK_HOLD_MS;
      // One another connection has claimed too: it may give it back while this one still goes for it.
      for (const item of items) if (!item.taken_back_at && !delivered(item.id, session)) record(item.id, { session, way: "ask", by, until, batch });
      for (const item of open) store.messageHeld(item.id);
    },
    giveBack(messageId, session) {
      const before = hands.get(messageId);
      if (!before) return;
      const left = before.filter((h) => h.session !== session || h.until !== null);
      if (left.length === before.length) return;
      version++;
      if (left.length > 0) hands.set(messageId, left);
      else hands.delete(messageId);
    },
    letGo(session, by = null) {
      for (const [id, list] of hands) {
        const left = list.filter((h) => h.session !== session || h.until === null || (by !== null && h.by !== by));
        if (left.length === list.length) continue;
        if (left.length > 0) hands.set(id, left);
        else hands.delete(id);
      }
    },
    handedTo(session) {
      const out: string[] = [];
      for (const [id, list] of hands) {
        const message = store.message(id);
        if (message && !delivered(id, session) && !message.taken_back_at && list.some((h) => h.session === session && h.until === null)) out.push(id);
      }
      return out;
    },
    holder(message) {
      const gone = (session: string) => store.abandoned?.(message.id, session) === true;
      const standing = (hands.get(message.id) ?? []).filter((h) => live(message.id, h) && (h.until === null || !gone(h.session)));
      if (standing.length > 0) hands.set(message.id, standing);
      else hands.delete(message.id);
      const held = (by: InboxHolder["by"], session: string): InboxHolder => ({ by, session: session || null, host: hostOf(message, session) });
      const kept = standing.find((h) => h.until === null);
      if (kept) return held("handed", kept.session);
      for (const session of new Set([...recipients(message), ...(sessions.get(message.id) ?? [])])) if (claimed(message.id, session) && !gone(session)) return held("handed", session);
      return standing[0] ? held("handing", standing[0].session) : null;
    },
  };
}
