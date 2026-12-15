/**
 * `plannotator inbox coordinator inbox` (docs/agent-guides/inbox-coordinator.md): a coordinator reads its own inbox in
 * pages and marks items handled, through the commands' route (inbox-coordinator-agent.ts, after its guards).
 *
 * - Reading prints the counts of what the filter matches, then 20 items, and marks those seen.
 * - `handled` takes item ids, a filter, or `all`. By filter it leaves out what came in after the coordinator last read its
 *   inbox or was sent a note: it cannot mean what it does not know of.
 * - Every command that takes a thread or a question takes an item's id for it (`threadOfItem`, `questionOfItem`).
 */
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { COORDINATOR_ITEM_KINDS, COORDINATOR_ITEM_STATES, itemName, itemNumber, type CoordinatorItem, type CoordinatorItemFilter } from "@plannotator/shared/inbox/coordinator-items";
import { afterItem, COORDINATOR_ITEM_PAGE, inItemOrder, isItemKind, itemCounts, itemFilterFlags, itemLine, type ItemWaits } from "@plannotator/shared/inbox/coordinator-item-words";
import { ageWords } from "@plannotator/shared/inbox/coordinator-view";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { CoordinatorItemStore } from "./inbox-coordinator-items";

const COMMAND = "plannotator inbox coordinator inbox";
const STATES = [...COORDINATOR_ITEM_STATES, "open"] as const;
const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });
const n = (value: number) => value.toLocaleString("en-US");

export interface CoordinatorInboxAsk {
  state?: string;
  kind?: string;
  project?: string;
  thread?: string;
  text?: string;
  after?: string;
  items?: string[];
  handled?: boolean;
  all?: boolean;
}

export interface CoordinatorInboxDeps {
  items: CoordinatorItemStore;
  /** The linked computer a held thread is on. */
  computerOf?: (threadId: string) => string | null;
  now: () => number;
}

const missing = (id: string) => new InboxError("item_not_found", `${id} is not in your inbox. See what is: ${COMMAND}.`);
const itemOf = (items: CoordinatorItemStore, c: InboxCoordinator, id: string): CoordinatorItem => {
  const number = itemNumber(id);
  const item = number === null ? undefined : items.find(c.id, { ns: [number] })[0];
  if (!item) throw missing(id);
  return item;
};
/** The thread an item's id stands for; any other id as it is. */
export const threadOfItem = (items: CoordinatorItemStore, c: InboxCoordinator, id: string) => (itemNumber(id) === null ? id : itemOf(items, c, id).thread);
/** The question an item's id stands for; any other id as it is. */
export const questionOfItem = (items: CoordinatorItemStore, c: InboxCoordinator, id: string) => {
  if (itemNumber(id) === null) return id;
  const item = itemOf(items, c, id);
  if (item.kind !== "question" && item.kind !== "blocked") throw bad("question", `${id} is not a question (it is ${item.kind}).`);
  return item.key;
};

/** Whom a question waits on: the person once the coordinator passed it up. */
const waitsOf = (c: InboxCoordinator, item: CoordinatorItem, now: number): ItemWaits | null => {
  if ((item.kind !== "question" && item.kind !== "blocked") || item.state === "handled") return null;
  const up = c.managed.find((m) => m.thread_id === item.thread && isLiveEntry(m))?.passed_up?.find((p) => p.id === item.key);
  return up ? { on: "person", since: Number.isFinite(Date.parse(up.at)) ? ageWords(now - Date.parse(up.at)) : null } : { on: "you", since: null };
};

