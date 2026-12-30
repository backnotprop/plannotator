/**
 * What a held thread did, as items of its coordinator's own inbox (coordinator-items.ts), read from what the Inbox keeps
 * anyway (coordinator-watch.ts). Pure, and the same answer each time it is read: an item is told apart by its thread,
 * kind and key, so the watch may read a thread as often as it likes.
 *
 * Unlike the watch's news (one state a thread), each thing is an item of its own: two questions asked between two
 * looks are two, and a report written after the work finished is not hidden by the finish.
 *
 * Left out: a permission prompt, the coordinator's own words and its own stop. Its own answers are items (`by: "you"`,
 * with its why), so what was decided in its threads is in one place, whoever decided it.
 */
import { INBOX_HOST_NAMES, isInboxCoordinatorPick, isInboxNote, type InboxMessageWire, type InboxQuestion, type InboxRun, isPersonAuthor } from "@plannotator/core/inbox-types";
import type { QuestionAnswer } from "@plannotator/core/question-block";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { COORDINATOR_ITEM_KEEP_MS, type CoordinatorItem, type CoordinatorItemInput, type CoordinatorItemKind } from "./coordinator-items";
import { activePulls, ageWords, answeredAt, doingOf, questionId, waiting, type CoordinatorThreadIn } from "./coordinator-view";
import { COORDINATOR_REPORT_MS, coordinatorMovedAt, coordinatorWatchThread, type CoordinatorWatchRead } from "./coordinator-watch";
import { quoted } from "./coordinator-watch-words";

/** The longest first sentence of a report an item carries. */
export const COORDINATOR_SAID_MAX = 140;

const ms = (iso: string | null | undefined) => {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : 0;
};
const cut = (text: string, max: number) => {
  const chars = Array.from(text);
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : text;
};
const permissionPrompt = (m: InboxMessageWire) => m.author.kind === "agent" && isInboxPermissionSession(m.author.session);
const agentWords = (m: InboxMessageWire) => m.author.kind === "agent" && !isInboxNote(m) && !m.launch_note && !permissionPrompt(m);
const personWords = (m: InboxMessageWire) => isPersonAuthor(m.author) && !isInboxNote(m) && !m.coordinator_note && !m.ack_of;

/**
 * The point of a report: its first sentence, as plain words. Agents start one with what matters ("Ready to merge at
 * e8fb5b5dae."), so an item that carries it often needs no read. A title goes before the sentence under it, and a
 * first sentence too short to say anything ("Done.") takes the next one along.
 */
export function reportPoint(body: string): string | null {
  const lines = body
    .replace(/^(```|~~~)[\s\S]*?^\1.*$/gm, "")
    .replace(/^:::[a-z][\s\S]*?^:::\s*$/gm, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /[\p{L}\p{N}]/u.test(line));
  if (lines.length === 0) return null;
  const title = /^#{1,6}\s+(.*)$/.exec(lines[0]!)?.[1]?.replace(/[:.]+$/, "") ?? null;
  const sentences = (title === null ? lines : lines.slice(1))
    .slice(0, 3)
    .map((line) => line.replace(/^(?:[-*+>]|\d+[.)])\s+/, "").replace(/(\*\*|__|`)/g, ""))
    .flatMap((line) => line.match(/.+?[.?!](?=\s|$)|.+$/g) ?? [])
    .map((sentence) => sentence.trim())
    .filter(Boolean);
  let said = sentences[0] ?? "";
  for (let i = 1; i < sentences.length && said.length < 24; i++) said = `${said} ${sentences[i]}`;
  const whole = title ? (said ? `${title}: ${said}` : title) : said;
  return whole ? cut(whole, COORDINATOR_SAID_MAX) : null;
}

/** The longest part of an answer an item quotes: a pick, the person's words or note, the coordinator's why. */
const ANSWER_PART = 120;

