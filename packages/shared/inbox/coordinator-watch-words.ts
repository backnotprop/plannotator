/**
 * The words a coordinator reads from the Inbox's watch (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md): the change note (WORDS-DRAFT v1 §3a), the digest (§3b with v2's head line),
 * the reminder's wake (v2 §3c) and the recap under the person's words (v1 §5 as v2 changed it). Read by the coordinator
 * only. Where the plan has words they are its words; the few it does not have are marked "not in the plan".
 *
 * Every piece of third-party text (a thread's name, a question, a failure's cause, a status line, a would-wonder
 * sentence) is quoted by `quoted`: one line, no control or direction characters, cut, and `\` and `"` escaped, so it
 * can never close its quotes and read as the Inbox's own words. Pure: no runtime APIs.
 */

/** The change note's first line (§3a, the wake's notice line: one line, under 300 characters). */
export const COORDINATOR_WATCH_NOTICE =
  "This is a notice from Plannotator Inbox about threads you coordinate, not a reply from the person. Make what the person sees true again; speak in this chat only if they need to see something.";
/** The digest's first line (§3b). */
export const COORDINATOR_DIGEST_NOTICE =
  "This is the Plannotator Inbox's check of the threads you coordinate, not a message from the person. Fix each line below that is no longer true, then the summary. If all are true, do nothing; speak in this chat only if the person needs to see something.";
/** A reminder's first line (v2 §3c). */
export const COORDINATOR_REMINDER_NOTICE =
  "This is a reminder you set in the Plannotator Inbox, not a message from the person. Do what your note says, then make what the person sees true; speak here only if they need it.";
/** The closing line under a change note and a digest (v2, in the place of the ordinary wake's closing line). */
export const COORDINATOR_WATCH_CLOSING = "[state: plannotator inbox coordinator show <thread> · the person's view: plannotator inbox coordinator person · help: plannotator inbox coordinator --help]";

/**
 * The Inbox's note to a chat's agent the moment the person makes the chat a coordinator (server
 * inbox-coordinator-made.ts): the whole body. Its wake takes the Inbox's plain notice line (INBOX_MOVED_WAKE_INSTRUCTION,
 * coordinator-words.ts), not COORDINATOR_WATCH_NOTICE: it is about no thread. Not in the plan (draft, 2026-12-05).
 */
export const COORDINATOR_MADE_NOTE =
  "The person made this chat a coordinator in their Plannotator Inbox: you start and look after other threads for them from here. Run `plannotator inbox coordinator --help` now to read how, then wait for their words. When the person gives you a piece of work in this chat, log it with `plannotator inbox coordinator ask` in that same turn, before you start on it, with a description in `--details` (what they want, what is decided, what is left): one ask per unit of work that someone has to do and that can be finished (build, fix, design, look into it and report back). A question you answer in the chat, an answer to a question card, a comment, a correction or \"where are we?\" is not an ask: log nothing. Words that add to work already logged go to the agent doing it, not into a new ask, and one piece of work keeps one ask however often it comes up. \"Fix the login redirect on Safari\" is an ask; \"How many agents are running right now?\" is not. Move each ask along: in-progress when its work starts, complete when it is done.\n\n**Getting it done fast.** Your job is to get everything the person asks for done as quickly as it can be done well. No limits and no friction: give every separate piece of work its own agent right away and start them all at the same time, on cloud agents first when the person has them turned on. Never queue work or hold it back to wait for another agent. Agents that touch the same code still all start at once; their changes merge one after another, and conflicts get resolved then. Changes merge by each project's own rules.";

/** At most this many threads named in one note or digest. */
export const COORDINATOR_WATCH_NOTE_LINES = 10;

/** One thread as a note names it. */
export interface CoordinatorWatchThread {
  id: string;
  name: string;
  /** Its agent, named from its host ("Claude Code"), or null when not known. */
  agent: string | null;
  project: string | null;
  /** Its checklist, done of total, or null without one. */
  steps: { done: number; total: number } | null;
}

/** What changed, as the watch saw it. */
export type CoordinatorWatchChange =
  | { kind: "needs_person"; asks: string | null }
  | { kind: "failed"; why: string | null }
  | { kind: "stopped" }
  | { kind: "finished"; said: string }
  | { kind: "reported" }
  | { kind: "silent" }
  | { kind: "stale" };

