/**
 * The words a coordinator reads from the Inbox's watch (experimental switch `coordinator`,
 * docs/agent-guides/inbox-coordinator.md): the batch's first and last line
 * (its lines: coordinator-batch.ts), the reminder's wake (v2 §3c) and the recap under the person's words (v1 §5 as v2 changed it). Read by the coordinator
 * only. Where the plan has words they are its words; the few it does not have are marked "not in the plan".
 *
 * Every piece of third-party text (a thread's name, a question, a failure's cause, a status line, a would-wonder
 * sentence) is quoted by `quoted`: one line, no control or direction characters, cut, and `\` and `"` escaped, so it
 * can never close its quotes and read as the Inbox's own words. Pure: no runtime APIs.
 */
import { INBOX_COORDINATOR_MANAGES } from "./connection";
import type { CoordinatorEvent } from "./coordinator-types";

/**
 * A manager, not a worker (the person, 2026-12-15: "coordinators need to coordinate. That's your job. You're the
 * manager ... If you jump in on something and get distracted, the ship's gonna crash"). In the guide and in the note a
 * chat gets when it becomes a coordinator; its short form is INBOX_COORDINATOR_MANAGES.
 */
export const COORDINATOR_MANAGES = `**You run the work; you don't do it.** Never change code, fix something or run tests or checks yourself, however small: start an agent for it, or \`tell\` the one that does your small jobs. That holds when no agent is free yet, when one is slow and when you already know the fix. Nothing you run yourself may take longer than a minute, because the person can't reach you while it runs. Anything longer goes to an agent, or to the background. Once it is handed out, end your turn: the Inbox wakes you when an agent finishes, asks or fails, and their next message reaches you at once. Never stay to wait for an agent or to look whether it is done. Yours are reading, deciding, answering, the words, and merging when that is your job; the checks before a merge go to an agent.

**When the person writes, answer first**, before any other command: one line in this chat that says you have it, what you understood and who is on it. They read the Inbox, so send it there (\`send_message\` with \`reply_to\` your chat; with no such tool, \`plannotator inbox call send_message '{"reply_to":"<chat id>","body":"…"}'\`): text you only write in your session never reaches them, and that goes for everything you tell them. "On it" alone says nothing: name the agent you are giving it to, or the next step. Then log it and hand it out.`;

/** A batch's first line (the wake's notice line: one line, under 300 characters). */
export const COORDINATOR_WATCH_NOTICE =
  "This is a notice from Plannotator Inbox: what the threads you coordinate did, not a message from the person. Act on what needs you, then make the lines the person sees true again. Speak in this chat only if they need to see something.";
/** A reminder's first line (v2 §3c). */
export const COORDINATOR_REMINDER_NOTICE =
  "This is a reminder you set in the Plannotator Inbox, not a message from the person. Do what your note says, then make what the person sees true; speak here only if they need it.";
/** The closing line of a batch. An id at the start of a line works in every command. */
export const COORDINATOR_WATCH_CLOSING = "[an id works in every command: plannotator inbox coordinator show <id> · done with it: plannotator inbox coordinator inbox handled <id> · help: plannotator inbox coordinator --help]";

/**
 * The Inbox's note to a chat's agent the moment the person makes the chat a coordinator (server
 * inbox-coordinator-made.ts): the whole body. Its wake takes the Inbox's plain notice line (INBOX_MOVED_WAKE_INSTRUCTION,
 * coordinator-words.ts), not COORDINATOR_WATCH_NOTICE: it is about no thread. Not in the plan (draft, 2026-12-05).
 */