/** What an answer said, each part of it quoted: the picks, words or skip, then the note. */
function answerWords(q: InboxQuestion): string | null {
  if (q.answered_in_reply) return `in their reply: ${quoted(q.answered_in_reply.quote, ANSWER_PART)}`;
  const a: QuestionAnswer | null = q.answer;
  if (!a) return null;
  const said = a.skipped ? ["skipped"] : [...(a.selected ?? []), a.other, a.text].filter((w): w is string => !!w?.trim()).map((w) => quoted(w, ANSWER_PART));
  const note = a.note?.trim() ? `. Note: ${quoted(a.note, ANSWER_PART)}` : "";
  return said.length || note ? `${said.join(", ") || "no pick"}${note}` : null;
}

/** A subagent of the thread's agent that ended (packages/server/inbox-subagent-ends.ts). */
export interface CoordinatorSubagentEnd {
  address: string;
  name: string;
  state: "done" | "failed" | "stopped";
  /** What it handed back. */
  report: string | null;
  at: number;
}
const SUBAGENT_ENDED = { done: "finished", failed: "failed", stopped: "was stopped" } as const;

/** An agent with nothing to do this long is `idle`: its coordinator closes it (owner, 2026-12-18: "not fine when they're just sitting there doing nothing"). */
export const COORDINATOR_IDLE_MS = 30 * 60_000;

/**
 * Its agent still runs with nothing to do, where `close` ends it: the thread is marked done, or the Inbox started its
 * agent and it only waits on the person's answer (their reply starts it again). The key is the session and when the
 * thread last moved, so each idle stretch is one item. Null: it has something to do, or `close` would not take it.
 */
export function coordinatorIdleKey(t: CoordinatorThreadIn): { key: string; moved: number; waits: boolean } | null {
  const agent = t.agent;
  if (!agent?.live || agent.state === "ended" || agent.launch?.run === "stopped" || !t.agentHere || t.stopped || t.failed) return null;
  const { doing, blocked_on } = doingOf(t);
  // A permission prompt waits mid-turn: not idle.
  const prompt = t.thread?.messages.some((m) => permissionPrompt(m) && m.questions?.some((q) => q.state === "open")) ?? false;
  const waits = !t.entry.done_at && doing === "blocked" && blocked_on === "the person's answer" && !!agent.launch && !prompt;
  if (!waits && (!t.entry.done_at || doing !== "idle")) return null;
  const moved = coordinatorMovedAt(t);
  return { key: `${agent.session}@${moved}`, moved, waits };
}

/** The `idle` item of a thread whose agent has had nothing to do for `COORDINATOR_IDLE_MS`; null otherwise. */
export function coordinatorIdleItem(t: CoordinatorThreadIn, now: number): CoordinatorItemInput | null {
  const idle = coordinatorIdleKey(t);
  if (!idle || now - idle.moved < COORDINATOR_IDLE_MS) return null;
  const named = coordinatorWatchThread(t);
  const host = t.agent?.host ?? t.owner?.host ?? null;
  return { kind: "idle", key: idle.key, at: idle.moved + COORDINATOR_IDLE_MS, thread: t.entry.thread_id, name: named.name, project: named.project, agent: named.agent ?? (host && Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : null), detail: `nothing to do for ${ageWords(now - idle.moved)}, ${idle.waits ? "waits on the person's answer" : "finished"}` };
}

/** The person had it put under the coordinator (`coordinators join`): told once, as one it started from then on. */
export function coordinatorHandedItem(t: CoordinatorThreadIn): CoordinatorItemInput {
  const named = coordinatorWatchThread(t);
  const host = t.agent?.host ?? t.owner?.host ?? null;
  const at = t.entry.handed_at!;
  return { kind: "handed", key: at, at: Date.parse(at), thread: t.entry.thread_id, name: named.name, project: named.project, agent: named.agent ?? (host && Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : null), detail: "the person put this thread under you; look after it as one you started" };
}

/** What one look knows of a thread besides its own records. */
export interface CoordinatorItemLook {
  read: CoordinatorWatchRead;
  run: InboxRun | null;
  now: number;
  /** When the watch first saw its current stop, finish or failure. Undefined: none, or not sure yet (the Inbox just started). */
  endedAt: number | undefined;
  /** It is an item already: nothing of it is read again. */
  has: (kind: CoordinatorItemKind, key: string) => boolean;
  /** An item of the thread already carries this message's words. */
  carried: (messageId: string) => boolean;
  /** Its agent's subagents that ended. Absent: none. */
  subagentEnds?: readonly CoordinatorSubagentEnd[];
}

