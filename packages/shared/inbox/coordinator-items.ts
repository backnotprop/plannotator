/**
 * A coordinator's own inbox (experimental switch `coordinator`, docs/agent-guides/inbox-coordinator.md), pure: what its
 * threads did, one item each, so nothing a note leaves out is lost. The file is packages/server/inbox-coordinator-items.ts.
 *
 * An item has one state. `new`: the coordinator was never shown its own line (being counted is not being shown).
 * `seen`: its line was in a note or a list it read. `handled`: it said so, it acted on the thread, or the item settled
 * itself. A state only moves forward.
 *
 * Kept as a log of changes, one JSON value a line, read back in order by `applyItemLine`: a burst of a thousand items
 * is one append, never a rewrite. Text is cleaned and cut on the way in, never trusted on the way out.
 */
import { inboxPrefsOf, noInboxPrefs, type CoordinatorInboxPrefs } from "./coordinator-inbox-prefs";

export const COORDINATOR_ITEM_KINDS = ["blocked", "question", "failed", "stopped", "finished", "report", "silent", "stale", "idle", "checks", "passing", "merged", "opened", "answered", "closed", "person", "machine", "limit", "message", "handed", "back", "reminder", "subagent", "coordinator"] as const;
export type CoordinatorItemKind = (typeof COORDINATOR_ITEM_KINDS)[number];
/** What another coordinator wrote (inbox-coordinator-write.ts): `question` takes one `answer`, the others take none. */
export const COORDINATOR_LETTERS = ["news", "question", "answer"] as const;
export type CoordinatorLetter = (typeof COORDINATOR_LETTERS)[number];
export const COORDINATOR_ITEM_STATES = ["new", "seen", "handled"] as const;
export type CoordinatorItemState = (typeof COORDINATOR_ITEM_STATES)[number];

/** Handled items are dropped from the file after this long. The others never are. */
export const COORDINATOR_ITEM_KEEP_MS = 14 * 86_400_000;
export const COORDINATOR_ITEM_CAPS = { name: 120, project: 80, agent: 80, detail: 240, said: 160, answer: 400, key: 200 } as const;

/** The longest words written straight to the coordinator that an item keeps whole. */
export const COORDINATOR_ITEM_WORDS_MAX = 20_000;

export interface CoordinatorItem {
  /** Counts up from 1 in one coordinator's inbox. Written `i4101`: a bare number reads as a PR, and `#` starts a comment in a shell. */
  n: number;
  kind: CoordinatorItemKind;
  /** When it happened, in ms. */
  at: number;
  thread: string;
  /** With `thread` and `kind`, what it is: the same event is one item however often it is read. */
  key: string;
  name: string;
  project: string | null;
  agent: string | null;
  /** A few words on what happened: the question, the cause, steps and PRs. */
  detail: string;
  /** Its agent's own words: the first sentence of its last report. */
  said?: string;
  /** The message `said` is from. */
  message?: string;
  /** `message`: all of what was written to the coordinator; `subagent`: what it handed back; `coordinator`: all another coordinator wrote. Line breaks kept. It is nowhere else. */
  words?: string;
  /**
   * `answered`: what was decided, each third-party part already quoted: the picks, words and note, "skipped", an answer
   * in the person's reply, a take-back, and the coordinator's own why. Absent on items kept before it was.
   */
  answer?: string;
  /** `answered`: the coordinator answered it for the person (`coordinator answer`), not the person. */
  by?: "you";
  /** `coordinator` only. Its `thread` is the letter's own id, its `key` the coordinator that wrote it. */
  letter?: CoordinatorLetter;
  state: CoordinatorItemState;
  /** When it was handled, in ms. */
  handled_at?: number;
}

export type CoordinatorItemInput = Omit<CoordinatorItem, "n" | "state" | "handled_at">;

/** One line of the file. */
export type CoordinatorItemLine =
  | { op: "add"; item: CoordinatorItem }
  | { op: "state"; state: "seen" | "handled"; ns: number[]; at: number }
  /** The last number given, kept when the file is written anew without the items that had it. */
  | { op: "last"; n: number }
  /** The last number there was when the coordinator last read its inbox or was sent a note. */
  | { op: "known"; n: number }
  /** What the coordinator chose for its inbox, whole; the last line wins. */
  | { op: "prefs"; prefs: CoordinatorInboxPrefs };