/** Control characters, zero-width and direction marks, line and paragraph separators, the byte-order mark. */
const span = (from: number, to: number) => `${String.fromCharCode(from)}-${String.fromCharCode(to)}`;
const CONTROL = new RegExp(`[${[span(0, 0x1f), span(0x7f, 0x9f), span(0x200b, 0x200f), span(0x2028, 0x202e), span(0x2066, 0x2069), span(0xfeff, 0xfeff)].join("")}]`, "g");
const flat = (text: string | null | undefined) => (text ?? "").replace(CONTROL, " ").replace(/\s+/g, " ").trim();
const cut = (text: string, max: number) => {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
};
/** Third-party text in quotes: one line, cut at `max`, `\` and `"` escaped. */
export const quoted = (text: string | null | undefined, max: number) => `"${cut(flat(text), max).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
/** A project's name, unquoted as the plan has it: one line, no quotes or brackets. */
const projectWords = (text: string) => cut(flat(text).replace(/["()[\]]/g, ""), 60);

const name = (t: CoordinatorWatchThread) => quoted(t.name || t.id, 80);
const agentIn = (t: CoordinatorWatchThread) => `${t.agent ?? "its agent"}${t.project && projectWords(t.project) ? ` in ${projectWords(t.project)}` : ""}`;
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** One line of a change note (§3a). `replied`: the person replied in the thread. */
export function coordinatorWatchLine(t: CoordinatorWatchThread, change: CoordinatorWatchChange | "replied"): string {
  const head = `${name(t)} (${agentIn(t)}, ${t.id})`;
  if (change === "replied") return `The person replied in ${head}. Their words went to its agent, not to you.`;
  if (change.kind === "needs_person") return `Needs the person: ${head}.${change.asks ? ` Asks: ${quoted(change.asks.split("\n").find((l) => l.trim()) ?? "", 160)}` : ""}`;
  if (change.kind === "failed") return `Failed: ${head}.${flat(change.why) ? ` ${quoted(change.why, 160)}` : ""}`;
  if (change.kind === "stopped") return `Stopped: ${head}. Its agent stopped and nothing is running.`;
  if (change.kind === "finished") return `Finished: ${head}. ${capital(change.said)}.`;
  if (change.kind === "reported") return `Reported: ${head}. Its agent wrote here and is idle.`;
  if (change.kind === "silent") return `Silent: ${head}. Its agent reads as working, but nothing new for 30 min${t.steps ? `, steps ${t.steps.done}/${t.steps.total}` : ""}.`;
  return `Not moving: ${head}. Nothing new for 3 h${t.steps ? `, steps ${t.steps.done}/${t.steps.total}` : ""}.`;
}

/** Lines cut at `COORDINATOR_WATCH_NOTE_LINES`, then the overflow line (not in the plan). */
const bounded = (lines: readonly string[]) => {
  const shown = lines.slice(0, COORDINATOR_WATCH_NOTE_LINES);
  const more = lines.length - shown.length;
  return [...shown, ...(more > 0 ? [`And ${more} more: plannotator inbox coordinator inbox --state new`] : [])];
};

/** The change note's body: one line per change, then the closing line. */
export const coordinatorWatchNote = (lines: readonly string[]) => [...bounded(lines), "", COORDINATOR_WATCH_CLOSING].join("\n");

/** At most this many of the person's messages named by id in the asks line. */
export const COORDINATOR_ASKS_LINE_IDS = 5;

/**
 * The asks line under a check's head line and a reminder's lines (the person, 2026-12-15: the coordinator "should know,
 * and get reminders if it needs them, that the user still has asks that are in progress"): the person's messages since
 * the last check that no ask points at, then the asks still open or in progress, their count and the oldest's age.
 * Null when there is neither. `age` words a duration ("2 h").
 */
export function coordinatorAsksLine(check: { unlogged: readonly string[]; open: number; oldest_ms: number | null }, age: (ms: number) => string): string | null {
  const parts: string[] = [];
  const n = check.unlogged.length;
  if (n > 0) {
    const shown = check.unlogged.slice(0, COORDINATOR_ASKS_LINE_IDS).join(", ");
    const more = n > COORDINATOR_ASKS_LINE_IDS ? ` and ${n - COORDINATOR_ASKS_LINE_IDS} more` : "";
    parts.push(`The person wrote ${n === 1 ? "a message" : `${n} messages`} here since the last check that no ask points at: ${shown}${more}. If ${n === 1 ? "it gives" : "any of them gives"} you a new piece of work, log it with \`plannotator inbox coordinator ask\`. ${n === 1 ? "If it is a question, an answer, a comment or more on work already logged" : "If they are questions, answers, comments or more on work already logged"}, do nothing. ${n === 1 ? "It is" : "They are"} not named again.`);
  }
  if (check.open > 0) {
    const one = check.open === 1;
    const oldest = check.oldest_ms === null ? "" : `, ${one ? "" : "the oldest "}asked ${age(check.oldest_ms)} ago`;
    parts.push(`${check.open} ${one ? "ask is" : "asks are"} still open or in progress${oldest}: move ${one ? "it" : "each"} along with \`ask <key> --state\` as its work starts and ends, or take one that was never work off the list with \`ask <key> --remove\`.`);
  }
  return parts.length ? `Asks: ${parts.join(" ")}` : null;
}