/** The items the thread shows now that are not kept yet, oldest first. Nothing from before the coordinator held it. */
export function coordinatorItemsOf(t: CoordinatorThreadIn, look: CoordinatorItemLook): CoordinatorItemInput[] {
  const { read, run, now, endedAt } = look;
  const messages = t.thread?.messages ?? [];
  // What is older than a handled item is kept for may have been dropped already: it is not told a second time.
  const since = Math.max(ms(t.entry.added_at), now - COORDINATOR_ITEM_KEEP_MS);
  const named = coordinatorWatchThread(t);
  const host = t.agent?.host ?? t.owner?.host ?? null;
  const steps = named.steps ? `${named.steps.done}/${named.steps.total} steps` : null;
  const pulls = activePulls(t);
  const prWords = pulls.slice(0, 3).map((p) => `PR ${p.label} ${p.state}${p.checks ? `, checks ${p.checks}` : ""}`).join("; ") + (pulls.length > 3 ? `; ${pulls.length - 3} more PRs` : "");
  const where = [steps, prWords].filter(Boolean).join(", ");
  const items: CoordinatorItemInput[] = [];
  const add = (kind: CoordinatorItemKind, key: string, at: number, detail: string, message?: InboxMessageWire, words?: string | null, decision: Pick<CoordinatorItemInput, "answer" | "by"> = {}) => {
    if (at <= since || look.has(kind, key)) return;
    const said = message ? reportPoint(message.body ?? "") : null;
    items.push({ kind, key, at, thread: t.entry.thread_id, name: named.name, project: named.project, agent: named.agent ?? (host && Object.hasOwn(INBOX_HOST_NAMES, host) ? INBOX_HOST_NAMES[host]! : null), detail, ...(said ? { said } : {}), ...(message ? { message: message.id } : {}), ...(words?.trim() ? { words } : {}), ...decision });
  };
  const asked = (q: InboxQuestion, m: InboxMessageWire, action: boolean) => {
    if (waiting(q)) add(q.stopped ? "blocked" : "question", questionId({ message_id: q.message_id ?? m.id, key: q.key }), ms(m.alerted?.at ?? m.created_at), `${action ? "to do: " : ""}${q.prompt}`);
    if (!action) decided(q);
  };
  /**
   * What was decided on a question: one `answered` item per answer, keyed by the question (as before the answer was in
   * it, so one kept then is not told again), and a take-back of one it was told of. Each take-back and each answer after
   * one has a key of its own, counted from the items it has, so every turn is told once.
   */
  const decided = (q: InboxQuestion) => {
    const id = questionId(q);
    let back = 0;
    while (look.has("answered", `${id} taken back ${back + 1}`)) back += 1;
    const key = back ? `${id} again ${back}` : id;
    if ((q.state === "sent" || q.state === "answered_in_reply") && !(q.answer?.skipped && q.sent_reply_id === null)) {
      const own = q.state === "sent" && isInboxCoordinatorPick(q.picked_by);
      const why = own ? messages.find((m) => m.id === q.sent_reply_id)?.coordinator_note?.why : null;
      const reason = typeof why === "string" && why.trim() ? ` because ${quoted(why, ANSWER_PART)}` : "";
      const said = answerWords(q);
      add("answered", key, ms(answeredAt(t, q)), q.prompt, undefined, undefined, { ...(said || reason ? { answer: `${said ?? "answered"}${reason}` } : {}), ...(own ? { by: "you" as const } : {}) });
    } else if (waiting(q) && look.has("answered", key)) {
      add("answered", `${id} taken back ${back + 1}`, now, q.prompt, undefined, undefined, { answer: "taken back" });
    }
  };
  for (const m of messages) {
    if (permissionPrompt(m) || m.alert_held_until) continue;
    for (const q of m.questions ?? []) asked(q, m, false);
    for (const a of m.actions ?? []) asked(a, m, true);
    if (m.machine_note) add("machine", m.id, ms(m.created_at), m.body ?? "");
    if (personWords(m)) add("person", m.id, ms(m.created_at), m.body ?? "");
  }
  for (const p of pulls) {
    add("opened", p.key, ms(p.added_at), `PR ${p.label}`);
    if (p.state === "merged") add("merged", p.key, ms(p.read_at), `PR ${p.label}`);
    else if (p.checks === "failing" || p.checks === "passing") add(p.checks === "failing" ? "checks" : "passing", `${p.key} ${p.checks_at ?? ""}`, ms(p.checks_at), `PR ${p.label}`);
  }
  const last = [...messages].reverse().find(agentWords);
  // A run line with no time has the same key every time: the moment it was first seen tells two such ends apart.
  const endKey = read.key.endsWith("@") ? `${read.key}${endedAt ?? ""}` : read.key;
  if (read.state === "failed" && endedAt !== undefined) add("failed", endKey, ms(run?.since) || endedAt, run?.cause ?? "", last);
  if (read.state === "stopped" && endedAt !== undefined) add("stopped", endKey, endedAt, [run?.stopped_by_person ? "by the person" : null, where].filter(Boolean).join(", "), last);
  // Its steps are all done. A merge is an item of its own, so it is no second finish; a tell it answered since is.
  if (read.state === "finished" && endedAt !== undefined && named.steps && named.steps.done >= named.steps.total) add("finished", `${named.steps.total} steps${/ after \S+$/.exec(read.key)?.[0] ?? ""}`, endedAt, where, last);
  if (read.state === "silent") add("silent", read.key, now, ["nothing new for 30 min", steps].filter(Boolean).join(", "));
  if (read.state === "stale") add("stale", read.key, now, ["nothing new for 3 h", steps].filter(Boolean).join(", "));
  // Its last word, once its agent rests: also when the work already counted as finished.
  const newest = [...messages].reverse().find((m) => !isInboxNote(m) && !m.ack_of);
  if ((read.state === "reported" || read.state === "finished" || read.state === "stale") && last && newest?.id === last.id && now - ms(last.created_at) >= COORDINATOR_REPORT_MS && !look.carried(last.id) && !items.some((i) => i.message === last.id)) add("report", last.id, ms(last.created_at), where, last);
  // The time is in the key: one that was told to go on ends again, and its address is the same.
  for (const end of look.subagentEnds ?? []) add("subagent", `${end.address}@${end.at}`, end.at, `its subagent ${quoted(end.name, 60)} ${SUBAGENT_ENDED[end.state]}`, undefined, end.report);
  const idle = coordinatorIdleItem(t, now);
  if (idle && idle.at > since && !look.has("idle", idle.key)) items.push(idle);
  return items.sort((a, b) => a.at - b.at);
}

