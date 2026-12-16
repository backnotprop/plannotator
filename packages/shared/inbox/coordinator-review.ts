/**
 * A coordinator's Review list (docs/agent-guides/inbox-review.md): which items the person should look at, which it left
 * out, and why. Kept on its record, so it outlives the coordinator's context.
 */
import { INBOX_LOOK_CHOICES, type InboxLookItem, type InboxLookListed } from "@plannotator/core/inbox-looks";
import { COORDINATOR_CAPS, cleanLine } from "./coordinator-fields";

/** `plannotator inbox coordinator review <op> <id>… --why`: on the list, left out on purpose, or the choice taken back. */
export const COORDINATOR_REVIEW_OPS = ["add", "leave", "remove"] as const;

/** The most choices kept: they travel with the record on every read. */
export const COORDINATOR_REVIEW_MAX = 200;

/**
 * Within the cap: choices about threads it let go fall off first (`has`: it holds the thread), then what was left out,
 * then what is on the list, the oldest first; what waits for a yes last. The choices made just now (`at`) always stay.
 */
export function boundedReview(review: readonly InboxLookListed[], now: string | null = null, has: (threadId: string) => boolean = () => true): InboxLookListed[] {
  const over = review.length - COORDINATOR_REVIEW_MAX;
  if (over <= 0) return [...review];
  const weight = (r: InboxLookListed) => (r.at === now ? 4 : !has(r.item.slice(0, r.item.indexOf("/"))) ? 0 : r.choice === "leave" ? 1 : r.holds ? 3 : 2);
  const off = new Set([...review].sort((a, b) => weight(a) - weight(b) || a.at.localeCompare(b.at)).slice(0, over));
  return review.filter((r) => !off.has(r));
}

/** What does not read as a choice is left out without losing the rest of the record. The last choice on a version counts. */
export function coordinatorReviewOf(value: unknown): InboxLookListed[] {
  if (!Array.isArray(value)) return [];
  const out = new Map<string, InboxLookListed>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const why = cleanLine(entry.why, COORDINATOR_CAPS.why);
    if (typeof entry.item !== "string" || typeof entry.version !== "string" || !/^msg_\w+\//.test(entry.item) || !INBOX_LOOK_CHOICES.includes(entry.choice) || !why || !Number.isFinite(Date.parse(entry.at))) continue;
    out.delete(entry.version);
    out.set(entry.version, { item: entry.item, version: entry.version, choice: entry.choice, why, at: entry.at, ...(entry.choice === "show" && entry.holds === true ? { holds: true as const } : {}) });
  }
  return boundedReview([...out.values()]);
}

const merged = (item: InboxLookItem): boolean => item.pulls.some((p) => p.state === "merged") && item.pulls.every((p) => p.state === "merged" || p.state === "closed");

/**
 * Merged, and the person never saw it, did not pick it, and nobody chose about it: it would go out without them knowing.
 * One on an older linked computer, which cannot say whether it was seen, is named too.
 */
export const lookUnchosen = (item: InboxLookItem): boolean => !item.list && !item.seen_at && item.state !== "picked" && item.state !== "good" && merged(item);

/**
 * Where a thread's merged pull requests are: a tag once every one is in a release (the newest of them), "next" while one
 * is not, null when that is not known of one. `releases`: by `pullReleases`, the merged ones alone.
 */
export function lookRelease(releases: readonly (string | null)[] | undefined): string | null {
  if (!releases?.length || releases.includes(null)) return null;
  return releases.includes("next") ? "next" : [...releases].sort((a, b) => a!.localeCompare(b!, "en", { numeric: true })).at(-1)!;
}

/**
 * Finds the item a choice is about among these: the one with the version it was said about, else the one that took that
 * version's place, its next version in the thread (message ids are in time order).
 */
export function reviewHomes(items: readonly InboxLookItem[]): (choice: InboxLookListed) => InboxLookItem | undefined {
  const inThread = new Map<string, InboxLookItem[]>();
  for (const i of items) inThread.set(i.thread.id, [...(inThread.get(i.thread.id) ?? []), i]);
  return (choice) => {
    const next = (i: InboxLookItem) => [i.id, ...i.earlier.map((e) => e.id)].filter((id) => id >= choice.version).sort()[0];
    return (inThread.get(choice.item.slice(0, choice.item.indexOf("/"))) ?? []).filter(next).sort((x, y) => (next(x)! < next(y)! ? -1 : 1))[0];
  };
}

/** What the person wrote on finished things made since then, newest first, praise included: its reader tells what is a correction. */
export function lookWords(items: readonly InboxLookItem[], since: string): { id: string; title: string; text: string; at: string }[] {
  const once = new Map<string, { id: string; title: string; text: string; at: string }>();
  for (const item of items) {
    for (const v of [{ id: item.id, at: item.at, said: item.said ?? null }, ...item.earlier]) {
      if (v.said && v.at >= since) once.set(v.id, { id: v.id, title: item.title, text: v.said, at: v.at });
    }
  }
  return [...once.values()].sort((a, b) => b.at.localeCompare(a.at));
}