/** One open thread in a digest. */
export interface CoordinatorDigestThread {
  thread: CoordinatorWatchThread;
  /** As the commands name it: needs_person, stuck, working, in_review, merged, done, unknown. */
  state: string;
  /** "#318 open, checks passing", or null without a PR. */
  pr: string | null;
  /** Its newest open question, how old, and steps done since it was asked. */
  question: { id: string; prompt: string; age: string | null; steps_since: number } | null;
  last_word: string | null;
  line: { text: string; age: string | null } | null;
  /** What changed since the last digest, or null. */
  changed: string | null;
  wonder: string | null;
}

const STATE_WORDS: Record<string, string> = { needs_person: "needs the person", stuck: "stuck", working: "working", in_review: "in review", merged: "merged", done: "done", unknown: "state not known" };

/**
 * The digest's body (§3b; v2's head line): a head line, one line per open thread, changed ones first, then the closing
 * line. `unseen`: how many of the changed threads moved since the person was last in the chat. `asks`: the asks line
 * (`coordinatorAsksLine`), under the head line.
 */
export function coordinatorDigest(input: { threads: readonly CoordinatorDigestThread[]; since: string; last_here: string | null; unseen: number; asks?: string | null }): string {
  const changed = input.threads.filter((t) => t.changed);
  const n = input.threads.length;
  const head = `${n} open thread${n === 1 ? "" : "s"}, ${changed.length} changed since ${input.since}.${input.last_here ? ` The person was last here ${input.last_here} ago${input.unseen ? ` and has not seen ${input.unseen} of the changes` : ""}.` : ""}`;
  const shown = [...changed, ...input.threads.filter((t) => !t.changed)].slice(0, COORDINATOR_WATCH_NOTE_LINES);
  const changedMore = Math.max(0, changed.length - shown.length);
  const sameMore = n - shown.length - changedMore;
  const lines = shown.map((d) => {
    const t = d.thread;
    const q = d.question;
    const parts = [
      STATE_WORDS[d.state] ?? d.state,
      agentIn(t),
      t.steps ? `steps ${t.steps.done}/${t.steps.total}` : null,
      d.pr ? `PR ${d.pr}` : "no PR",
      q ? `question open${q.age ? ` ${q.age}` : ""}, ${q.steps_since} steps done since: ${quoted(q.prompt, 160)} (${q.id})` : null,
      d.last_word ? `last word ${d.last_word} ago` : null,
    ].filter((x): x is string => !!x);
    const line = d.line ? ` Your line${d.line.age ? `, ${d.line.age} old` : ""}: ${quoted(d.line.text, 120)}.` : "";
    return `${t.id} ${name(t)}: ${parts.join(", ")}.${line} Changed: ${d.changed ?? "nothing"}.${d.wonder ? ` Would wonder: ${quoted(d.wonder, 200)}` : ""}`;
  });
  return [head, ...(input.asks ? [input.asks] : []), ...lines, ...(changedMore ? [`And ${changedMore} more that changed: plannotator inbox coordinator inbox --state new`] : []), ...(sameMore ? [`${sameMore} ${sameMore === 1 ? "thread" : "threads"} with no change not shown: plannotator inbox coordinator list`] : []), "", COORDINATOR_WATCH_CLOSING].join("\n");
}

