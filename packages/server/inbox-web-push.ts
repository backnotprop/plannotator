/**
 * The Inbox's notifications on a phone whose home-screen app is closed (#4431). What notifies, and its words, are the
 * open page's (packages/core/inbox-notice.ts): a new question in the person's queue, a new thread that asks nothing, a
 * failed turn; linked computers' too, so the one Inbox a phone subscribed to tells it of every thread once.
 *
 * An item waits `GRACE_MS` first: a thread open on any screen is marked seen within it, and then nothing rings. A
 * question's id is saved as told before it is sent, so a restart never sends it again, and one asked while this Inbox
 * was closed is still told at the next start.
 */
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { burstNotificationText, DECISION_NOTIFICATION_TAG, decisionNotificationText, inboxRowUnread, isFailedTurnNote, isNewAgentThread, NOTIFICATION_TAG, threadNotificationText } from "@plannotator/core/inbox-notice";
import { INBOX_SCRIPT_AUTHOR_NAME, inboxAgentName, inboxScriptAuthor, type decisionQueueItem, type InboxAuthor, type InboxListRow, type InboxMessage } from "@plannotator/core/inbox-types";
import { cutText } from "@plannotator/core/inbox-questions";
import { createWebPushSender, newWebPushKey, type WebPushKey, type WebPushSubscription } from "./web-push";

type QueueItem = ReturnType<typeof decisionQueueItem>;

/** Longer than a thread on screen takes to be marked seen (packages/inbox/seenOnSight.ts), a linked computer's too. */
const GRACE_MS = 4_000;
/** Finds what no record announces: a snooze that ended, a question passed up, a linked computer back, this one awake. */
const LOOK_EVERY_MS = 60_000;
/** A phone that is off this long hears nothing of it: the badge and the list say what waits. */
const TTL_SECONDS = 24 * 60 * 60;
const RETRY_AFTER_MS = [5_000, 60_000];
const DAY_MS = 24 * 60 * 60 * 1000;
/** After its question was last seen waiting: a linked computer away for less brings back nothing already told. */
const TOLD_KEPT_MS = 30 * DAY_MS;

interface Saved {
  v: 1;
  key: WebPushKey;
  phones: WebPushSubscription[];
  /** Questions the phones were told of: when each was last seen waiting (to the day), and its thread. */
  told: Record<string, { at: number; thread: string }>;
}

export interface InboxWebPushContext {
  file: string;
  /** The person's own switch for notifications. */
  enabled(): boolean;
  /** The questions waiting on the person, linked computers' too, as Decide's queue lists them. */
  queue(): Promise<readonly QueueItem[]>;
  /** The threads snoozed now, here and on linked computers. */
  snoozed(): ReadonlySet<string>;
  /** The list's rows, linked computers' too. */
  rows(): readonly InboxListRow[];
  /** Threads the list keeps in a coordinator's panel: not in the badge. */
  held(): ReadonlySet<string>;
  onPhonesChange?(): void;
  fetch?: typeof fetch;
  now?: () => number;
  graceMs?: number;
  retryAfterMs?: readonly number[];
}

