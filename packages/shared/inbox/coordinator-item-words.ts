/**
 * What `plannotator inbox coordinator inbox` prints (docs/agent-guides/inbox-coordinator.md): counts first, then a page
 * of rows, one thread a line, then the command that goes on from there. Every piece of third-party text is quoted (`quoted`), so it
 * never reads as the Inbox's own words. The Inbox sorts and counts; it does not say what matters. Pure.
 */
import { COORDINATOR_ITEM_KINDS, itemName, type CoordinatorItem, type CoordinatorItemFilter, type CoordinatorItemKind } from "./coordinator-items";
import { ageWords } from "./coordinator-view";
import type { CoordinatorItemRow } from "./coordinator-item-rows";
import { quoted } from "./coordinator-watch-words";

/** Threads, or events of one thread, a page holds. */
export const COORDINATOR_ITEM_PAGE = 20;

const COUNT_WORDS: Record<CoordinatorItemKind, readonly [string, string]> = {
  blocked: ["blocked", "blocked"],
  question: ["question", "questions"],
  coordinator: ["from another coordinator", "from other coordinators"],
  failed: ["failed", "failed"],
  stopped: ["stopped", "stopped"],
  finished: ["finished", "finished"],
  report: ["report", "reports"],
  silent: ["silent", "silent"],
  stale: ["stale", "stale"],
  idle: ["idle agent", "idle agents"],
  checks: ["checks failing", "checks failing"],
  machine: ["machine", "machines"],
  limit: ["plan limit", "plan limits"],
  message: ["message", "messages"],
  handed: ["handed to you", "handed to you"],
  back: ["back from snooze", "back from snooze"],
  reminder: ["reminder", "reminders"],
  merged: ["merged", "merged"],
  passing: ["checks passing", "checks passing"],
  opened: ["PR opened", "PRs opened"],
  answered: ["answered", "answered"],
  closed: ["question closed", "questions closed"],
  person: ["person wrote", "person wrote"],
  subagent: ["subagent ended", "subagents ended"],
};
/** The order items are listed in: what stops work first, then what ended, then what is only good to know. */
const ORDER = Object.keys(COUNT_WORDS) as CoordinatorItemKind[];
const RANK = new Map(ORDER.map((kind, i) => [kind, i]));

const count = (n: number) => n.toLocaleString("en-US");
/** "2 questions, 1 failed". */
export function itemCounts(items: readonly Pick<CoordinatorItem, "kind">[]): string {
  const by = new Map<CoordinatorItemKind, number>();
  for (const { kind } of items) by.set(kind, (by.get(kind) ?? 0) + 1);
  return ORDER.filter((kind) => by.has(kind)).map((kind) => `${count(by.get(kind)!)} ${COUNT_WORDS[kind][by.get(kind) === 1 ? 0 : 1]}`).join(", ");
}

/** Kind by kind, oldest first. */
export const inItemOrder = <T extends Pick<CoordinatorItem, "kind" | "n">>(items: readonly T[]): T[] => [...items].sort((a, b) => RANK.get(a.kind)! - RANK.get(b.kind)! || a.n - b.n);

/** Those after `cursor` in that order. It is compared, not counted, so items that came or went since move nothing. */
export const afterItem = <T extends Pick<CoordinatorItem, "kind" | "n">>(items: readonly T[], cursor: Pick<CoordinatorItem, "kind" | "n">): T[] =>
  items.filter((i) => RANK.get(i.kind)! > RANK.get(cursor.kind)! || (i.kind === cursor.kind && i.n > cursor.n));

/** Whom a question waits on: `you`, or the person once it was passed up to them. */
export type ItemWaits = { on: "you" | "person"; since: string | null; /** The coordinator only follows the thread: it never was its to answer. */ follows?: boolean };

/** A thread's line: its lead, and how much is new there. */
export const rowLine = (row: CoordinatorItemRow, now: number, more: { place?: string | null; waits?: ItemWaits | null } = {}): string =>
  itemLine({ ...row.lead, said: row.said[0] }, now, { ...more, fresh: row.fresh, also: row.also, questions: row.questions, before: row.said.slice(1) });

