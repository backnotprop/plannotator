/**
 * What a coordinator chose for its own inbox (docs/agent-guides/inbox-coordinator.md), kept with its items
 * (coordinator-items.ts), so a restart and a change of agent leave it as it was. Pure.
 *
 * None of it loses an event: what is silenced, unfollowed or snoozed is kept and counted, and never wakes it.
 */
import { namesProject } from "@plannotator/core/inbox-project-labels";
import { COORDINATOR_ITEM_KINDS, type CoordinatorItem, type CoordinatorItemKind } from "./coordinator-items";

/** A thread hidden until something new happens in it, or until a time. */
export interface CoordinatorSnooze {
  thread: string;
  /** The last event it covers: a later one brings the thread back. */
  upto: number;
  at: number;
  until: number | null;
}

/** A thread it hears of without coordinating it. `machine`: the linked computer it is on. */
export interface CoordinatorFollow {
  thread: string;
  machine?: string;
  /** From when: what happened before is no news. */
  at: number;
}

export interface CoordinatorInboxPrefs {
  /** The gap between batches it set, in ms; null: the Inbox's own pace. */
  every: number | null;
  kinds: CoordinatorItemKind[];
  projects: string[];
  /** Threads it coordinates and does not want to hear of. */
  unfollowed: string[];
  followed: CoordinatorFollow[];
  /** Threads it coordinates and asked to follow by name: heard of although their project is silenced. */
  kept: string[];
  snoozed: CoordinatorSnooze[];
}

export const noInboxPrefs = (): CoordinatorInboxPrefs => ({ every: null, kinds: [], projects: [], unfollowed: [], followed: [], kept: [], snoozed: [] });

const texts = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string" && v.length > 0) : []);
const list = <T>(value: unknown, ok: (v: T) => boolean): T[] => (Array.isArray(value) ? (value as T[]).filter((v) => !!v && typeof v === "object" && ok(v)) : []);
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Prefs as the file holds them; what is not one is left out. */
export function inboxPrefsOf(value: unknown): CoordinatorInboxPrefs {
  const p = (value ?? {}) as Partial<CoordinatorInboxPrefs>;
  return {
    every: isNumber(p.every) && p.every > 0 ? p.every : null,
    kinds: texts(p.kinds).filter((k): k is CoordinatorItemKind => (COORDINATOR_ITEM_KINDS as readonly string[]).includes(k)),
    projects: texts(p.projects),
    unfollowed: texts(p.unfollowed),
    followed: list<CoordinatorFollow>(p.followed, (f) => typeof f.thread === "string" && isNumber(f.at) && (f.machine === undefined || typeof f.machine === "string")),
    kept: texts(p.kept),
    snoozed: list<CoordinatorSnooze>(p.snoozed, (s) => typeof s.thread === "string" && isNumber(s.upto) && isNumber(s.at) && (s.until === null || isNumber(s.until))),
  };
}

/** Nothing happened in the thread itself: an agent that stays silent does not end a snooze, nor does the end of a subagent of its own. */
const STILL: ReadonlySet<CoordinatorItemKind> = new Set(["silent", "stale", "idle", "subagent"]);

/** The snoozes that still hold: nothing came in their thread since. One whose time has come ends with the watch's own `back` event. */
export function heldSnoozes(prefs: CoordinatorInboxPrefs, items: Iterable<Pick<CoordinatorItem, "thread" | "n" | "kind">>): CoordinatorSnooze[] {
  if (prefs.snoozed.length === 0) return [];
  const newest = new Map<string, number>();
  for (const i of items) if (!STILL.has(i.kind)) newest.set(i.thread, Math.max(newest.get(i.thread) ?? 0, i.n));
  return prefs.snoozed.filter((s) => (newest.get(s.thread) ?? 0) <= s.upto);
}

/** Whether an event of this kind, project and thread is kept without waking it. A thread followed by name is heard of in a
 *  silenced project. `asleep`: the threads of `heldSnoozes`. */
export const isSilenced = (prefs: CoordinatorInboxPrefs, asleep: ReadonlySet<string>, item: Pick<CoordinatorItem, "kind" | "project" | "thread">): boolean =>
  prefs.kinds.includes(item.kind) || (item.project !== null && !prefs.kept.includes(item.thread) && !prefs.followed.some((f) => f.thread === item.thread) && prefs.projects.some((p) => namesProject(p, item.project!))) || prefs.unfollowed.includes(item.thread) || asleep.has(item.thread);