export function createCoordinatorInbox(deps: CoordinatorInboxDeps) {
  return (ask: CoordinatorInboxAsk, c: InboxCoordinator): { text: string; json: Record<string, unknown> } => {
    const { items } = deps;
    const at = deps.now();
    if (ask.state !== undefined && !(STATES as readonly string[]).includes(ask.state)) throw bad("state", `one of ${STATES.join(", ")}.`);
    if (ask.kind !== undefined && !isItemKind(ask.kind)) throw bad("kind", `one of ${COORDINATOR_ITEM_KINDS.join(", ")}.`);
    const filter: CoordinatorItemFilter = {
      ...(ask.state ? { state: ask.state as CoordinatorItemFilter["state"] } : {}),
      ...(ask.kind ? { kind: ask.kind as CoordinatorItem["kind"] } : {}),
      ...(ask.project ? { project: ask.project } : {}),
      ...(ask.thread ? { thread: threadOfItem(items, c, ask.thread) } : {}),
      ...(ask.text ? { text: ask.text } : {}),
    };
    const filtered = Object.keys(filter).length > 0;
    if (ask.handled) {
      if ((ask.items?.length ? 1 : 0) + (filtered ? 1 : 0) + (ask.all ? 1 : 0) !== 1) throw bad("items", "item ids (i4101 …), a filter, or --all, one of them.");
      if (ask.items?.length) {
        const found = ask.items.map((id) => itemOf(items, c, id));
        const moved = items.mark(c.id, found.map((i) => i.n), "handled", at);
        return { text: `Handled ${n(moved)}.${moved < found.length ? ` ${n(found.length - moved)} already ${found.length - moved === 1 ? "was" : "were"}.` : ""}`, json: { handled: moved } };
      }
      const open = { ...filter, state: filter.state ?? ("open" as const) };
      const known = items.known(c.id);
      const matched = items.find(c.id, open);
      const later = matched.filter((i) => i.n > known);
      const moved = items.mark(c.id, matched.filter((i) => i.n <= known).map((i) => i.n), "handled", at);
      const left = later.length ? ` ${n(later.length)} came in after you last read your inbox and ${later.length === 1 ? "was" : "were"} left: ${COMMAND}${itemFilterFlags({ ...filter, state: "new" })}` : "";
      return { text: `Handled ${n(moved)}${moved ? `: ${itemCounts(matched.filter((i) => i.n <= known))}` : ""}.${left}`, json: { handled: moved, left: later.length } };
    }
    if (ask.items?.length) throw bad("items", `only ${COMMAND} handled takes ids. One thread: plannotator inbox coordinator show ${ask.items[0]}.`);
    const matched = items.find(c.id, { ...filter, state: filter.state ?? "open" });
    const rest = ask.after ? afterItem(inItemOrder(matched), itemOf(items, c, ask.after)) : inItemOrder(matched);
    const page = rest.slice(0, COORDINATOR_ITEM_PAGE);
    const more = rest.length - page.length;
    const fresh = matched.filter((i) => i.state === "new").length;
    const what = filter.state === "handled" ? "handled" : filter.state === "new" ? "new" : filter.state === "seen" ? "seen, not handled" : `not handled, ${n(fresh)} of them new`;
    const head = matched.length ? `${n(matched.length)} ${what}: ${itemCounts(matched)}.` : filtered ? "Nothing in your inbox matches." : "Nothing in your inbox waits.";
    const next = more > 0 ? `${COMMAND}${itemFilterFlags(filter)} --after ${itemName(page.at(-1)!.n)}` : null;
    const lines = page.map((item) => itemLine(item, at, { place: deps.computerOf?.(item.thread) ?? null, waits: waitsOf(c, item, at) }));
    items.mark(c.id, page.map((i) => i.n), "seen", at);
    items.read(c.id);
    return {
      text: [head, ...lines, ...(next ? [`${n(more)} more: ${next}`] : [])].join("\n"),
      json: { matched: matched.length, new: fresh, items: page.map(({ n: number, ...item }) => ({ id: itemName(number), ...item, at: new Date(item.at).toISOString(), waits_on: waitsOf(c, { n: number, ...item }, at)?.on ?? null })), more, next },
    };
  };
}

/**
 * What a command the coordinator ran says of its items. `show` read the thread; an answer, a plan's go or a thread
 * that is over settles what it was about; its words to an agent settle what it had seen there, never what it had not,
 * and never a question, which a `tell` does not answer.
 */
export function actedOnItems(items: CoordinatorItemStore, c: InboxCoordinator, ask: { verb: string; thread?: string; question?: string; message?: string; item?: string }, at: number): void {
  const mark = (found: readonly CoordinatorItem[], state: "seen" | "handled") => void items.mark(c.id, found.map((i) => i.n), state, at);
  if (ask.verb === "answer") mark(items.find(c.id, { state: "open" }).filter((i) => i.key === ask.question), "handled");
  else if (ask.verb === "plan") mark(items.find(c.id, { state: "open" }).filter((i) => i.message === ask.message), "handled");
  else if (ask.verb === "pass-up") mark(items.find(c.id, { state: "new" }).filter((i) => i.key === ask.item || i.key.startsWith(`${ask.item}/`)), "seen");
  else if (!ask.thread) return;
  else if (ask.verb === "show") mark(items.find(c.id, { state: "new", thread: ask.thread }), "seen");
  else if (ask.verb === "done" || ask.verb === "close" || ask.verb === "release") mark(items.find(c.id, { state: "open", thread: ask.thread }), "handled");
  else if (ask.verb === "tell" || ask.verb === "restart" || ask.verb === "stop") mark(items.find(c.id, { state: "seen", thread: ask.thread }).filter((i) => i.kind !== "question" && i.kind !== "blocked"), "handled");
}
