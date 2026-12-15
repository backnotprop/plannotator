/**
 * A coordinator's Review list (docs/agent-guides/inbox-review.md): which items the person should look at, which it left
 * out, and why. Kept on its record, so it outlives the coordinator's context.
 */
import { INBOX_LOOK_CHOICES, type InboxLookItem, type InboxLookListed } from "@plannotator/core/inbox-looks";
import { COORDINATOR_CAPS, cleanLine } from "./coordinator-fields";

/** `plannotator inbox coordinator review <op> <id>… --why`: on the list, left out on purpose, or the choice taken back. */
export const COORDINATOR_REVIEW_OPS = ["add", "leave", "remove"] as const;

/** The most choices kept; the oldest fall off. */
export const COORDINATOR_REVIEW_MAX = 500;

/** What does not read as a choice is left out without losing the rest of the record. The last choice on an item counts. */
export function coordinatorReviewOf(value: unknown): InboxLookListed[] {
  if (!Array.isArray(value)) return [];
  const out = new Map<string, InboxLookListed>();
  for (const entry of value) {
    if (!entry || typeof entry !== "object") continue;
    const why = cleanLine(entry.why, COORDINATOR_CAPS.why);
    if (typeof entry.item !== "string" || !/^msg_\w+\//.test(entry.item) || !INBOX_LOOK_CHOICES.includes(entry.choice) || !why || !Number.isFinite(Date.parse(entry.at))) continue;
    out.delete(entry.item);
    out.set(entry.item, { item: entry.item, choice: entry.choice, why, at: entry.at, ...(entry.choice === "show" && entry.holds === true ? { holds: true as const } : {}) });
  }
  return [...out.values()].slice(-COORDINATOR_REVIEW_MAX);
}

const merged = (item: InboxLookItem): boolean => item.pulls.some((p) => p.state === "merged") && item.pulls.every((p) => p.state === "merged" || p.state === "closed");

/**
 * Merged, and the person never saw it, did not pick it, and nobody chose about it: it would go out without them knowing.
 * One on an older linked computer, which cannot say whether it was seen, is named too.
 */
export const lookUnchosen = (item: InboxLookItem): boolean => !item.list && !item.seen_at && item.state !== "picked" && item.state !== "good" && merged(item);