/** An ISO time without its milliseconds ("2026-12-04T09:00:00Z"). */
export const coordinatorIsoSeconds = (iso: string) => iso.replace(/\.\d{3}Z$/, "Z");

const two = (n: number) => String(n).padStart(2, "0");
/** A time in this computer's local time, in the form `remind --at` reads ("2026-12-04T09:00"; its seconds only when not 0). */
export function coordinatorLocalTime(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return iso;
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}T${two(d.getHours())}:${two(d.getMinutes())}${d.getSeconds() ? `:${two(d.getSeconds())}` : ""}`;
}

/**
 * One reminder's line in its wake (v2 §3c). `hit`: the thread and what happened there; else the time it was set for.
 * `dropped`: the thread it was on, which it no longer holds (this line is not in the plan).
 */
export function coordinatorReminderLine(input: { id: string; note: string | null; hit: { thread: CoordinatorWatchThread; detail: string } | null; at: string | null; dropped?: string }): string {
  const what = input.dropped
    ? `dropped, because you no longer coordinate ${input.dropped}.`
    : input.hit
      ? `${name(input.hit.thread)} (${input.hit.thread.id}) ${input.hit.detail}.`
      : `the time you set (${input.at ? coordinatorLocalTime(input.at) : "now"}) has come.`;
  const note = flat(input.note);
  return `Reminder ${input.id}: ${what}${note ? ` Your note: ${/[.!?]$/.test(note) ? note : `${note}.`}` : ""}`;
}

/** Which notice a watch note's body takes: a digest's and a reminder's bodies start as only they do. */
export function coordinatorWatchNoticeOf(body: string): string {
  if (body.startsWith("Reminder rem_")) return COORDINATOR_REMINDER_NOTICE;
  if (/^\d+ open threads?, \d+ changed since /.test(body)) return COORDINATOR_DIGEST_NOTICE;
  return COORDINATOR_WATCH_NOTICE;
}

const UNITS: readonly [string, number][] = [["d", 86_400_000], ["h", 3_600_000], ["m", 60_000], ["s", 1000]];
/** A duration as the commands take it ("90s", "45m", "3h", "2d"), in ms; null when it is not one. */
export function coordinatorDuration(text: string | null | undefined): number | null {
  const match = /^(\d{1,6})([smhd])$/.exec((text ?? "").trim());
  return match ? Number(match[1]) * UNITS.find(([unit]) => unit === match[2])![1] : null;
}
/** A duration as the commands print it ("30m"). */
export const coordinatorDurationWords = (ms: number) => {
  const [unit, size] = UNITS.find(([, size]) => ms >= size && ms % size === 0) ?? ["s", 1000];
  return `${Math.max(0, Math.round(ms / size))}${unit}`;
};

/** A held thread's state in a recap, as the commands name it (`list --state`). */
export type CoordinatorRecapState = "needs_person" | "stuck" | "working" | "in_review" | "merged" | "done" | "unknown";

/**
 * The recap under the person's words (v1 §5, v2's pointer and reminders), the plan's line exactly: its live threads
 * counted in the plan's five states (a thread whose state is not known, or done, is left out of the counts), its
 * started threads open, its reminders. "none open" when it holds none (not in the plan), with
 * the help command, since no `list` is worth running then.
 */
export function coordinatorRecap(input: { states: readonly CoordinatorRecapState[]; started: { open: number }; reminders: number }): string {
  const count = (...states: CoordinatorRecapState[]) => input.states.filter((s) => states.includes(s)).length;
  const started = `${input.started.open} started ${input.started.open === 1 ? "thread" : "threads"} open.`;
  const reminders = `${input.reminders} reminder${input.reminders === 1 ? "" : "s"} set.`;
  if (input.states.length === 0) return `[Threads you coordinate now: none open. ${started} ${reminders} Help: plannotator inbox coordinator --help]`;
  const needs = count("needs_person");
  return `[Threads you coordinate now: ${needs} ${needs === 1 ? "needs" : "need"} the person, ${count("stuck")} stuck, ${count("working")} working, ${count("in_review")} in review, ${count("merged")} merged or shipped. ${started} ${reminders} Each one: plannotator inbox coordinator list]`;
}