/** One event's line. `place`: where its agent runs when not on this computer. */
export function itemLine(item: CoordinatorItem, now: number, more: { place?: string | null; waits?: ItemWaits | null; fresh?: number; also?: readonly CoordinatorItemKind[]; questions?: number; before?: readonly string[] } = {}): string {
  // Not a thread: its line is the whole of it.
  if (item.kind === "limit") return `${itemName(item.n)} limit, ${ageWords(now - item.at)} ago: ${item.name.replace(/["()]/g, "")}: ${item.detail}.${item.state === "handled" ? " Handled." : ""}`;
  if (item.kind === "coordinator") {
    const verb = item.letter === "question" ? "asks you" : item.letter === "answer" ? "answered your question" : "tells you";
    const rest = item.words && (item.words.includes("\n") || item.words.length > 120) ? ` All of it: plannotator inbox coordinator inbox --thread ${itemName(item.n)}` : "";
    const open = item.state === "handled" ? " Handled." : item.letter === "question" ? ` Answer it once: plannotator inbox coordinator write --answer ${itemName(item.n)} "<words>"` : " Needs no reply.";
    return `${itemName(item.n)} coordinator, ${ageWords(now - item.at)} ago: ${quoted(item.name, 80)}, another coordinator, not the person, ${verb}: ${quoted(item.detail, 160)}.${rest}${open}`.replace(/([.?!]")\./g, "$1");
  }
  const who = [item.agent, more.place ? `on ${more.place}` : null].filter(Boolean).join(" ");
  const where = [who, item.project].filter(Boolean).map((text) => (text as string).replace(/["()]/g, "")).join(", ");
  const what = item.kind === "question" || item.kind === "blocked"
    ? `asks ${quoted(item.detail, 160)}`
    : item.kind === "failed" || item.kind === "person" || item.kind === "machine"
      ? quoted(item.detail, 160)
      : item.kind === "message"
        ? `wrote to you: ${quoted(item.detail, 160)}`
      : item.kind === "answered"
        ? answeredWords(item)
        : item.detail;
  const others = more.questions ? ` ${more.questions === 1 ? "1 more question waits" : `${more.questions} more questions wait`} there.` : "";
  const state = item.state === "handled" ? " Handled." : "";
  const waits = item.state !== "handled" && more.waits ? (more.waits.on === "you" ? " Waits on you." : more.waits.follows ? " Waits on the person; you only follow this thread." : ` Already passed up to the person${more.waits.since ? ` ${more.waits.since} ago` : ""}.`) : "";
  const before = more.before ?? [];
  const said = item.said ? ` Says: ${quoted(item.said, 160)}${before.length ? ` Before that: ${quoted(before[0]!, 160)}` : ""}${before.length > 1 ? ` ${before.length - 1} earlier ${before.length === 2 ? "report" : "reports"}: inbox --thread ${itemName(item.n)}` : ""}` : "";
  return `${itemName(item.n)} ${item.kind}${more.also?.length ? ` (also ${more.also.map((kind) => COUNT_WORDS[kind][0]).join(", ")})` : ""}${more.fresh && more.fresh > 1 ? `, ${more.fresh} new` : ""}, ${ageWords(now - item.at)} ago: ${quoted(item.name, 80)}${where ? ` (${where})` : ""}${what && what !== '""' ? ` ${what}` : ""}.${waits}${others}${state}${said}`.replace(/([.?!]")\./g, "$1");
}

/** An `answered` item: who decided, the question, and what (its `answer`, already quoted part by part). */
function answeredWords(item: CoordinatorItem): string {
  const question = quoted(item.detail, 100);
  if (item.answer === "taken back") return `the person took back their answer to ${question}. It waits on them again`;
  return `${item.by === "you" ? "you answered for the person" : "the person answered"} ${question}${item.answer ? `: ${item.answer}` : ""}`;
}

/** How much of a message a list of a thread's events shows; the message opened by its own id is shown whole. */
const MESSAGE_SHOWN = 1_500;
/** A message's words under its line, each line marked, so none reads as the Inbox's own. */
export function itemWords(item: CoordinatorItem, whole: boolean): string {
  if (!item.words || ((item.kind === "message" || item.kind === "coordinator") && !item.words.includes("\n") && item.words.length <= 160)) return "";
  const shown = whole ? item.words : item.words.slice(0, MESSAGE_SHOWN);
  return `\n${shown.split("\n").map((line) => `  > ${line}`).join("\n")}${shown.length < item.words.length ? `\n  All of it: plannotator inbox coordinator inbox --thread ${itemName(item.n)}` : ""}`;
}

const shell = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;
/** The filter as the command takes it, so the line that says how to go on can be run as it is. */
export function itemFilterFlags(filter: CoordinatorItemFilter): string {
  const plain = (value: string) => (/^[A-Za-z0-9_-]+$/.test(value) ? value : shell(value));
  return (["state", "kind", "project", "thread", "text"] as const).flatMap((name) => (filter[name] ? [` --${name} ${plain(filter[name]!)}`] : [])).join("");
}

export const isItemKind = (value: unknown): value is CoordinatorItemKind => (COORDINATOR_ITEM_KINDS as readonly unknown[]).includes(value);