export function createInboxWebPush(context: InboxWebPushContext) {
  const now = context.now ?? Date.now;
  const graceMs = context.graceMs ?? GRACE_MS;
  const saved = read(context.file);
  const sender = createWebPushSender(saved.key, { fetch: context.fetch, now });
  /** When each agent message came, for as long as it may still be seen on a screen. */
  const came = new Map<string, number>();
  const asking = new Set<string>();
  const news = new Map<string, { message: string; author: InboxAuthor; failed: boolean }>();
  const latest = new Map<string, number>();
  let looking: Promise<void> | null = null;
  let soon: ReturnType<typeof setTimeout> | null = null;
  let every: ReturnType<typeof setInterval> | null = null;
  let stopped = false;

  const save = () => {
    mkdirSync(dirname(context.file), { recursive: true, mode: 0o700 });
    const temp = `${context.file}.${process.pid}.tmp`;
    writeFileSync(temp, `${JSON.stringify(saved)}\n`, { mode: 0o600 });
    renameSync(temp, context.file);
  };

  const lookSoon = () => {
    if (stopped || soon || saved.phones.length === 0) return;
    soon = setTimeout(() => {
      soon = null;
      void look();
    }, graceMs);
    soon.unref?.();
  };

  const drop = (endpoint: string) => {
    const left = saved.phones.filter((phone) => phone.endpoint !== endpoint);
    if (left.length === saved.phones.length) return;
    saved.phones = left;
    save();
    context.onPhonesChange?.();
  };

  const deliver = async (phone: WebPushSubscription, text: string, topic: string, turn: number) => {
    for (const wait of [0, ...(context.retryAfterMs ?? RETRY_AFTER_MS)]) {
      if (wait) await new Promise((done) => setTimeout(done, wait).unref());
      if (stopped || latest.get(topic) !== turn) return;
      try {
        const status = await sender.send(phone, text, topic, TTL_SECONDS);
        if (status === 404 || status === 410) return drop(phone.endpoint);
        if (status !== 429 && status < 500) {
          if (status >= 300) process.stderr.write(`web push: refused (${status})\n`);
          return;
        }
      } catch (error) {
        // No answer in time: it may have arrived, so it is not sent again.
        if ((error as Error)?.name === "TimeoutError") return;
      }
    }
  };

  const push = (topic: string, notice: { title: string; body: string; tag: string; thread: string | null; badge: number }) => {
    const turn = (latest.get(topic) ?? 0) + 1;
    latest.set(topic, turn);
    const text = JSON.stringify({ ...notice, title: cutText(notice.title, 120), body: cutText(notice.body, 300) });
    for (const phone of saved.phones) void deliver(phone, text, topic, turn);
  };

  const lookNow = async (): Promise<void> => {
    if (stopped || saved.phones.length === 0) return;
    const at = now();
    const listed = await context.queue();
    if (stopped) return;
    const snoozed = context.snoozed();
    // A sleeping linked computer's last list still holds what was snoozed there since.
    const queue = listed.filter((item) => !snoozed.has(item.thread.id));
    const young = (message: string) => at - (came.get(message) ?? -Infinity) < graceMs;
    const messageOf = (question: string) => question.slice(0, question.indexOf("/"));

    let changed = false;
    // A snoozed thread's question is news again when the thread comes back.
    const waiting = new Set(queue.map((item) => item.id));
    for (const [id, told] of Object.entries(saved.told)) {
      if (snoozed.has(told.thread) || (!waiting.has(id) && at - told.at >= TOLD_KEPT_MS)) delete saved.told[id];
      else if (waiting.has(id) && at - told.at >= DAY_MS) told.at = at;
      else continue;
      changed = true;
    }

    const questions = queue.filter((item) => !saved.told[item.id] && !young(messageOf(item.id)));
    const threads = [...news].filter(([, item]) => !young(item.message));
    for (const item of questions) saved.told[item.id] = { at, thread: item.thread.id };
    for (const [thread] of threads) news.delete(thread);
    if (questions.length > 0 || changed) save();

    if (context.enabled() && (questions.length > 0 || threads.length > 0)) {
      const rows = new Map(context.rows().map((row) => [row.thread_id, row]));
      const seen = (message: string, thread: string) => came.has(message) && rows.get(thread)?.unseen === 0;
      const held = context.held();
      const badge = [...rows.values()].filter((row) => inboxRowUnread(row) && !snoozed.has(row.thread_id) && !held.has(row.thread_id)).length;

      const asked = questions.filter((item) => !seen(messageOf(item.id), item.thread.id));
      if (asked.length > 0) {
        const first = asked[0]!;
        push("questions", { ...decisionNotificationText(queue.length, first.command_preview), tag: DECISION_NOTIFICATION_TAG, thread: first.thread.id, badge });
      }

      // A thread that asks is the queue's to tell, or a coordinator's to answer.
      const asks = new Set(queue.map((item) => item.thread.id));
      const told = threads.filter(([thread, item]) => rows.has(thread) && !snoozed.has(thread) && !seen(item.message, thread) && (item.failed || !(asking.has(item.message) || asks.has(thread))));
      if (told.length > 0) {
        const [thread, item] = told.at(-1)!;
        const row = rows.get(thread)!;
        const text =
          told.length > 1
            ? burstNotificationText(told.map(([id]) => rows.get(id)!.project.name), { waiting: false })
            : threadNotificationText({
                project: row.project.name,
                agent: inboxScriptAuthor(item.author) ? INBOX_SCRIPT_AUTHOR_NAME : inboxAgentName(item.author),
                subject: row.subject ?? "(no subject)",
                section: row.section,
                asks: false,
                failed: item.failed,
              });
        push("threads", { ...text, tag: NOTIFICATION_TAG, thread: told.length > 1 ? null : thread, badge });
      }
    }

    for (const message of came.keys()) if (!young(message)) came.delete(message);
    for (const message of asking) if (!came.has(message)) asking.delete(message);
    if (came.size > 0) lookSoon();
  };

  /** One look at a time; one asked for meanwhile follows it. */
  const look = (): Promise<void> => {
    looking = (looking ?? Promise.resolve()).then(lookNow).catch((error) => {
      process.stderr.write(`web push: ${error instanceof Error ? error.message : "failed"}\n`);
    });
    return looking;
  };

  return {
    publicKey: sender.publicKey,
    phones: () => saved.phones.length,
    /** A page the person allowed notifications on. What waits already is not news to the first one. */
    async add(phone: WebPushSubscription): Promise<void> {
      if (saved.phones.some((held) => held.endpoint === phone.endpoint && held.keys.p256dh === phone.keys.p256dh && held.keys.auth === phone.keys.auth)) return;
      if (saved.phones.length === 0) {
        const at = now();
        for (const item of await context.queue()) saved.told[item.id] = { at, thread: item.thread.id };
      }
      saved.phones = [...saved.phones.filter((held) => held.endpoint !== phone.endpoint), phone];
      save();
      context.onPhonesChange?.();
    },
    /** One event-stream record, this Inbox's or a linked computer's, as a window's `observe` reads it. */
    observe(event: unknown): void {
      if (saved.phones.length === 0 || !event || typeof event !== "object") return;
      const { kind, first, message, question } = event as { kind?: string; first?: boolean; message?: InboxMessage; question?: { message_id?: string } };
      if (kind === "question" && question?.message_id) asking.add(question.message_id);
      else if (kind === "message" && message?.author?.kind === "agent" && first === true) {
        came.set(message.id, now());
        const failed = isFailedTurnNote(message, first);
        if (failed || isNewAgentThread(message, first, new Set())) news.set(message.thread_id, { message: message.id, author: message.author, failed });
      } else return;
      lookSoon();
    },
    look,
    start(): void {
      every = setInterval(() => void look(), LOOK_EVERY_MS);
      every.unref?.();
      lookSoon();
    },
    stop(): void {
      stopped = true;
      if (soon) clearTimeout(soon);
      if (every) clearInterval(every);
    },
  };
}

function read(file: string): Saved {
  try {
    const value = JSON.parse(readFileSync(file, "utf8")) as Saved;
    if (value?.v === 1 && value.key?.d && Array.isArray(value.phones) && value.told && typeof value.told === "object") return value;
  } catch {
    // None yet: this computer's key is made now, and saved with the first phone.
  }
  return { v: 1, key: newWebPushKey(), phones: [], told: {} };
}