/** Whether an item has settled itself: its question has an answer, its agent runs again, it moved again, its checks are no longer failing, its agent wrote since its subagent ended, its idle agent closed or did something. */
export function coordinatorItemSettled(item: Pick<CoordinatorItem, "kind" | "key">, t: CoordinatorThreadIn, read: CoordinatorWatchRead): boolean {
  if (item.kind === "question" || item.kind === "blocked") {
    if (!t.thread) return false;
    const at = item.key.lastIndexOf("/");
    const m = t.thread.messages.find((one) => one.id === item.key.slice(0, at));
    const q = [...(m?.questions ?? []), ...(m?.actions ?? [])].find((one) => one.key === item.key.slice(at + 1));
    return !q || !waiting(q);
  }
  if (item.kind === "subagent") {
    const at = Number(item.key.slice(item.key.lastIndexOf("@") + 1));
    return !!t.thread?.messages.some((m) => agentWords(m) && m.author.kind === "agent" && !m.author.subagent && ms(m.created_at) > at);
  }
  if (item.kind === "failed" || item.kind === "stopped") return read.live === true;
  if (item.kind === "idle") return coordinatorIdleKey(t)?.key !== item.key;
  if (item.kind === "silent" || item.kind === "stale") return (read.state !== "silent" && read.state !== "stale") || (read.state === item.kind && read.key !== item.key);
  if (item.kind === "checks") return !!t.row && !activePulls(t).some((p) => p.checks === "failing" && p.state !== "merged" && item.key.startsWith(`${p.key} `));
  return false;
}
