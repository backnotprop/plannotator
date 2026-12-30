/**
 * What a coordinator chooses for its own inbox (docs/agent-guides/inbox-coordinator.md; the rules are
 * packages/shared/inbox/coordinator-inbox-prefs.ts): `inbox every`, `silence`, `unsilence`, `snooze`, `settings` and
 * `brief`, and `follow` / `unfollow`. Through the commands' route, after its guards. Nothing here loses an event: what
 * it does not want to hear of is kept and counted, and wakes it no more.
 */
import { namesProject } from "@plannotator/core/inbox-project-labels";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { heldSnoozes, type CoordinatorInboxPrefs } from "@plannotator/shared/inbox/coordinator-inbox-prefs";
import { COORDINATOR_ITEM_KINDS, itemName, type CoordinatorItem, type CoordinatorItemFilter, type CoordinatorItemKind } from "@plannotator/shared/inbox/coordinator-items";
import { isItemKind, itemCounts, itemFilterFlags } from "@plannotator/shared/inbox/coordinator-item-words";
import { COORDINATOR_BATCH_FULL_GAP_MS, COORDINATOR_BATCH_GAP_MS } from "@plannotator/shared/inbox/coordinator-batch";
import { coordinatorDuration, coordinatorDurationWords, coordinatorLocalTime, quoted } from "@plannotator/shared/inbox/coordinator-watch-words";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { CoordinatorItemStore } from "./inbox-coordinator-items";

const COMMAND = "plannotator inbox coordinator";
export const COORDINATOR_INBOX_OPS = ["every", "silence", "unsilence", "snooze", "unsnooze", "settings", "brief"] as const;
export type CoordinatorInboxOp = (typeof COORDINATOR_INBOX_OPS)[number];
export const isCoordinatorInboxOp = (value: unknown): value is CoordinatorInboxOp => (COORDINATOR_INBOX_OPS as readonly unknown[]).includes(value);

export const COORDINATOR_EVERY_SOONEST_MS = 60_000;
export const COORDINATOR_EVERY_LONGEST_MS = 2 * 60 * 60_000;
const COORDINATOR_FOLLOW_MAX = 50;
/** The most threads one subagent is given: what it still reads line by line. */
const BRIEF_PART = 400;

type Answer = { text: string; json: Record<string, unknown> };
const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });
const n = (value: number) => value.toLocaleString("en-US");
const threadsOf = (count: number) => `${n(count)} ${count === 1 ? "thread" : "threads"}`;

/** What it chose, in lines: what the Inbox does by itself is said too, so it needs no other place to look. */
export function inboxSettingsText(prefs: CoordinatorInboxPrefs, snoozed: number): string {
  return [
    prefs.every === null
      ? `Batches: at most every ${coordinatorDurationWords(COORDINATOR_BATCH_GAP_MS)}, every ${coordinatorDurationWords(COORDINATOR_BATCH_FULL_GAP_MS)} while they come full (the Inbox's own pace).`
      : `Batches: at most every ${coordinatorDurationWords(prefs.every)}, as you set. The Inbox's own pace: ${COMMAND} inbox every auto.`,
    `Silenced: ${[...prefs.kinds.map((k) => `kind ${k}`), ...prefs.projects.map((p) => `project ${quoted(p, 80)}`)].join(", ") || "nothing"}.${prefs.projects.length && prefs.kept.length ? ` Still heard of there: ${prefs.kept.join(", ")}.` : ""}`,
    `Unfollowed: ${prefs.unfollowed.length ? threadsOf(prefs.unfollowed.length) : "none"}. Snoozed: ${snoozed ? threadsOf(snoozed) : "none"}. Followed, not yours: ${prefs.followed.length ? prefs.followed.map((f) => f.thread).join(", ") : "none"}.`,
  ].join("\n");
}

export interface CoordinatorChoiceAsk {
  op?: string;
  every?: string;
  kinds?: string[];
  project?: string;
  threads?: string[];
  in?: string;
  at?: string;
  all?: boolean;
  after?: string;
  until?: string;
}

