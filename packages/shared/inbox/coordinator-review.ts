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

/** Within the cap: what was left out falls off first, then what is on the list, the oldest first; what waits for a yes last. */
export function boundedReview(review: readonly InboxLookListed[]): InboxLookListed[] {
  const over = review.length - COORDINATOR_REVIEW_MAX;
  if (over <= 0) return [...review];
  const weight = (r: InboxLookListed) => (r.choice === "leave" ? 0 : r.holds ? 2 : 1);
  const off = new Set([...review].sort((a, b) => weight(a) - weight(b) || a.at.localeCompare(b.at)).slice(0, over));
  return review.filter((r) => !off.has(r));
}

/** What does not read as a choice is left out without losing the rest of the record. The last choice on an item counts. */
export function coordinatorReviewOf(value: unknown): InboxLookListed[] {
  if (!Array.isArray(value)) return [];
  const out = new Map<string, InboxLookListed>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const why = cleanLine(entry.why, COORDINATOR_CAPS.why);
    if (typeof entry.item !== "string" || typeof entry.version !== "string" || !/^msg_\w+\//.test(entry.item) || !INBOX_LOOK_CHOICES.includes(entry.choice) || !why || !Number.isFinite(Date.parse(entry.at))) continue;
    out.delete(entry.item);
    out.set(entry.item, { item: entry.item, version: entry.version, choice: entry.choice, why, at: entry.at, ...(entry.choice === "show" && entry.holds === true ? { holds: true as const } : {}) });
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
