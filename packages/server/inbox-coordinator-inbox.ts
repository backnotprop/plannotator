/**
 * `plannotator inbox coordinator inbox` (docs/agent-guides/inbox-coordinator.md): a coordinator reads its own inbox,
 * one row a thread, and marks threads handled, through the commands' route (inbox-coordinator-agent.ts, after its guards).
 *
 * - Reading prints the counts of what the filter matches, then 20 threads, and marks their events seen. `--thread` opens
 *   one: its events. The last line is always the command that goes on from there.
 * - `handled` takes ids, a filter, or `all`, and covers a thread up to what the coordinator was shown: it cannot mean what
 *   it does not know of. The next event brings the thread back.
 * - Every command that takes a thread or a question takes an event's id for it (`threadOfItem`, `questionOfItem`).
 */
import type { InboxCoordinator } from "@plannotator/shared/inbox/coordinator-types";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { COORDINATOR_ITEM_KINDS, COORDINATOR_ITEM_STATES, itemName, itemNumber, type CoordinatorItem, type CoordinatorItemFilter } from "@plannotator/shared/inbox/coordinator-items";
import { afterItem, COORDINATOR_ITEM_PAGE, inItemOrder, isItemKind, itemCounts, itemFilterFlags, itemLine, itemWords, rowLine, type ItemWaits } from "@plannotator/shared/inbox/coordinator-item-words";
import { itemRows, type CoordinatorItemRow } from "@plannotator/shared/inbox/coordinator-item-rows";
import { heldSnoozes } from "@plannotator/shared/inbox/coordinator-inbox-prefs";
import { COORDINATOR_INBOX_OPS, inboxChoice, isCoordinatorInboxOp } from "./inbox-coordinator-choices";
import { quoted } from "@plannotator/shared/inbox/coordinator-watch-words";
import { ageWords } from "@plannotator/shared/inbox/coordinator-view";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { CoordinatorItemStore } from "./inbox-coordinator-items";

const COMMAND = "plannotator inbox coordinator inbox";
/** `snoozed` and `unfollowed`: the threads it put aside, which every other read of the whole inbox leaves out. */
const ASIDE = ["snoozed", "unfollowed"] as const;
type Aside = (typeof ASIDE)[number];
const STATES = [...COORDINATOR_ITEM_STATES, "open", ...ASIDE] as const;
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
  /** With a filter or `all`: these stay as they are. */
  /** With `after`: the last thread of a part, by an event of it. */
  until?: string;
  /** Longer pages, for a subagent that reads all of them. */
  long?: boolean;
  except?: string[];
  handled?: boolean;
  all?: boolean;
  /** What it chooses for its inbox (inbox-coordinator-choices.ts). */
  op?: string;
  every?: string;
  kinds?: string[];
  threads?: string[];
  in?: string;
  at?: string;
}

export interface CoordinatorInboxDeps {
  items: CoordinatorItemStore;
  /** The linked computer a held thread is on. */
  computerOf?: (threadId: string) => string | null;
  /** The session its commands run as, for a subagent whose shell has another: `<host>:<id>`. */
  session?: (c: InboxCoordinator) => string | null;
  now: () => number;
}

/** A reader's page: one answer of a shell, whole. */
const LONG_PAGE = { rows: 100, chars: 14_000 };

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
export const waitsOf = (c: InboxCoordinator, item: CoordinatorItem, now: number): ItemWaits | null => {
  if ((item.kind !== "question" && item.kind !== "blocked") || item.state === "handled") return null;
  if (!c.managed.some((m) => m.thread_id === item.thread && isLiveEntry(m))) return { on: "person", since: null, follows: true };
  const up = c.managed.find((m) => m.thread_id === item.thread && isLiveEntry(m))?.passed_up?.find((p) => p.id === item.key);
  return up ? { on: "person", since: Number.isFinite(Date.parse(up.at)) ? ageWords(now - Date.parse(up.at)) : null } : { on: "you", since: null };
};

