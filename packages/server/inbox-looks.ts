/**
 * Review's reads and "All look good" (docs/agent-guides/inbox-review.md): `GET /api/inbox/looks`, `POST /api/inbox/looks`.
 *
 * Each computer answers for its own threads (`own`): the items there, and the goals of its own coordinators in the
 * person's words. The window's read (`machines=1`) joins every computer's: an item takes its goal from whichever
 * computer the coordinator lives on. An older computer lacks the mark `looks` and is never asked.
 */
import { INBOX_LOOK_CHOICES, isInboxLookState, type InboxLookItem, type InboxLookListed } from "@plannotator/core/inbox-looks";
import { isInboxId, type InboxMessage } from "@plannotator/core/inbox-types";
import { replyWords } from "@plannotator/core/inbox-folding";
import { withoutInboxActionsSection } from "@plannotator/core/inbox-actions";
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { ownLooks } from "@plannotator/shared/inbox/looks";
import type { InboxStore } from "@plannotator/shared/inbox/store";
import { FAR_READ_MAX_BYTES, readCapped } from "./inbox-far-read-cap";
import type { DecisionsPeer } from "./inbox-decisions-merged";

export const LOOKS_MARK = "looks";
const WAIT_MS = 2_000;
/** A read that asks for releases: the other computer reads them for at most eight seconds (`pullReleases`). */
const RELEASES_WAIT_MS = 10_000;

/** A coordinator's goal with the person's words it came from, for the items of its threads. */
export interface LookGoal {
  coordinator: string;
  key: string;
  name: string;
  threads: string[];
  asked: { text: string; at: string; message_id: string; thread_id: string } | null;
}

export interface OwnLooks {
  items: InboxLookItem[];
  goals: LookGoal[];
  /** What this computer's coordinators chose for the person's Review list. Absent: an older computer's. */
  listed?: (InboxLookListed & { coordinator: string })[];
  /** With `releases=1`: the release each merged pull request of an item's thread is in (a tag, "next", or null: unknown), by thread. */
  releases?: Record<string, (string | null)[]>;
}

const wordsOf = (message: InboxMessage) => (message.own_words ?? replyWords(withoutInboxActionsSection(message.body))).trim();

/** This computer's part: every thread here but a side thread and a coordinator's own chat (it repeats its agents' pictures), and its live coordinators' goals with threads. */
export function ownLooksRead(store: InboxStore, coordinators: readonly InboxCoordinator[], undoMs: number): OwnLooks {
  const goals = coordinators.flatMap((c) => c.ended_at ? [] : (c.asks ?? []).flatMap((ask): LookGoal[] => {
    if (!ask.threads?.length) return [];
    const message = store.message(ask.message_id);
    const text = message?.author.kind === "person" ? wordsOf(message) : "";
    return [{ coordinator: c.id, key: ask.key, name: ask.name, threads: ask.threads, asked: text ? { text, at: message!.created_at, message_id: message!.id, thread_id: message!.thread_id } : null }];
  }));
  const chats = new Set(coordinators.map((c) => c.thread_id));
  return { items: ownLooks(store, store.threadIds().filter((id) => !chats.has(id) && !store.ghostParentOf(id)), undoMs), goals, listed: coordinators.flatMap((c) => {
    if (c.ended_at || !c.review) return [];
    // A choice about a thread it let go counts no more.
    const held = new Set(c.managed.flatMap((m) => (m.released_at ? [] : [m.thread_id])));
    return c.review.filter((r) => held.has(r.item.slice(0, r.item.indexOf("/")))).map((r) => ({ ...r, coordinator: c.id }));
  }) };
}

const isObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/** A far computer's answer, picked by shape: what does not read as an item or a goal is left out. */
export function farLooksOf(machine: string, body: unknown): OwnLooks {
  const list = (key: string) => (isObject(body) && Array.isArray(body[key]) ? (body[key] as unknown[]) : []);
  const items = list("items").flatMap((entry) => {
    const i = entry as InboxLookItem;
    const ok = isObject(entry) && isInboxId("msg", i.id) && typeof i.key === "string" && isInboxLookState(i.state) && typeof i.title === "string" && Number.isFinite(Date.parse(i.at))
      && Array.isArray(i.views) && Array.isArray(i.earlier) && Array.isArray(i.pulls) && isObject(i.thread) && isInboxId("msg", i.thread.id) && isObject(i.thread.project) && isObject(i.agent);
    return ok ? [{ ...i, list: null, machine }] : [];
  });
  const goals = list("goals").filter((g): g is LookGoal => isObject(g) && typeof g.coordinator === "string" && typeof g.key === "string" && typeof g.name === "string"
    && Array.isArray(g.threads) && (g.asked === null || (isObject(g.asked) && typeof g.asked.text === "string")));
  const listed = list("listed").filter((r): r is InboxLookListed & { coordinator: string } => isObject(r) && typeof r.coordinator === "string" && typeof r.item === "string"
    && (INBOX_LOOK_CHOICES as readonly unknown[]).includes(r.choice) && typeof r.why === "string" && typeof r.at === "string");
  const releases = isObject(body) && isObject(body.releases)
    ? Object.fromEntries(Object.entries(body.releases).filter((r): r is [string, (string | null)[]] => Array.isArray(r[1]) && r[1].every((v) => v === null || typeof v === "string")))
    : undefined;
  return { items, goals, listed, ...(releases ? { releases } : {}) };
}