/** `filter` and `leads`: what a `brief` is about, one event a thread, in the order it is read. `upto`: the last event of a thread its coordinator knows of. */
export function inboxChoice(items: CoordinatorItemStore, c: InboxCoordinator, ask: CoordinatorChoiceAsk, more: { filter: CoordinatorItemFilter; leads: () => CoordinatorItem[]; upto: (thread: string) => number; session: string | null; now: number }): Answer {
  const prefs = items.prefs(c.id);
  const save = (next: Partial<CoordinatorInboxPrefs>) => items.setPrefs(c.id, { ...prefs, ...next });
  if (ask.op === "every") {
    const every = ask.every === "auto" ? null : coordinatorDuration(ask.every);
    if (every === null && ask.every !== "auto") throw bad("every", "a duration such as 15m, or auto for the Inbox's own pace.");
    if (every !== null && (every < COORDINATOR_EVERY_SOONEST_MS || every > COORDINATOR_EVERY_LONGEST_MS)) throw bad("every", `from ${coordinatorDurationWords(COORDINATOR_EVERY_SOONEST_MS)} to ${coordinatorDurationWords(COORDINATOR_EVERY_LONGEST_MS)}.`);
    save({ every });
    return {
      text: every === null ? `Batches come at the Inbox's own pace again: at most every ${coordinatorDurationWords(COORDINATOR_BATCH_GAP_MS)}, every ${coordinatorDurationWords(COORDINATOR_BATCH_FULL_GAP_MS)} while they come full.` : `Batches come at most every ${coordinatorDurationWords(every)} now. An agent that can't go on still comes sooner.`,
      json: { every_ms: every },
    };
  }
  if (ask.op === "silence" || ask.op === "unsilence") {
    const { kinds = [], project } = ask;
    const wrong = kinds.find((k) => !isItemKind(k));
    if (wrong !== undefined) throw bad("kind", `${wrong}: one of ${COORDINATOR_ITEM_KINDS.join(", ")}.`);
    if (kinds.length === 0 && !project) throw bad("kind", `--kind <kind>[,<kind>] or --project <name>. For one thread: ${COMMAND} unfollow <thread>.`);
    const same = (p: string) => project !== undefined && namesProject(p, project);
    const next =
      ask.op === "silence"
        ? { kinds: [...new Set([...prefs.kinds, ...(kinds as CoordinatorItemKind[])])], projects: !project || prefs.projects.some(same) ? prefs.projects : [...prefs.projects, project] }
        : { kinds: prefs.kinds.filter((k) => !kinds.includes(k)), projects: prefs.projects.filter((p) => !same(p)) };
    save(next);
    const what = [...kinds.map((k) => `kind ${k}`), ...(project ? [`project ${quoted(project, 80)}`] : [])].join(", ");
    return { text: ask.op === "silence" ? `Silenced ${what}: still kept in your inbox and counted, and never wakes you.` : `You hear of ${what} again.`, json: next };
  }
  if (ask.op === "snooze" || ask.op === "unsnooze") {
    const threads = ask.threads ?? [];
    if (threads.length === 0 && !(ask.op === "unsnooze" && ask.all)) throw bad("threads", "one or more threads.");
    const all = items.find(c.id);
    const held = heldSnoozes(prefs, all);
    if (ask.op === "unsnooze") {
      const snoozed = ask.all ? [] : held.filter((s) => !threads.includes(s.thread));
      save({ snoozed });
      return { text: `Back in your inbox: ${threadsOf(held.length - snoozed.length)}.`, json: { unsnoozed: held.length - snoozed.length } };
    }
    if (ask.in !== undefined && ask.at !== undefined) throw bad("in", "--in <dur> or --at <time>, one of them, or neither: then until something new happens.");
    let until: number | null = null;
    if (ask.in !== undefined) {
      const ms = coordinatorDuration(ask.in);
      if (ms === null) throw bad("in", "a duration such as 45m, 3h or 2d.");
      until = more.now + ms;
    } else if (ask.at !== undefined) {
      const at = ask.at.trim();
      until = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(at) ? `${at}T00:00` : at);
      if (!Number.isFinite(until)) throw bad("at", "a time such as 2026-12-04T09:00.");
      if (until <= more.now) throw bad("at", "that time has passed.");
    }
    const follows = new Set(prefs.followed.map((f) => f.thread));
    const unknown = threads.find((id) => !follows.has(id) && !c.managed.some((m) => m.thread_id === id && isLiveEntry(m)));
    if (unknown) throw new InboxError("thread_not_managed", `${unknown} is not on your list of threads. Your threads: ${COMMAND} list.`);
    const made = threads.map((thread) => ({ thread, upto: more.upto(thread), at: more.now, until }));
    const snoozed = [...held.filter((s) => !threads.includes(s.thread)), ...made];
    save({ snoozed });
    const asleep = new Set(heldSnoozes({ ...prefs, snoozed }, all).map((s) => s.thread));
    const stays = threads.filter((id) => !asleep.has(id)).length;
    const gone = threads.length - stays;
    return {
      text: `${gone ? `Snoozed ${threadsOf(gone)} until something new happens there${until === null ? "" : `, or ${coordinatorLocalTime(new Date(until).toISOString())}`}. See them: ${COMMAND} inbox --state snoozed` : "Nothing snoozed."}${stays ? ` ${threadsOf(stays)} ${stays === 1 ? "has" : "have"} something newer than you were shown and ${stays === 1 ? "stays" : "stay"}: ${COMMAND} inbox --state new` : ""}`,
      json: { snoozed: gone, left: stays, until: until === null ? null : new Date(until).toISOString() },
    };
  }
  if (ask.op === "brief") {
    const leads = more.leads();
    if (leads.length === 0) throw bad("filter", `nothing in your inbox matches. See what is: ${COMMAND} inbox.`);
    const session = more.session ? ` --session ${more.session}` : "";
    const run = (command: string) => `  ${COMMAND} ${command}${session}`;
    const part = (after: string | undefined, until: string | undefined) => `${itemFilterFlags(more.filter)}${after ? ` --after ${after}` : ""}${until ? ` --until ${until}` : ""}`;
    if (leads.length > BRIEF_PART) {
      // Fixed by its first and last thread, so what comes in meanwhile moves no one's part.
      const parts = Math.ceil(leads.length / BRIEF_PART);
      const ends = Array.from({ length: parts }, (_, i) => itemName(leads[Math.ceil(((i + 1) * leads.length) / parts) - 1]!.n));
      return {
        text: [
          `${threadsOf(leads.length)} are too many for one subagent: past a few hundred it stops reading and searches for words. Start ${parts} subagents at once. Give each one of these lines as its whole task:`,
          ...ends.map((until, i) => `Run this and do what it prints: ${COMMAND} inbox brief${part(i === 0 ? ask.after : ends[i - 1], until)}${session}`),
        ].join("\n"),
        json: { threads: leads.length, parts },
      };
    }
    return {
      text: [
        "Read through part of a coordinator's inbox for it. It sees only your answer, so nothing you find is known unless you write it there.",
        `Your part: ${threadsOf(leads.length)} (${itemCounts(leads)}), one line each. Start here, and go on with the command in the last line until there is none:`,
        run(`inbox${part(ask.after, ask.until)} --long`),
        "Read all of them, every line to its end. Do not search by words instead: a problem can be told in any words, and a thread can say \"All done\" and still name a problem in \"Says\" or \"Before that\". When a line is not enough, open that thread by the id the line starts with:",
        run("show <id>"),
        "Only read. Answer no question, write to no agent, and mark nothing handled: the coordinator does that.",
        "Answer in at most 12 lines, with ids: first what is dangerous or stands still, then what the coordinator must decide, then what only the person can. End with the ids it must keep, so it can mark the rest handled, and with how many threads you read of how many.",
      ].join("\n"),
      json: { threads: leads.length },
    };
  }
  return { text: inboxSettingsText(prefs, heldSnoozes(prefs, items.find(c.id)).length), json: { ...prefs } };
}