const MADE_BY_PERSON = "The person made this chat a coordinator in their Plannotator Inbox";
const MADE_REST =
  ": you start and look after other threads for them from here. Run `plannotator inbox coordinator --help` now to read how, then wait for their words. When the person gives you a piece of work in this chat, log it with `plannotator inbox coordinator ask` in that same turn, right after your first line to them, with a description in `--details` (what they want, what is decided, what is left): one ask per unit of work that someone has to do and that can be finished (build, fix, design, look into it and report back). When they ask you a question, log that too once you have answered it: `--state complete --result \"<the answer>\" --answer <your reply's id>`. An answer to a question card, a comment, a correction or \"where are we?\" is neither: log nothing. Words that add to work already logged go to the agent doing it, not into a new ask, and one piece of work keeps one ask however often it comes up. \"Fix the login redirect on Safari\" is work; \"What happened to favicons?\" is a question: both are asks. Move each ask along: in-progress when its work starts, complete when it is done, with `--result` and `--answer <the id of your message that told them>`.\n\n" +
  COORDINATOR_MANAGES +
  "\n\n**Getting it done fast.** Your job is to get everything the person asks for done as quickly as it can be done well. No limits and no friction: give every separate piece of work its own agent right away and start them all at the same time, where the person's settings start them. On boat or any other cloud agent only when the person has said when and how to use it (their rules, or what they asked), and then as they said. Never queue work or hold it back to wait for another agent. Agents that touch the same code still all start at once; their changes merge one after another, and conflicts get resolved then. Changes merge by each project's own rules.";
export const COORDINATOR_MADE_NOTE = MADE_BY_PERSON + MADE_REST;
/** The same note when another agent made it for the person by command (`by`: that agent's name): never said to be the person's press. */
export const coordinatorMadeNote = (by: string | null): string => (by ? `Another agent of the person's (${by}) made this chat a coordinator for them in their Plannotator Inbox${MADE_REST}` : COORDINATOR_MADE_NOTE);
/** Either of the two, whatever follows it. */
export const isCoordinatorMadeNote = (body: string): boolean => body.startsWith(COORDINATOR_MADE_NOTE) || (body.startsWith("Another agent of the person's (") && body.includes(MADE_REST));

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

const name = (t: CoordinatorWatchThread) => quoted(t.name || t.id, 80);
/** At most this many of the person's messages named by id in the asks line. */
export const COORDINATOR_ASKS_LINE_IDS = 5;

/** Agents still on an older Plannotator: the Inbox reloads each when something is next sent to it. */
export function coordinatorOldPluginLine(threads: readonly string[]): string {
  const more = threads.length > 8 ? ` and ${threads.length - 8} more` : "";
  return `On an older Plannotator: ${threads.slice(0, 8).join(", ")}${more}. Each reloads by itself right before your next message to it.`;
}

/**
 * The asks line under a check's head line and a reminder's lines (the person, 2026-12-15: the coordinator "should know,
 * and get reminders if it needs them, that the user still has asks that are in progress"): the person's messages since
 * the last check that no ask points at. Null when there are none. Which open goals look settled is the batch's "Goals to
 * check" part (coordinator-goal-flags.ts), which took the place of a count of the open ones (2026-12-16).
 */
export function coordinatorAsksLine(check: { unlogged: readonly string[] }): string | null {
  const n = check.unlogged.length;
  if (n === 0) return null;
  const shown = check.unlogged.slice(0, COORDINATOR_ASKS_LINE_IDS).join(", ");
  const more = n > COORDINATOR_ASKS_LINE_IDS ? ` and ${n - COORDINATOR_ASKS_LINE_IDS} more` : "";
  return `Asks: The person wrote ${n === 1 ? "a message" : `${n} messages`} here since the last check that no ask points at: ${shown}${more}. If ${n === 1 ? "it gives you a new piece of work or asks you something" : "any of them gives you a new piece of work or asks you something"}, log it with \`plannotator inbox coordinator ask\` (a question you answered: complete, with \`--result\` and \`--answer\`). ${n === 1 ? "If it is an answer, a comment or more on something already logged" : "If they are answers, comments or more on something already logged"}, do nothing. ${n === 1 ? "It is" : "They are"} not named again.`;
}

/** A message of the person's that waited this long for a first answer, or one command this long, is a slip. */
export const COORDINATOR_SLIP_MS = 2 * 60_000;
/** Files named in the slip line. */
const SLIP_FILES = 2;

/**
 * One sentence in a note that goes anyway, only when it slipped since the last one: a message of the person's waited past
 * `COORDINATOR_SLIP_MS` for a first answer, it sat in one command that long, or it changed a project's files. Null otherwise.
 */