export interface CoordinatorItems {
  /** By number, oldest first. */
  items: Map<number, CoordinatorItem>;
  ids: Map<string, number>;
  /** `thread`, then the message whose words an item carries. */
  carried: Set<string>;
  last: number;
  known: number;
  prefs: CoordinatorInboxPrefs;
}

export interface CoordinatorItemFilter {
  /** `open`: new or seen. */
  state?: CoordinatorItemState | "open";
  kind?: CoordinatorItemKind;
  project?: string;
  thread?: string;
  /** Words in its thread's name, its detail or its agent's words, upper and lower case the same. */
  text?: string;
  /** Only these numbers; `to`: none past it, so what came in since the coordinator last looked is left alone. */
  ns?: readonly number[];
  to?: number;
}

export const noItems = (): CoordinatorItems => ({ items: new Map(), ids: new Map(), carried: new Set(), last: 0, known: 0, prefs: noInboxPrefs() });

// Control characters, zero-width and direction marks, line separators: an item is always one line.
const UNSAFE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu;
const clean = (text: string, max: number) => {
  const chars = Array.from(text.replace(UNSAFE, " ").replace(/\s+/g, " ").trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
};
const idOf = (i: Pick<CoordinatorItem, "thread" | "kind" | "key">) => `${i.thread}\n${i.kind}\n${i.key}`;

export const hasItem = (box: CoordinatorItems, thread: string, kind: CoordinatorItemKind, key: string) => box.ids.has(idOf({ thread, kind, key: clean(key, COORDINATOR_ITEM_CAPS.key) }));

export const itemName = (n: number) => `i${n}`;
/** "i4101" → 4101; null when it is not an item's name. */
export const itemNumber = (text: string): number | null => (/^i[1-9]\d{0,14}$/.test(text) ? Number(text.slice(1)) : null);

/** The lines that add what is not there yet, numbered on from the last. */
export function addItemLines(box: CoordinatorItems, inputs: readonly CoordinatorItemInput[], state: (item: CoordinatorItemInput) => CoordinatorItemState = () => "new"): CoordinatorItemLine[] {
  const lines: CoordinatorItemLine[] = [];
  const added = new Set<string>();
  for (const input of inputs) {
    const key = clean(input.key, COORDINATOR_ITEM_CAPS.key);
    const id = idOf({ ...input, key });
    if (box.ids.has(id) || added.has(id)) continue;
    added.add(id);
    lines.push({
      op: "add",
      item: {
        n: box.last + lines.length + 1,
        kind: input.kind,
        at: input.at,
        thread: input.thread,
        key,
        name: clean(input.name, COORDINATOR_ITEM_CAPS.name),
        project: input.project === null ? null : clean(input.project, COORDINATOR_ITEM_CAPS.project),
        agent: input.agent === null ? null : clean(input.agent, COORDINATOR_ITEM_CAPS.agent),
        detail: clean(input.detail, COORDINATOR_ITEM_CAPS.detail),
        ...(input.said ? { said: clean(input.said, COORDINATOR_ITEM_CAPS.said) } : {}),
        ...(input.message ? { message: input.message } : {}),
        ...(input.answer ? { answer: clean(input.answer, COORDINATOR_ITEM_CAPS.answer) } : {}),
        ...(input.by === "you" ? { by: "you" as const } : {}),
        ...(input.words ? { words: input.words.replace(/\r\n?/g, "\n").replace(/[^\S\n]/g, " ").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, (char) => (char === "\n" ? char : " ")).slice(0, COORDINATOR_ITEM_WORDS_MAX) } : {}),
        ...(input.letter ? { letter: input.letter } : {}),
        state: state(input),
      },
    });
  }
  return lines;
}

const RANK: Record<CoordinatorItemState, number> = { new: 0, seen: 1, handled: 2 };

/** The line that moves these items on; null when none of them moves. */
export function stateItemLine(box: CoordinatorItems, ns: Iterable<number>, state: "seen" | "handled", at: number): CoordinatorItemLine | null {
  const moved = [...new Set(ns)].filter((n) => {
    const item = box.items.get(n);
    return !!item && RANK[item.state] < RANK[state];
  });
  return moved.length ? { op: "state", state, ns: moved, at } : null;
}