export function createCoordinatorInbox(deps: CoordinatorInboxDeps) {
  /** `peek`: for someone else, so what it shows stays new to the coordinator, and the commands it names are the reader's. */
  return (ask: CoordinatorInboxAsk, c: InboxCoordinator, peek = false): { text: string; json: Record<string, unknown> } => {
    const { items } = deps;
    const command = peek ? `plannotator inbox coordinator --of ${c.id} inbox` : COMMAND;
    const at = deps.now();
    if (ask.state !== undefined && !(STATES as readonly string[]).includes(ask.state)) throw bad("state", `one of ${STATES.join(", ")}.`);
    if (ask.kind !== undefined && !isItemKind(ask.kind)) throw bad("kind", `one of ${COORDINATOR_ITEM_KINDS.join(", ")}.`);
    const aside = (ASIDE as readonly string[]).includes(ask.state ?? "") ? (ask.state as Aside) : null;
    const filter: CoordinatorItemFilter = {
      ...(ask.state && !aside ? { state: ask.state as CoordinatorItemFilter["state"] } : {}),
      ...(ask.kind ? { kind: ask.kind as CoordinatorItem["kind"] } : {}),
      ...(ask.project ? { project: ask.project } : {}),
      ...(ask.thread ? { thread: threadOfItem(items, c, ask.thread) } : {}),
      ...(ask.text ? { text: ask.text } : {}),
    };
    const filtered = Object.keys(filter).length > 0 || aside !== null;
    const prefs = items.prefs(c.id);
    const put = { snoozed: new Set(heldSnoozes(prefs, prefs.snoozed.length ? items.find(c.id) : []).map((s) => s.thread)), unfollowed: new Set(prefs.unfollowed) };
    const cursor = ask.after ? itemOf(items, c, ask.after) : null;
    const end = ask.until ? itemOf(items, c, ask.until) : null;
    /** The part between `after` and `until`. */
    const partOf = (order: CoordinatorItem[]) => {
      const rest = cursor ? afterItem(order, cursor) : order;
      return end ? rest.slice(0, rest.length - afterItem(rest, end).length) : rest;
    };
    const isAside = (thread: string) => put.snoozed.has(thread) || put.unfollowed.has(thread);
    const rowsAll = (of: CoordinatorItemFilter) => itemRows(items.find(c.id), of, (item) => waitsOf(c, item, at)?.on === "person");
    const rowsNow = (of: CoordinatorItemFilter) => rowsAll(of).filter((row) => (aside ? put[aside].has(row.thread) : !!of.thread || of.state === "handled" || !isAside(row.thread)));
    // Several items can be one thread's: what acts on many threads (the command, one request each) asks first.
    if (ask.op === "threads") {
      const threads = Object.fromEntries((ask.items ?? []).map((id) => [id, threadOfItem(items, c, id)]));
      return { text: Object.entries(threads).map((pair) => pair.join(" ")).join("\n"), json: { threads } };
    }
    if (ask.op !== undefined) {
      if (!isCoordinatorInboxOp(ask.op)) throw bad("op", `one of ${COORDINATOR_INBOX_OPS.join(", ")}.`);
      const known = items.known(c.id);
      return inboxChoice(items, c, ask, { filter, leads: () => partOf(inItemOrder(rowsNow(filter).map((row) => row.lead))), upto: (thread) => Math.max(0, ...items.find(c.id, { thread }).filter((i) => i.state !== "new" || i.n <= known).map((i) => i.n)), session: deps.session?.(c) ?? null, now: at });
    }
    if (ask.handled) return handled(ask, c, filter, filtered, ask.items?.length ? rowsAll : rowsNow, at);
    if (ask.except) throw bad("except", "goes with inbox handled.");
    if (ask.items?.length) throw bad("items", `only ${COMMAND} handled takes several ids. One thread's events: ${COMMAND} --thread ${ask.items[0]}.`);
    const place = (thread: string) => deps.computerOf?.(thread) ?? null;
    const asideNow = filtered ? [] : ASIDE.flatMap((name) => (put[name].size ? [`${n(put[name].size)} ${name} (--state ${name})`] : []));
    const putAside = asideNow.length ? `Not in this list: ${asideNow.join(", ")}.\n` : "";
    const out = (head: string, lines: readonly string[], more: number, last: CoordinatorItem | undefined, shown: readonly CoordinatorItem[], json: Record<string, unknown>) => {
      const next = more > 0 && last ? `${command}${aside ? ` --state ${aside}` : ""}${itemFilterFlags(filter)}${ask.long ? " --long" : ""} --after ${itemName(last.n)}${end ? ` --until ${itemName(end.n)}` : ""}` : null;
      if (!peek) items.mark(c.id, shown.map((i) => i.n), "seen", at);
      // Only a look at the whole inbox says what there is; one thread's or one kind's says nothing of the rest.
      if (!peek && !filter.kind && !filter.project && !filter.thread && !filter.text && !aside) items.read(c.id);
      // What is shown stops being new, so this one misses nothing that comes in between.
      return { text: [head, ...lines, next ? `${n(more)} more: ${next}` : `${putAside}${peek ? "That is all of it." : `What comes in from here on: ${COMMAND} --state new`}`].join("\n"), json: { ...json, more, next } };
    };
    // One thread, opened: its events, oldest first.
    if (filter.thread) {
      const events = items.find(c.id, { ...filter, state: filter.state ?? undefined });
      const named = itemNumber(ask.thread!);
      const rest = cursor ? events.filter((i) => i.n > cursor.n) : events;
      const page = rest.slice(0, COORDINATOR_ITEM_PAGE);
      return out(events.length ? `${n(events.length)} ${events.length === 1 ? "event" : "events"} in ${quoted(events.at(-1)!.name, 80)}, oldest first.` : "Nothing in your inbox matches.", page.map((item) => itemLine(item, at, { place: place(item.thread), waits: waitsOf(c, item, at) }) + itemWords(item, item.n === named)), rest.length - page.length, page.at(-1), page, {
        matched: events.length,
        events: page.map((item) => eventJson(c, item, at)),
      });
    }
    // What the person decided is a record, not a to-do: every answer in its threads, newest first, handled or not, and
    // one under a later finish too (a thread's row shows only its lead).
    if (filter.kind === "answered" && !aside) {
      const answers = items.find(c.id, filter).reverse();
      const rest = cursor ? answers.filter((i) => i.n < cursor.n) : answers;
      const page = rest.slice(0, COORDINATOR_ITEM_PAGE);
      const own = answers.filter((i) => i.by === "you").length;
      const head = answers.length ? `${n(answers.length)} ${answers.length === 1 ? "answer" : "answers"} in your threads, newest first: ${n(answers.length - own)} by the person, ${n(own)} by you.` : "Nothing in your inbox matches.";
      return out(head, page.map((item) => itemLine(item, at, { place: place(item.thread) })), rest.length - page.length, page.at(-1), page, { matched: answers.length, events: page.map((item) => eventJson(c, item, at)) });
    }
    const rows = rowsNow(filter);
    const byLead = new Map(rows.map((row) => [row.lead.n, row]));
    const order = inItemOrder(rows.map((row) => row.lead));
    const rest = partOf(order);
    const lineOf = (row: CoordinatorItemRow) => rowLine(row, at, { place: place(row.thread), waits: waitsOf(c, row.lead, at) });
    const page: CoordinatorItemRow[] = [];
    const lines: string[] = [];
    for (let chars = 0; page.length < rest.length && page.length < (ask.long ? LONG_PAGE.rows : COORDINATOR_ITEM_PAGE); ) {
      const row = byLead.get(rest[page.length]!.n)!;
      const line = lineOf(row);
      chars += line.length + 1;
      if (ask.long && page.length > 0 && chars > LONG_PAGE.chars) break;
      page.push(row);
      lines.push(line);
    }
    const fresh = rows.filter((row) => row.fresh > 0).length;
    const threads = `${n(rows.length)} ${rows.length === 1 ? "thread" : "threads"}`;
    const what = aside ?? (filter.state === "handled" ? "handled" : filter.state === "new" ? "with something new" : filter.state === "seen" ? "seen, not handled" : `not handled, ${n(fresh)} with something new`);
    const head = rows.length ? `${threads} ${what}: ${itemCounts(order)}.` : filtered ? "Nothing in your inbox matches." : "Nothing in your inbox waits.";
    return out(head, lines, rest.length - page.length, page.at(-1)?.lead, page.flatMap((row) => row.events), {
      matched: rows.length,
      new: fresh,
      threads: page.map((row) => ({ ...eventJson(c, row.lead, at), said: row.said, new: row.fresh, events: row.events.length })),
    });
  };

  /**
   * Handled covers a thread up to what the coordinator knew of: the events it was shown, and by filter also those there
   * were when it last read its whole inbox or was sent a note. What came after stays, and the thread with it.
   */
  function handled(ask: CoordinatorInboxAsk, c: InboxCoordinator, filter: CoordinatorItemFilter, filtered: boolean, rowsNow: (of: CoordinatorItemFilter) => CoordinatorItemRow[], at: number) {
    const { items } = deps;
    if ((ask.items?.length ? 1 : 0) + (filtered ? 1 : 0) + (ask.all ? 1 : 0) !== 1) throw bad("items", "ids (i4101 …), a filter, or --all, one of them.");
    if (ask.except && ask.items?.length) throw bad("except", "goes with a filter or --all, not with ids.");
    const named = new Set(ask.items?.map((id) => itemOf(items, c, id).n));
    const threads = new Set(ask.items?.map((id) => threadOfItem(items, c, id)));
    const except = new Set(ask.except?.map((id) => threadOfItem(items, c, id)));
    const known = items.known(c.id);
    const rows = ask.items?.length ? rowsNow({}).filter((row) => threads.has(row.thread)) : rowsNow(filter).filter((row) => !except.has(row.thread));
    const covers = (i: CoordinatorItem) => i.state === "seen" || (ask.items?.length ? named.has(i.n) : i.n <= known);
    const done = rows.filter((row) => row.events.every(covers));
    const left = rows.length - done.length;
    items.mark(c.id, rows.flatMap((row) => row.events.filter(covers).map((i) => i.n)), "handled", at);
    const counts = done.length ? `: ${itemCounts(done.map((row) => row.lead))}` : "";
    const rest = left ? ` ${n(left)} ${left === 1 ? "has" : "have"} something newer than you were shown and ${left === 1 ? "stays" : "stay"}: ${COMMAND} --state new` : "";
    const already = ask.items?.length ? threads.size - rows.length : 0;
    return { text: `Handled ${n(done.length)} ${done.length === 1 ? "thread" : "threads"}${counts}.${already ? ` ${n(already)} already ${already === 1 ? "was" : "were"}.` : ""}${rest}`, json: { handled: done.length, left } };
  }
}

const eventJson = (c: InboxCoordinator, item: CoordinatorItem, at: number) => {
  const { n: number, ...rest } = item;
  return { id: itemName(number), ...rest, at: new Date(item.at).toISOString(), waits_on: waitsOf(c, item, at)?.on ?? null };
};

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