export function coordinatorSlipLine(slips: { waited: readonly { id: string; ms: number }[]; command_ms: number | null; files: readonly string[] }, age: (ms: number) => string): string | null {
  const did: string[] = [];
  const { waited } = slips;
  if (waited.length > 0) {
    const longest = waited.reduce((a, b) => (b.ms > a.ms ? b : a));
    const more = waited.length - 1;
    did.push(`the person's message ${longest.id} waited ${age(longest.ms)} for your first answer${more ? ` and ${more} more of theirs waited too` : ""}`);
  }
  if (slips.command_ms !== null) did.push(`you were in one command for ${age(slips.command_ms)}`);
  if (slips.files.length > 0) {
    const more = slips.files.length - SLIP_FILES;
    did.push(`you changed ${slips.files.slice(0, SLIP_FILES).map((file) => quoted(file, 60)).join(" and ")}${more > 0 ? ` and ${more} more ${more === 1 ? "file" : "files"}` : ""} yourself`);
  }
  if (did.length === 0) return null;
  const facts = did.length > 2 ? `${did.slice(0, -1).join(", ")} and ${did.at(-1)}` : did.join(" and ");
  return `You run the work, you don't do it: since the last note ${facts}.`;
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

const ALL_CAME: Partial<Record<CoordinatorEvent, string>> = { finished: "have finished", pr_merged: "have their PRs merged", checks_done: "have their checks done", pr_opened: "have a PR open", asked: "have asked something", answered: "have an answer", stopped: "have stopped", failed: "have failed", person_wrote: "have words from the person" };
/** The line of a reminder for several threads, once all of them came to its event. */
export function coordinatorGroupReminderLine(input: { id: string; note: string | null; on: CoordinatorEvent; count: number }): string {
  const note = flat(input.note);
  return `Reminder ${input.id}: all ${input.count} threads ${ALL_CAME[input.on] ?? "are there"}.${note ? ` Your note: ${/[.!?]$/.test(note) ? note : `${note}.`}` : ""}`;
}

/** Which notice a watch note's body takes: a reminder's body starts as only it does. */
export function coordinatorWatchNoticeOf(body: string): string {
  if (body.startsWith("Reminder rem_")) return COORDINATOR_REMINDER_NOTICE;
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
export type CoordinatorRecapState = "needs_person" | "stuck" | "working" | "in_review" | "merged" | "done" | "quiet" | "unknown";

/**
 * The recap under the person's words (v1 §5, v2's pointer and reminders), the plan's line exactly: its live threads
 * counted in the plan's five states (a thread whose state is not known, done, or in Quiet, is left out of the counts), its
 * started threads open, its reminders. "none open" when it holds none (not in the plan), with
 * the help command, since no `list` is worth running then.
 */
export function coordinatorRecap(input: Parameters<typeof recapCounts>[0] & { /** It has agents to hand work to. */ manages?: boolean }): string {
  return input.manages ? `[${INBOX_COORDINATOR_MANAGES}]\n\n${recapCounts(input)}` : recapCounts(input);
}

function recapCounts(input: { states: readonly CoordinatorRecapState[]; started: { open: number }; reminders: number; /** Threads with something in its own inbox it was never shown. */ fresh?: number }): string {
  const count = (...states: CoordinatorRecapState[]) => input.states.filter((s) => states.includes(s)).length;
  const started = `${input.started.open} started ${input.started.open === 1 ? "thread" : "threads"} open.`;
  const reminders = `${input.reminders} reminder${input.reminders === 1 ? "" : "s"} set.`;
  if (input.states.length === 0) return `[Threads you coordinate now: none open. ${started} ${reminders} Help: plannotator inbox coordinator --help]`;
  const needs = count("needs_person");
  return `[Threads you coordinate now: ${needs} ${needs === 1 ? "needs" : "need"} the person, ${count("stuck")} stuck, ${count("working")} working, ${count("in_review")} in review, ${count("merged")} merged or shipped. ${started} ${reminders} Each one: plannotator inbox coordinator list${input.fresh ? ` · new in your inbox: ${input.fresh} ${input.fresh === 1 ? "thread" : "threads"}: plannotator inbox coordinator inbox --state new` : ""}]`;
}
