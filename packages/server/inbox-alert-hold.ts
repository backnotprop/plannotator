/**
 * When a held alert is let go (packages/shared/inbox/do-it.ts; the store keeps and hides it, `releaseAlert` tells
 * everyone): the agent's next message, the end of its turn, or the minute running out, whichever comes first. Its reads
 * and steps do not count: in tests it often read the thread just before taking a question back.
 *
 * The hold is in the log, so an Inbox that stopped lets go of what it held when it starts again: never lost.
 */
import { isAgentAuthor } from "@plannotator/core/inbox-types";
import { INBOX_ALERT_HOLD_MS } from "@plannotator/shared/inbox/do-it";
import type { InboxStore } from "@plannotator/shared/inbox/store";

/** The closed port every test pins its Inbox's relay to (tests/e2e-relay-pin.test.ts). No relay can answer there, a self-hosted one included. */
const TEST_RELAY = "http://127.0.0.1:9";

/**
 * `PLANNOTATOR_INBOX_ALERT_HOLD_MS`, else the minute. 0: every question alerts at once, as in a test's Inbox
 * (`TEST_RELAY`) unless told otherwise: tests wait on rows, and most start their Inbox with an environment of their own.
 */
export function inboxAlertHoldMs(env: Record<string, string | undefined> = process.env): number {
  const raw = env.PLANNOTATOR_INBOX_ALERT_HOLD_MS?.trim();
  if (raw && /^\d+$/.test(raw)) return Math.min(Number(raw), INBOX_ALERT_HOLD_MS);
  return env.PLANNOTATOR_RELAY_URL?.trim() === TEST_RELAY ? 0 : INBOX_ALERT_HOLD_MS;
}

export interface InboxAlertHold {
  /** After the relay is up, so a phone hears of what an earlier run still held. */
  start(): void;
  turnEnded(session: string): void;
  stop(): void;
}

export function createInboxAlertHold(store: InboxStore, now: () => number = Date.now): InboxAlertHold {
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const letGo = (id: string) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    try {
      store.releaseAlert(id);
    } catch {
      // Not written (a full disk): still held in the log, so the next start lets it go.
    }
  };
  const arm = (id: string, until: string) => {
    if (timers.has(id)) return;
    const timer = setTimeout(() => letGo(id), Math.max(0, Date.parse(until) - now()) || 0);
    (timer as { unref?: () => void }).unref?.();
    timers.set(id, timer);
  };
  const letGoOf = (session: string, except?: string) => {
    for (const id of [...timers.keys()]) {
      const author = store.message(id)?.author;
      if (id !== except && author?.kind === "agent" && author.session === session) letGo(id);
    }
  };
  let unsubscribe: (() => void) | null = null;
  return {
    start() {
      unsubscribe = store.subscribe((line) => {
        if (line.kind !== "message" || !isAgentAuthor(line.record.author) || store.messageCursor(line.id) !== line.seq) return;
        // What the session asked before this message goes, once the questions it takes back with it are closed (written after its line).
        const { session } = line.record.author;
        if (session && timers.size > 0) queueMicrotask(() => letGoOf(session, line.id));
        if (line.record.alert_held_until) arm(line.id, line.record.alert_held_until);
      });
      for (const message of store.heldAlerts()) arm(message.id, message.alert_held_until!);
    },
    turnEnded: (session) => letGoOf(session),
    stop() {
      unsubscribe?.();
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    },
  };
}
