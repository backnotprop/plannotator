/**
 * The Conductor wake: the person's root, reply or tag for a Conductor agent this Inbox started goes into its
 * Conductor session through the launch host (inbox-launch-conductor.ts `deliver`), as the person's own words.
 *
 * Not the wake text a local agent gets: that tells the agent to answer with its Inbox tool, and an agent in Conductor
 * has none (its words come back through its transcript). So what goes is what the person wrote, with the files they
 * attached named, and the answers they picked on a question as plain lines.
 *
 * Each session's items go one at a time, in order (the host holds one until the running turn ends). `delivered` is
 * recorded at once; `hold` (stopped, deleted) leaves it waiting; a failure is tried again later (5 s, doubling to
 * 5 min), and the session's later items wait behind it. Nothing is claimed on disk: the host sends an item again
 * under the same Conductor message id until Conductor answered for it, so a send after a lost answer or a restart is
 * taken once.
 */

import { INBOX_CONDUCTOR_HOST, type InboxMessage } from "@plannotator/core/inbox-types";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import type { LaunchDelivery } from "./inbox-launch-host";

const RETRY_FIRST_MS = 5_000;
const RETRY_MAX_MS = 5 * 60_000;

export interface InboxConductorWake {
  wakes(host: unknown, session: unknown): boolean;
  status(session: string): "alive" | null;
  sweep(): Promise<void>;
  stop(): void;
}

/** What the agent reads for one item: the person's words, the files by name, and the answers they picked. */
export function conductorWords(store: Pick<InboxStore, "questionsOf" | "message">, item: InboxMessage): string {
  const parts: string[] = [];
  if (item.body.trim()) parts.push(item.body.trim());
  const files = (item.attachments ?? []).map((a) => (a as { name?: string }).name).filter((n): n is string => !!n);
  if (files.length > 0) parts.push(`(Attached in the Inbox: ${files.join(", ")}.)`);
  const asked = item.reply_to ? store.questionsOf(item.reply_to) : [];
  for (const q of asked) {
    const picked = (q.answer as { selected?: unknown[] } | null)?.selected;
    if (Array.isArray(picked) && picked.length > 0 && q.sent_reply_id === item.id) parts.push(`${q.prompt} ${picked.join(", ")}`);
  }
  return parts.join("\n\n") || "(The person sent no words.)";
}

export function createInboxConductorWake(options: {
  store: InboxStore;
  deliver: (session: string, text: string, item: string) => Promise<LaunchDelivery>;
  /** Every session of a Conductor launch of this Inbox that is not deleted. */
  launched: () => ReadonlySet<string>;
  log?: (line: string) => void;
}): InboxConductorWake {
  const { store } = options;
  const log = options.log ?? ((line: string) => void process.stderr.write(`Inbox: ${line}\n`));
  const chains = new Set<string>();
  const retryAt = new Map<string, { at: number; wait: number }>();
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let stopped = false;

  const run = async (session: string, items: InboxMessage[]) => {
    chains.add(session);
    try {
      for (const item of items) {
        if (stopped) return;
        const now = store.message(item.id);
        if (!now || now.taken_back_at) continue;
        const result = await options.deliver(session, conductorWords(store, now), item.id).catch((error: unknown): LaunchDelivery => ({ failed: error instanceof Error ? error.message : String(error) }));
        if (result === "delivered") {
          retryAt.delete(session);
          try {
            store.recordDelivery(store.deliveryIdOf(now, session), { host: INBOX_CONDUCTOR_HOST, session });
          } catch (error) {
            log(`the Conductor wake could not record a delivery: ${error instanceof Error ? error.message : String(error)}`);
          }
          continue;
        }
        if (result === "hold" || result === "queue") return;
        const wait = Math.min((retryAt.get(session)?.wait ?? RETRY_FIRST_MS / 2) * 2, RETRY_MAX_MS);
        retryAt.set(session, { at: Date.now() + wait, wait });
        log(`the Conductor wake will try again in ${Math.round(wait / 1000)} s: ${"failed" in result ? result.failed : result.uncertain}`);
        if (!retryTimer && !stopped) {
          retryTimer = setTimeout(() => {
            retryTimer = null;
            void sweep();
          }, wait);
          (retryTimer as { unref?: () => void }).unref?.();
        }
        return;
      }
    } finally {
      chains.delete(session);
    }
  };

  const sweep = async () => {
    if (stopped) return;
    const sessions = options.launched();
    if (sessions.size === 0) return;
    const pending = store.pendingRepliesFor(new Set(sessions));
    for (const [session, items] of pending) {
      if (chains.has(session) || (retryAt.get(session)?.at ?? 0) > Date.now()) continue;
      void run(session, items);
    }
  };

  let queued = false;
  const unsubscribe = store.subscribe((line) => {
    if (line.kind !== "message" || queued) return;
    if (options.launched().size === 0) return;
    queued = true;
    setTimeout(() => {
      queued = false;
      void sweep();
    }, 0);
  });
  void sweep();

  return {
    wakes: (host, session) => host === INBOX_CONDUCTOR_HOST && typeof session === "string" && options.launched().has(session),
    status: (session) => (options.launched().has(session) ? "alive" : null),
    sweep,
    stop() {
      stopped = true;
      if (retryTimer) clearTimeout(retryTimer);
      unsubscribe();
    },
  };
}