export interface CoordinatorFollowDeps {
  items: CoordinatorItemStore;
  /** The computer a thread is on: null for this one; undefined when there is no such thread. */
  where: (threadId: string) => { machine: string | null; name: string | null } | undefined;
  now: () => number;
}

/** `follow` and `unfollow`: hear of a thread, or stop. Following one that is not its own gives it no say over it. */
export const coordinatorFollow = (deps: CoordinatorFollowDeps) => (ask: { verb: string; threads?: string[] }, c: InboxCoordinator): Answer => {
  const threads = ask.threads ?? [];
  if (threads.length === 0) throw bad("threads", "one or more threads.");
  const prefs = deps.items.prefs(c.id);
  const mine = new Set(c.managed.filter(isLiveEntry).map((m) => m.thread_id));
  const follows = new Set(prefs.followed.map((f) => f.thread));
  if (ask.verb === "unfollow") {
    const unknown = threads.find((id) => !mine.has(id) && !follows.has(id));
    if (unknown) throw new InboxError("thread_not_managed", `${unknown} is not a thread you coordinate or follow.`);
    deps.items.setPrefs(c.id, { ...prefs, followed: prefs.followed.filter((f) => !threads.includes(f.thread)), kept: prefs.kept.filter((id) => mine.has(id) && !threads.includes(id)), unfollowed: [...new Set([...prefs.unfollowed.filter((id) => mine.has(id)), ...threads.filter((id) => mine.has(id))])] });
    return { text: `You no longer hear of ${threadsOf(threads.length)}. ${threads.some((id) => mine.has(id)) ? `What you coordinate stays yours, and what happens there is still kept: ${COMMAND} inbox --state unfollowed` : "Nothing more is kept of it."}`, json: { unfollowed: threads } };
  }
  const far = threads.filter((id) => !mine.has(id) && !follows.has(id));
  const found = far.map((id) => {
    if (id === c.thread_id) throw bad("threads", `${id} is your own chat.`);
    const where = deps.where(id);
    if (!where) throw new InboxError("thread_not_found", `${id} is not a thread on this computer or on a linked one that is known now.`);
    return { thread: id, at: deps.now(), ...(where.machine ? { machine: where.machine } : {}) };
  });
  if (prefs.followed.length + found.length > COORDINATOR_FOLLOW_MAX) throw bad("threads", `you can follow ${COORDINATOR_FOLLOW_MAX} threads that are not yours.`);
  deps.items.setPrefs(c.id, { ...prefs, followed: [...prefs.followed, ...found], kept: [...new Set([...prefs.kept, ...threads].filter((id) => mine.has(id)))], unfollowed: prefs.unfollowed.filter((id) => mine.has(id) && !threads.includes(id)) });
  return {
    text: `You hear of ${threadsOf(threads.length)} in your batches from now on.${found.length ? ` Not yours, so you can read there but not write: ${found.map((f) => f.thread).join(", ")}.` : ""}`,
    json: { followed: threads },
  };
};