/** The newest goal a thread works on gives an item its words, and its name when the agent gave none. */
function joined(item: InboxLookItem, goals: ReadonlyMap<string, LookGoal>): InboxLookItem {
  const goal = goals.get(item.thread.id);
  if (!goal) return item;
  return {
    ...item,
    title: item.key === `${item.thread.id}/` && !item.named ? goal.name : item.title,
    asked: item.asked ?? (goal.asked && { ...goal.asked, sent_back: false }),
    goal: { coordinator: goal.coordinator, key: goal.key, name: goal.name },
  };
}

const ORDER: Record<InboxLookItem["state"], number> = { waiting: 0, finished: 1, picked: 2, sent_back: 3, good: 4 };

/**
 * One list of every computer's. `of`: whose choices count (null: the newest of anyone's). `only`: the threads a coordinator holds (null: all). Waiting ones oldest first, the rest
 * newest first; what they said is good is left out unless `good`.
 */
export function joinLooks(parts: readonly OwnLooks[], only: ReadonlySet<string> | null, good: boolean, of: string | null = null): InboxLookItem[] {
  const goals = new Map<string, LookGoal>();
  for (const part of parts) for (const goal of part.goals) for (const thread of goal.threads) goals.set(thread, goal);
  const listed = new Map<string, { version: string; choice: NonNullable<InboxLookItem["list"]> }>();
  // Left out is said of the version it was said about: a newer one may be worth their eyes.
  const choiceOn = (i: InboxLookItem) => {
    const c = listed.get(i.key);
    return c && (c.choice.choice === "show" || c.version === i.id) ? c.choice : null;
  };
  for (const { item, version, coordinator, choice, why, at, holds } of parts.flatMap((part) => part.listed ?? [])) {
    if ((!of || of === coordinator) && !(listed.get(item) && listed.get(item)!.choice.at > at)) listed.set(item, { version, choice: { coordinator, choice, why, at, ...(holds === true ? { holds } : {}) } });
  }
  const seen = new Set<string>();
  return parts.flatMap((part) => part.items)
    .filter((i) => (!only || only.has(i.thread.id)) && (good || i.state !== "good") && !seen.has(i.id) && !!seen.add(i.id))
    .map((i) => ({ ...joined(i, goals), list: choiceOn(i) }))
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.state === "waiting" ? 1 : -1) * a.at.localeCompare(b.at));
}

/** Each linked computer's part, asked now; `away`: those that did not answer. */
export async function readFarLooks(peers: Iterable<DecisionsPeer>, releases = false, waitMs = releases ? RELEASES_WAIT_MS : WAIT_MS): Promise<{ parts: OwnLooks[]; away: string[] }> {
  const away: string[] = [];
  const parts = await Promise.all([...peers].filter((peer) => peer.list?.marks.includes(LOOKS_MARK)).map(async (peer) => {
    try {
      if (peer.state !== "online") throw new Error("away");
      const response = await peer.request("looks", releases ? "?releases=1" : "", { method: "GET", headers: {}, timeoutMs: waitMs, signal: AbortSignal.timeout(waitMs) });
      const text = response.ok ? await readCapped(response, FAR_READ_MAX_BYTES) : null;
      if (text === null) throw new Error("no answer");
      return farLooksOf(peer.id, JSON.parse(text));
    } catch {
      away.push(peer.id);
      return { items: [], goals: [] };
    }
  }));
  return { parts, away };
}

/** "All look good": each of these that can be, in one go. One that would merge something is never said good in bulk. */
export function allLookGood(store: InboxStore, ids: readonly unknown[], undoMs: number): { done: string[]; skipped: string[] } {
  const done: string[] = [];
  const skipped: string[] = [];
  for (const id of new Set(ids)) {
    if (typeof id !== "string") continue;
    const threadId = store.message(id)?.thread_id;
    const item = threadId ? ownLooks(store, [threadId], undoMs).find((i) => i.id === id) : undefined;
    if (item?.state === "finished" && !item.ships) {
      store.markLook(id, true);
      done.push(id);
    } else skipped.push(id);
  }
  return { done, skipped };
}
