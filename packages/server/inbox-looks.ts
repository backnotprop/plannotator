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
/** `looks?releases=<thread ids>`: a linked computer reads for at most six seconds, and is waited for a little longer. */
export const FAR_RELEASES_READ_MS = 6_000;
const RELEASES_WAIT_MS = 9_000;
/** The most threads asked about at once: their ids are in the address. */
export const RELEASES_MAX_THREADS = 200;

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
  const listed = list("listed").filter((r): r is InboxLookListed & { coordinator: string } => isObject(r) && typeof r.coordinator === "string" && typeof r.item === "string" && typeof r.version === "string"
    && (INBOX_LOOK_CHOICES as readonly unknown[]).includes(r.choice) && typeof r.why === "string" && typeof r.at === "string");
  return { items, goals, listed };
}

/** The newest goal a thread works on gives an item its words, and its name when the agent gave none. */
function joined(item: InboxLookItem, goals: ReadonlyMap<string, LookGoal>): InboxLookItem {
  const goal = goals.get(item.thread.id);
  if (!goal) return item;
  return {
    ...item,
    title: item.key === `${item.thread.id}/` ? goal.name : item.title,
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
  const all = parts.flatMap((part) => part.items);
  const inThread = new Map<string, InboxLookItem[]>();
  for (const i of all) inThread.set(i.thread.id, [...(inThread.get(i.thread.id) ?? []), i]);
  /** The item with the version a choice was said about, else the one that took its place: ids are in time order. */
  const homeOf = (r: InboxLookListed): InboxLookItem | undefined => {
    const next = (i: InboxLookItem) => [i.id, ...i.earlier.map((e) => e.id)].filter((id) => id >= r.version).sort()[0];
    return (inThread.get(r.item.slice(0, r.item.indexOf("/"))) ?? []).filter(next).sort((x, y) => (next(x)! < next(y)! ? -1 : 1))[0];
  };
  const listed = new Map<string, NonNullable<InboxLookItem["list"]>>();
  for (const r of parts.flatMap((part) => part.listed ?? [])) {
    const home = !of || of === r.coordinator ? homeOf(r) : undefined;
    // Left out is said of that version only: a newer one may be worth their eyes.
    if (!home || (r.choice === "leave" && r.version !== home.id)) continue;
    const { item, coordinator, choice, why, at, holds } = r;
    if (!(listed.get(home.id) && listed.get(home.id)!.at > at)) listed.set(home.id, { coordinator, choice, why, at, item, ...(holds === true ? { holds } : {}) });
  }
  const seen = new Set<string>();
  return all
    .filter((i) => (!only || only.has(i.thread.id)) && (good || i.state !== "good") && !seen.has(i.id) && !!seen.add(i.id))
    .map((i) => ({ ...joined(i, goals), list: listed.get(i.id) ?? null }))
    .sort((a, b) => ORDER[a.state] - ORDER[b.state] || (a.state === "waiting" ? 1 : -1) * a.at.localeCompare(b.at));
}

/** Each linked computer's part, asked now; `away`: those that did not answer. */
export async function readFarLooks(peers: Iterable<DecisionsPeer>, waitMs = WAIT_MS): Promise<{ parts: OwnLooks[]; away: string[] }> {
  const away: string[] = [];
  const parts = await Promise.all([...peers].filter((peer) => peer.list?.marks.includes(LOOKS_MARK)).map(async (peer) => {
    try {
      if (peer.state !== "online") throw new Error("away");
      const response = await peer.request("looks", "", { method: "GET", headers: {}, timeoutMs: waitMs, signal: AbortSignal.timeout(waitMs) });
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

/** The release each merged pull request of these threads is in (a tag, "next", or null: unknown), from the computers that hold them. One that does not answer is left out: its items stand, their release unknown. */
export async function readFarReleases(peers: Iterable<DecisionsPeer>, threads: ReadonlyMap<string, readonly string[]>): Promise<Record<string, (string | null)[]>> {
  const parts = await Promise.all([...peers].filter((peer) => peer.state === "online" && threads.get(peer.id)?.length).map(async (peer) => {
    try {
      const ids = threads.get(peer.id)!.slice(0, RELEASES_MAX_THREADS);
      const response = await peer.request("looks", `?releases=${ids.join(",")}`, { method: "GET", headers: {}, timeoutMs: RELEASES_WAIT_MS, signal: AbortSignal.timeout(RELEASES_WAIT_MS) });
      const text = response.ok ? await readCapped(response, FAR_READ_MAX_BYTES) : null;
      const releases: unknown = text === null ? null : JSON.parse(text).releases;
      return isObject(releases) ? Object.entries(releases).filter((r): r is [string, (string | null)[]] => ids.includes(r[0]) && Array.isArray(r[1]) && r[1].every((v) => v === null || typeof v === "string")) : [];
    } catch {
      return [];
    }
  }));
  return Object.fromEntries(parts.flat());
}