const isItem = (v: unknown): v is CoordinatorItem => {
  const i = v as CoordinatorItem | null;
  return (
    !!i && typeof i === "object" && Number.isSafeInteger(i.n) && i.n > 0 && (COORDINATOR_ITEM_KINDS as readonly string[]).includes(i.kind) && Number.isFinite(i.at) &&
    [i.thread, i.key, i.name, i.detail].every((s) => typeof s === "string") && (i.project === null || typeof i.project === "string") && (i.agent === null || typeof i.agent === "string") &&
    [i.said, i.message, i.answer].every((s) => s === undefined || typeof s === "string") && (i.by === undefined || i.by === "you") &&
    (i.kind === "coordinator" ? (COORDINATOR_LETTERS as readonly unknown[]).includes(i.letter) : i.letter === undefined) &&
    (COORDINATOR_ITEM_STATES as readonly string[]).includes(i.state)
  );
};

/** Applies one line. False: not a line this build knows (a torn write, a newer build's), and nothing changed. */
export function applyItemLine(box: CoordinatorItems, value: unknown): boolean {
  const line = value as CoordinatorItemLine | null;
  if (!line || typeof line !== "object") return false;
  if (line.op === "add") {
    if (!isItem(line.item)) return false;
    // Written twice (a write that failed halfway and went again): the item keeps the state it has since.
    if (box.items.has(line.item.n)) return true;
    box.items.set(line.item.n, { ...line.item });
    box.ids.set(idOf(line.item), line.item.n);
    if (line.item.message) box.carried.add(`${line.item.thread}\n${line.item.message}`);
    box.last = Math.max(box.last, line.item.n);
    return true;
  }
  if (line.op === "last") {
    if (!Number.isSafeInteger(line.n)) return false;
    box.last = Math.max(box.last, line.n);
    return true;
  }
  if (line.op === "known") {
    if (!Number.isSafeInteger(line.n)) return false;
    box.known = Math.max(box.known, line.n);
    return true;
  }
  if (line.op === "prefs") {
    box.prefs = inboxPrefsOf(line.prefs);
    return true;
  }
  if (line.op !== "state" || (line.state !== "seen" && line.state !== "handled") || !Array.isArray(line.ns) || !Number.isFinite(line.at)) return false;
  for (const n of line.ns) {
    const item = box.items.get(n);
    if (!item || RANK[item.state] >= RANK[line.state]) continue;
    item.state = line.state;
    if (line.state === "handled") item.handled_at = line.at;
  }
  return true;
}

/** The items a filter matches, oldest first. */
export function findItems(box: CoordinatorItems, filter: CoordinatorItemFilter): CoordinatorItem[] {
  const words = filter.text?.trim().toLowerCase();
  const project = filter.project?.trim().toLowerCase();
  const ns = filter.ns ? new Set(filter.ns) : null;
  const found: CoordinatorItem[] = [];
  for (const item of box.items.values()) {
    if (filter.to !== undefined && item.n > filter.to) continue;
    if (ns && !ns.has(item.n)) continue;
    if (filter.state && (filter.state === "open" ? item.state === "handled" : item.state !== filter.state)) continue;
    if (filter.kind && item.kind !== filter.kind) continue;
    if (filter.thread && item.thread !== filter.thread) continue;
    if (project && item.project?.toLowerCase() !== project) continue;
    if (words && !`${item.name}\n${item.detail}\n${item.said ?? ""}\n${item.answer ?? ""}`.toLowerCase().includes(words)) continue;
    found.push(item);
  }
  return found;
}

/** The file written anew: every item but those handled longer ago than `COORDINATOR_ITEM_KEEP_MS`, and the last number given. */
export function keptItemLines(box: CoordinatorItems, now: number): CoordinatorItemLine[] {
  const kept = [...box.items.values()].filter((i) => i.state !== "handled" || now - (i.handled_at ?? i.at) < COORDINATOR_ITEM_KEEP_MS);
  return [{ op: "last", n: box.last }, { op: "known", n: box.known }, { op: "prefs", prefs: box.prefs }, ...kept.map((item) => ({ op: "add" as const, item }))];
}
