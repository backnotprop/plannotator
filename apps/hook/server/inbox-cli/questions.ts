/**
 * `plannotator inbox questions …` and `plannotator inbox plans …`: what waits on the person, on this computer and on
 * linked ones, as Decide shows it (`GET /api/inbox/decisions?machines=1`) and as a thread holds it (`GET threads/:id`).
 *
 * An agent reads every question, action item and plan. It writes only its own: ask, replace, withdraw, and mark an
 * action item it saw done, each through `send_message` (inbox-cli/tool.ts), so the tool's and the store's rules decide
 * here and on a linked computer. No verb answers a question or starts a plan: those are the person's (and their
 * coordinator's, `coordinator answer|plan`), so an agent cannot answer its own by any name or computer through here.
 */

import { inboxPlanStates, parseInboxPlanBlock } from "@plannotator/core/inbox-actions";
import { isInboxNote, type InboxQuestion, isPersonAuthor } from "@plannotator/core/inbox-types";
import { inboxQuestionWaitsOnPerson } from "@plannotator/core/inbox-questions";
import { type Command, type Ctx, type Kind, localTime, type Parsed, refuse } from "./commands";
import { threadShape, THREADS_KIND, type ThreadRef } from "./threads";

/** A thing named on the command line: a thread (`ask`, `--thread`), or a question or plan by its id, with its thread when known. */
export interface Target {
  thread: ThreadRef | null;
  id: string;
}

type Author = { kind?: string; host?: string | null; session?: string | null; name?: string | null };
type Message = { id: string; created_at?: string; author: Author; body: string; questions?: InboxQuestion[]; plan_result?: { message_id: string; outcome: string; comments: number; at: string } | null; reask?: string[]; to?: { host?: string | null; session?: string | null } | null };

/** A question or action item where it lives. */
interface Found {
  question: InboxQuestion;
  message: Message;
  thread: ThreadRef;
  /** Decide's picture and file names, when Decide listed it. */
  files?: string[];
  /** Every message of its thread, when it was read whole (show, replace, withdraw, done). */
  messages?: Message[];
}

/** A question as every command prints it (`--json`), the same in list, show and each change's answer. */
export interface QuestionShape {
  id: string;
  /** The id that replaces it on purpose once the person has touched it: `<id>@<revision>`. */
  ref: string;
  kind: "question" | "action";
  prompt: string;
  context: string | null;
  choices: { label: string; description: string | null; picture: string | null }[];
  recommendation: string | null;
  why: string | null;
  pictures: string[];
  /** What the agent cannot go on with until it is answered (`Stopped:`), and the work it holds up (`Holds up:`). */
  stopped: string | null;
  holds_up: string[];
  state: string;
  answer: { picked: string[]; other: string | null; text: string | null; note: string | null; skipped: boolean } | null;
  picked_by: string | null;
  asked_by: { host: string | null; session: string | null; name: string | null };
  asked_at: string | null;
  replaced_by: string | null;
  thread: { id: string; name: string };
  computer: string | null;
}

const nameOf = (t: ThreadRef) => threadShape(t).name;
const labelOf = (t: ThreadRef) => (t.computer.self || !t.computer.name ? nameOf(t) : `${nameOf(t)} on ${t.computer.name}`);
const one = (text: string, max: number) => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

export function questionShape({ question: q, message, thread, files }: Found): QuestionShape {
  const answer = q.answer as (InboxQuestion["answer"] & { other?: string; text?: string; note?: string; skipped?: boolean }) | null;
  const action = q.action_result as { outcome?: string; note?: string } | null | undefined;
  const pictures = [...new Set([...(q.shows?.kind === "image" ? [q.shows.src] : []), ...(q.looks ?? []).filter((l) => l.kind === "image").map((l) => l.src), ...q.choices.flatMap((c) => (c.image ? [c.image.src] : [])), ...(files ?? [])])];
  return {
    id: `${q.message_id}/${q.key}`,
    ref: `${q.message_id}/${q.key}@${q.revision}`,
    kind: q.kind === "action" ? "action" : "question",
    prompt: q.prompt,
    context: q.context,
    choices: q.choices.map((c) => ({ label: c.label, description: c.description, picture: c.image?.src ?? null })),
    recommendation: q.recommendation,
    why: q.why ?? null,
    pictures,
    stopped: q.stopped ?? null,
    holds_up: [...(q.holds_up ?? [])],
    state: q.state,
    answer: answer
      ? { picked: answer.selected ?? [], other: answer.other ?? null, text: answer.text ?? null, note: answer.note ?? null, skipped: answer.skipped === true }
      : action?.outcome
        ? { picked: [action.outcome], other: null, text: null, note: action.note ?? null, skipped: action.outcome === "skipped" }
        : null,
    picked_by: q.picked_by ? (q.picked_by.name ?? "the person") : null,
    asked_by: { host: message.author.host ?? null, session: message.author.session ?? null, name: message.author.name ?? null },
    asked_at: message.created_at ?? null,
    replaced_by: q.superseded_by ? `${q.superseded_by.message_id}${q.superseded_by.key ? `/${q.superseded_by.key}` : ""}` : null,
    thread: { id: thread.row.thread_id, name: nameOf(thread) },
    computer: thread.computer.name,
  };
}

const answerWords = (s: QuestionShape) => (s.answer ? (s.answer.skipped ? "skipped" : [...s.answer.picked, s.answer.other, s.answer.text].filter(Boolean).join(", ")) : "");

/** One line of a list, under 160 characters. */
function lineOf(f: Found): string {
  const s = questionShape(f);
  const who = s.asked_by.name ?? s.asked_by.host ?? "agent";
  const picked = s.answer ? `  ${s.state === "picked" ? "picked" : "answer"}: ${one(answerWords(s), 30)}` : "";
  const blocks = s.stopped ? "  stops the agent" : s.holds_up.length ? `  holds up ${one(s.holds_up.join(", "), 30)}` : "";
  return `${s.id}  ${s.kind === "action" ? "action " : ""}${s.state}  "${one(s.prompt, 60)}"  (${one(labelOf(f.thread), 40)}, ${who})${blocks}${picked}`.slice(0, 159);
}

/** The thread's messages as its computer serves them; [] when it does not answer. */
async function messagesOf(ctx: Ctx<Target>, thread: ThreadRef): Promise<Message[]> {
  const read = (await ctx.get({ thread, id: thread.row.thread_id }, "threads/:id"))?.thread as { messages?: unknown } | undefined;
  return (Array.isArray(read?.messages) ? read.messages : []) as Message[];
}

async function questionsOfThread(ctx: Ctx<Target>, thread: ThreadRef): Promise<Found[]> {
  const messages = await messagesOf(ctx, thread);
  return messages.flatMap((message) => (message.questions ?? []).map((question) => ({ question, message, thread, messages })));
}

/** A row whose thread holds a question still waiting on the person: open, or picked and not sent. */
const asksOpen = (t: ThreadRef) => (t.row.questions?.open ?? 0) + (t.row.questions?.picked ?? 0) > 0;

const threadsOf = (ctx: Ctx<Target>) => ctx.listed.flatMap((t) => (t.thread ? [t.thread] : []));

/**
 * Every question and action item waiting on the person, as Decide lists them (a snoozed thread's wait with it), on
 * the computers asked. An Inbox with Decide turned off: read from the threads whose row counts an open question.
 */
async function waiting(ctx: Ctx<Target>): Promise<Found[]> {
  const threads = threadsOf(ctx);
  const byId = new Map(threads.map((t) => [t.row.thread_id, t]));
  const answer = await ctx.read("/api/inbox/decisions?machines=1");
  const decisions = answer.status === 200 && Array.isArray(answer.body?.decisions) ? (answer.body!.decisions as { question: InboxQuestion; message: { id: string; created_at: string; author: Author }; thread: { id: string }; pictures?: { inline?: { name: string }[]; attachments?: { name: string }[] } }[]) : null;
  if (decisions) {
    return decisions.flatMap((d) => {
      const thread = byId.get(d.thread.id);
      const files = [...(d.pictures?.inline ?? []), ...(d.pictures?.attachments ?? [])].map((p) => p.name);
      return thread ? [{ question: d.question, message: { ...d.message, body: "" }, thread, files }] : [];
    });
  }
  const asking = threads.filter(asksOpen);
  return (await Promise.all(asking.map((t) => questionsOfThread(ctx, t)))).flat().filter((f) => inboxQuestionWaitsOnPerson(f.question));
}

const QUESTION_ID = /^([A-Za-z0-9_]+)\/([^/@\s]+)(?:@(\d+))?$/;

/** The thread of a question or plan named by id: the one named, else the one Decide or a waiting row holds it in. */
async function threadFor(ctx: Ctx<Target>, target: Target, a: Parsed<Target>, messageId: string, plan: boolean): Promise<ThreadRef> {
  const asked = a.flags.get("--thread");
  if (typeof asked === "string") return THREADS_KIND.find(threadsOf(ctx), asked, [], ctx.self);
  if (target.thread) return target.thread;
  if (!plan) {
    const open = (await waiting(ctx)).find((f) => f.question.message_id === messageId);
    if (open) return open.thread;
  }
  for (const thread of threadsOf(ctx).filter((t) => (plan ? t.row.plan_waiting : asksOpen(t)))) {
    if ((await messagesOf(ctx, thread)).some((m) => m.id === messageId)) return thread;
  }
  return refuse(plan ? "plan_not_found" : "question_not_found", `No ${plan ? "plan" : "question"} ${target.id} waits on the person. One already answered: add --thread <thread> (its id is in '${ctx.self} inbox ${plan ? "plans" : "questions"} list --thread <thread>').`, plan ? "plan" : "question");
}

/** The question or action item a ref names, read whole from its thread. */
async function locate(ctx: Ctx<Target>, a: Parsed<Target>): Promise<Found & { revision: string | null }> {
  const target = a.refs[0]!;
  const parts = QUESTION_ID.exec(target.id);
  if (!parts) return refuse("usage", `${target.id} is not a question's id: <message id>/<key>, as '${ctx.self} inbox questions list' prints it.`, "question");
  const [, messageId, key, revision] = parts;
  const thread = await threadFor(ctx, target, a, messageId!, false);
  const found = (await questionsOfThread(ctx, thread)).find((f) => f.question.message_id === messageId && f.question.key === key);
  if (!found) return refuse("question_not_found", `${labelOf(thread)} has no question ${messageId}/${key}.`, "question");
  return { ...found, revision: revision ?? null };
}

/**
 * Only the asking agent replaces, withdraws or marks its own: the session that asked (its host and session, by
 * `--session` or its shell), or the session the person's Re-ask handed it to when that one had ended (the note's `to`).
 */
function ownOnly(ctx: Ctx<Target>, f: Found, verb: string): void {
  const session = typeof ctx.by?.session === "string" ? ctx.by.session : null;
  const host = typeof ctx.by?.host === "string" ? ctx.by.host : null;
  if (!session) refuse("session_unknown", `${verb} is for the agent that asked, and this shell names no session. Pass --session <host>:<id>. Nothing changed.`);
  const is = (who: { host?: string | null; session?: string | null } | null | undefined) => !!who && who.session === session && (who.host ?? null) === host;
  const id = `${f.question.message_id}/${f.question.key}`;
  const handed = (f.messages ?? []).some((m) => isPersonAuthor(m.author) && (m.reask ?? []).includes(id) && is(m.to));
  if (!is(f.message.author) && !handed) {
    const who = f.message.author.name ?? f.message.author.host ?? "another agent";
    refuse("not_yours", `${f.question.message_id}/${f.question.key} was asked by ${who} (${f.message.author.session ?? "no session"}), not by ${session}. Only the agent that asked may ${verb} it. Nothing changed.`, "question");
  }
}

/**
 * A plain id on a question the person has picked and not sent: refused here, whatever the store or a linked computer's
 * older Inbox would do, since withdrawing or replacing it drops their pick. Named with its @<revision>, it is on purpose.
 */
function keepsPick(ctx: Ctx<Target>, f: Found & { revision: string | null }, verb: string): void {
  if (f.revision !== null || f.question.state !== "picked") return;
  const s = questionShape(f);
  refuse("picked", `${s.id} has the person's pick, not sent yet: ${answerWords(s) || "an answer"}. It still waits on them, and to ${verb} it drops that pick. Leave it, or add what you meant as a reply: ${ctx.self} inbox call send_message '{"reply_to":"${f.question.message_id}","body":"…"}'. To ${verb} it on purpose, name it ${s.ref}. Nothing changed.`, "question");
}

/**
 * A `Replaces:` line in a block (`--body`) naming a picked question without its @<revision>: refused here too, so an
 * older Inbox on a linked computer, which would replace it, never drops the pick (anyone's: the line may name any).
 */
async function replacesKeepPicks(ctx: Ctx<Target>, thread: ThreadRef, body: string): Promise<void> {
  const refs = [...body.matchAll(/^[ \t]*Replaces:[ \t]*(.+)$/gm)].flatMap((m) => m[1]!.split(/[\s,]+/)).filter((r) => r && !r.includes("@"));
  if (!refs.length) return;
  const all = await questionsOfThread(ctx, thread);
  for (const ref of refs) {
    const [messageId, key] = ref.split("/");
    const f = all.find((x) => x.question.message_id === messageId && (key ? x.question.key === key : true) && x.question.state === "picked");
    if (f) keepsPick(ctx, { ...f, revision: null }, "replace");
  }
}

/** A question block from the flags, or the markdown given whole with --body (`-` reads stdin). */
async function blockOf(a: Parsed<Target>): Promise<string> {
  const flag = (name: string) => (typeof a.flags.get(name) === "string" ? String(a.flags.get(name)) : null);
  const body = flag("--body");
  if (body !== null) return body === "-" ? await Bun.stdin.text() : body;
  const choices = a.words.slice(1);
  const lines = [a.flags.has("--multi") ? ":::question-multi" : ":::question", a.words[0]!];
  const context = flag("--context");
  if (context) lines.push("", context);
  const shows = flag("--shows");
  if (shows) lines.push("", `Shows: ![${shows.split("/").pop()}](${shows})`);
  if (choices.length) lines.push("", ...choices.map((c) => `- [ ] ${c}`));
  const recommend = flag("--recommend");
  if (recommend) lines.push("", `Recommended: ${recommend}`);
  const why = flag("--why");
  if (why) lines.push(`Why: ${why}`);
  lines.push(":::");
  return lines.join("\n");
}

const ASK_FLAGS = ["--context", "--shows", "--recommend", "--why", "--body", "--key"];
const ASK_ARGS = '"<prompt>" ["<choice>"...] [--recommend <choice>] [--why <text>] [--context <text>] [--shows <picture>] [--multi] | --body <markdown | ->';
const askCheck = (a: Parsed<Target>) => (a.flags.has("--body") || a.words.length > 0 ? null : "takes the question's prompt (and its choices), or --body with the whole message.");

/** A write by send_message: its words, its JSON, and a line when the thread's computer is asleep. */
async function send(ctx: Ctx<Target>, thread: ThreadRef, args: Record<string, unknown>, key: string | true | undefined) {
  const result = await ctx.tool("send_message", { ...args, ...(typeof key === "string" ? { idempotency_key: key } : {}) });
  // The tool's advice on what was sent (a question about a screen with no picture, …): for the next message.
  const hint = typeof result.hint === "string" && result.hint ? `${result.hint}\n` : "";
  return { result, hint, ...(result.held === true ? { waiting_for: thread.computer.name ?? "that computer" } : {}) };
}

const PAGE = 20;
/**
 * A page after the mark the last page printed: each item's mark is its place in the order (`sortKey`, led by the order's
 * letter), so an item answered, withdrawn or asked between two pages moves nothing else: none is skipped or shown twice.
 * The mark also keeps when the first page was read: one asked since that sorts before the mark (a new question that
 * stops its agent, under --sort blocking) is not on later pages, so the page counts it (`missed`) and says so.
 */
function page<T>(all: T[], a: Parsed<Target>, sortKey: (item: T) => string, askedAt: (item: T) => string | null): { items: T[]; next: string | null; left: number; missed: number } {
  const sorted = all.map((item) => ({ item, key: sortKey(item) })).sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
  const after = a.flags.get("--after");
  let from = 0;
  let asOf = new Date().toISOString();
  let missed = 0;
  if (typeof after === "string") {
    const [since, mark] = Buffer.from(after, "base64url").toString("utf8").split("\u0001");
    if (!since || !mark?.includes("\u0000")) refuse("usage", `--after takes the mark a list printed after "more:", not ${after}.`);
    if (sorted.length && mark![0] !== sorted[0]!.key[0]) refuse("usage", "That --after mark is from a list in another order: list again with the same --sort, from the first page.");
    asOf = since!;
    from = sorted.findIndex((x) => x.key > mark!);
    if (from < 0) from = sorted.length;
    missed = sorted.slice(0, from).filter((x) => (askedAt(x.item) ?? "") > asOf).length;
  }
  const limit = a.flags.has("--all") ? sorted.length : Math.max(1, Number(a.flags.get("--limit") ?? PAGE) || PAGE);
  const items = sorted.slice(from, from + limit);
  const more = from + limit < sorted.length;
  return { items: items.map((x) => x.item), next: more ? Buffer.from(`${asOf}\u0001${items.at(-1)!.key}`, "utf8").toString("base64url") : null, left: sorted.length - from - items.length, missed };
}

/** A question's place: most blocking first with `--sort blocking` (stops the agent, holds up work, the rest), then by when it was asked. */
const questionKey = (blocking: boolean) => (f: Found) => {
  const urgency = !blocking ? "a" : f.question.stopped ? "b0" : (f.question.holds_up ?? []).length ? "b1" : "b2";
  return `${urgency}${f.message.created_at ?? ""}\u0000${f.question.message_id}/${String(f.question.position ?? 0).padStart(4, "0")}/${f.question.key}`;
};
const more = (left: number, next: string | null, missed: number) => [
  ...(missed > 0 ? [`${missed} asked since your first page ${missed === 1 ? "sorts" : "sort"} before this one: list again from the first page to see ${missed === 1 ? "it" : "them"}.`] : []),
  ...(next !== null ? [`${left} more: --after ${next}`] : []),
];

const LIST_FLAGS = ["--thread", "--project", "--state", "--limit", "--after", "--sort"];

export const QUESTION_COMMANDS: readonly Command<Target>[] = [
  {
    noun: "questions",
    verb: "list",
    args: "[--thread <t>] [--project <p>] [--computer <c>] [--state <s>] [--actions | --questions] [--mine] [--sort blocking] [--limit <n> | --all] [--after <mark>]",
    refs: 0,
    flags: LIST_FLAGS,
    switches: ["--actions", "--questions", "--mine", "--all"],
    help: "What waits on the person, every thread and computer, as Decide lists it, oldest first: questions and action items. Each line says when it stops its agent or holds up work; --sort blocking puts those first (what stops an agent, then what holds up work, then the rest, each oldest first; with none of those, the same order as without it). With --thread, every one of that thread, answered too. States: open, picked (the person picked an answer and has not sent it: it still waits on them), sent, closed, superseded (replaced or withdrawn), answered_in_reply.",
    example: "list --mine",
    run: async (a, ctx) => {
      const flag = (name: string) => (typeof a.flags.get(name) === "string" ? String(a.flags.get(name)) : null);
      const thread = flag("--thread");
      const project = flag("--project")?.toLowerCase();
      const session = typeof ctx.by?.session === "string" ? ctx.by.session : null;
      if (a.flags.has("--mine") && !session) refuse("session_unknown", "--mine needs your session, and this shell names none. Pass --session <host>:<id>.");
      const found = thread ? await questionsOfThread(ctx, THREADS_KIND.find(threadsOf(ctx), thread, [], ctx.self)) : await waiting(ctx);
      const all = found
        .filter((f) => !project || f.thread.row.project.name.toLowerCase() === project || f.thread.row.project.id === flag("--project"))
        .filter((f) => !flag("--state") || f.question.state === flag("--state"))
        .filter((f) => !a.flags.has("--actions") || f.question.kind === "action")
        .filter((f) => !a.flags.has("--questions") || f.question.kind !== "action")
        .filter((f) => !a.flags.has("--mine") || f.message.author.session === session);
      const sort = flag("--sort");
      if (sort !== null && sort !== "blocking") refuse("usage", `--sort takes blocking, not ${sort}.`);
      const { items, next, left, missed } = page(all, a, questionKey(sort === "blocking"), (f) => f.message.created_at ?? null);
      const json = { questions: items.map(questionShape), total: all.length, next, ...(missed ? { missed } : {}) };
      if (all.length === 0) return { text: thread ? "No questions in that thread.\n" : "Nothing waits on the person.\n", json };
      const actions = all.filter((f) => f.question.kind === "action").length;
      const head = `${all.length - actions} ${all.length - actions === 1 ? "question" : "questions"}, ${actions} action ${actions === 1 ? "item" : "items"}${thread ? "" : " waiting on the person"}`;
      return { text: `${[head, ...items.map(lineOf), ...more(left, next, missed)].join("\n")}\n`, json };
    },
  },
  {
    noun: "questions",
    verb: "show",
    args: "<question> [--thread <t>]",
    refs: 1,
    flags: ["--thread"],
    help: "One question or action item: its words, choices, pictures, the recommendation, its state and the person's pick or answer.",
    example: "show msg_01JZ…/q-4f7db09f",
    run: async (a, ctx) => {
      const f = await locate(ctx, a);
      const s = questionShape(f);
      const lines = [
        `${s.id}  ${s.kind === "action" ? "action item" : "question"}, ${s.state}${s.replaced_by ? ` by ${s.replaced_by}` : ""}`,
        `  In ${labelOf(f.thread)} (${s.thread.id}), asked by ${s.asked_by.name ?? s.asked_by.host ?? "an agent"}${s.asked_by.session ? ` (${s.asked_by.session})` : ""}${s.asked_at ? ` at ${localTime(s.asked_at)}` : ""}`,
        `  ${s.prompt}`,
        ...(s.context ? [`  ${one(s.context, 400)}`] : []),
        ...s.choices.map((c) => `  - ${c.label}${c.label === s.recommendation ? " (recommended)" : ""}${c.description ? `: ${one(c.description, 100)}` : ""}${c.picture ? `  [picture ${c.picture}]` : ""}`),
        ...(s.recommendation && !s.choices.some((c) => c.label === s.recommendation) ? [`  Recommended: ${s.recommendation}`] : []),
        ...(s.why ? [`  Why: ${s.why}`] : []),
        ...(s.stopped ? [`  Stops the agent: ${s.stopped}`] : []),
        ...(s.holds_up.length ? [`  Holds up: ${s.holds_up.join(", ")}`] : []),
        ...(s.pictures.length ? [`  Pictures: ${s.pictures.join(", ")}`] : []),
        ...(s.answer ? [`  ${s.state === "picked" ? "Picked, not sent yet" : "Answer"}${s.picked_by ? ` (${s.picked_by})` : ""}: ${answerWords(s)}${s.answer.note ? ` (note: ${s.answer.note})` : ""}`] : []),
        `  To replace it on purpose: ${s.ref}`,
      ];
      return { text: `${lines.join("\n")}\n`, json: { question: s } };
    },
  },
  {
    noun: "questions",
    verb: "ask",
    args: `<thread> ${ASK_ARGS}`,
    refs: 1,
    words: "rest",
    flags: ASK_FLAGS,
    switches: ["--multi"],
    tool: "send_message",
    help: "Ask the person a question in a thread, as yours: the prompt, then each choice as a word. --body sends a whole message with its blocks (see 'plannotator inbox --help' for the syntax). --key makes a rerun send once.",
    example: 'ask msg_01JZ… "Which queue should retries use?" "The jobs queue" "A new retries queue" --recommend "A new retries queue"',
    check: (a) => askCheck(a),
    run: async (a, ctx) => {
      const thread = a.refs[0]!.thread ?? refuse("thread_not_found", `No thread ${a.refs[0]!.id}: ask takes a thread's id or name ('${ctx.self} inbox threads list').`, "thread");
      if (!ctx.by || (typeof ctx.by.session !== "string" && typeof ctx.by.name !== "string")) refuse("who_unknown", "questions ask is an agent's, and this shell names none. Pass --session <host>:<id>. Nothing was sent.");
      const body = await blockOf(a);
      await replacesKeepPicks(ctx, thread, body);
      const { result, hint, ...wait } = await send(ctx, thread, { reply_to: thread.row.thread_id, body }, a.flags.get("--key"));
      const ids = (Array.isArray(result.questions) ? (result.questions as unknown[]) : []).map((q) => (typeof q === "string" ? q : String((q as { key?: unknown }).key))).map((key) => (key.includes("/") ? key : `${String(result.message_id)}/${key}`));
      return { text: `Asked in ${labelOf(thread)}: ${ids.join(", ") || String(result.message_id)}.\n${hint}`, json: { message_id: result.message_id ?? null, thread: { id: thread.row.thread_id, name: nameOf(thread) }, ...(ids.length ? { questions: ids } : {}) }, ...wait, subject: nameOf(thread) };
    },
  },
  {
    noun: "questions",
    verb: "replace",
    args: `<question> ${ASK_ARGS} [--thread <t>] [--reason <why>]`,
    refs: 1,
    words: "rest",
    flags: [...ASK_FLAGS, "--thread", "--reason"],
    switches: ["--multi"],
    tool: "send_message",
    help: "Replace your own question with a new one; the old one's state becomes superseded. --reason says why in a few words; the person sees it on the closed card. One the person picked (here or in a Replaces: line of --body) is refused unless named by its @<revision> (show prints it): that drops their pick. To add to it instead: plannotator inbox call send_message '{\"reply_to\":\"<message id>\",\"body\":\"…\"}'.",
    example: 'replace msg_01JZ…/q-4f7db09f "How many retries before the dead-letter queue?" "3" "5"',
    check: (a) => askCheck(a),
    run: async (a, ctx) => {
      const f = await locate(ctx, a);
      ownOnly(ctx, f, "replace");
      keepsPick(ctx, f, "replace");
      const body = await blockOf(a);
      await replacesKeepPicks(ctx, f.thread, body);
      const { result, hint, ...wait } = await send(ctx, f.thread, { reply_to: f.question.message_id, body, supersedes: [a.refs[0]!.id], ...(a.flags.get("--reason") ? { reason: a.flags.get("--reason") } : {}) }, a.flags.get("--key"));
      return { text: `Replaced ${f.question.message_id}/${f.question.key} with ${String(result.message_id)} in ${labelOf(f.thread)}.\n${hint}`, json: { message_id: result.message_id ?? null, replaced: questionShape(f).id, superseded: result.superseded ?? null }, ...wait, subject: f.question.prompt };
    },
  },
  {
    noun: "questions",
    verb: "withdraw",
    args: "<question> <why> [--thread <t>]",
    refs: 1,
    words: "rest",
    flags: ["--thread", "--key"],
    tool: "send_message",
    help: "Withdraw your own question or action item that no longer applies; the words say why, in the thread and on its closed card. Its state becomes superseded. One the person picked is refused unless named by its @<revision> (show prints it): that drops their pick.",
    example: 'withdraw msg_01JZ…/q-4f7db09f "Retries moved into the jobs queue."',
    check: (a) => (a.words.length ? null : "withdraw takes one line on why it no longer applies."),
    run: async (a, ctx) => {
      const f = await locate(ctx, a);
      ownOnly(ctx, f, "withdraw");
      const id = questionShape(f).id;
      // Already superseded, sent or closed: nothing to withdraw, and nothing is written in the thread.
      if (f.question.state !== "open" && f.question.state !== "picked") return { text: `${id} is ${f.question.state} already: nothing changed.\n`, json: { changed: false, withdrawn: id, state: f.question.state } };
      keepsPick(ctx, f, "withdraw");
      const { result, hint, ...wait } = await send(ctx, f.thread, { reply_to: f.question.message_id, body: a.words.join(" "), supersedes: [a.refs[0]!.id], reason: a.words.join(" ") }, a.flags.get("--key"));
      return { text: `Withdrew ${id} in ${labelOf(f.thread)}: it is superseded now.\n`, json: { message_id: result.message_id ?? null, withdrawn: id, superseded: result.superseded ?? null }, ...wait, subject: f.question.prompt };
    },
  },
  {
    noun: "questions",
    verb: "done",
    args: "<action item> [<note>] [--thread <t>]",
    refs: 1,
    words: "rest",
    flags: ["--thread", "--key"],
    tool: "send_message",
    help: "Mark your own action item done because you saw it happen (the deploy you watched is Ready). The card says you saw it done; the note goes in the thread. Never for what you did not see.",
    example: 'done msg_01JZ…/a-1c2d3e4f "The deploy is Ready."',
    run: async (a, ctx) => {
      const f = await locate(ctx, a);
      if (f.question.kind !== "action") refuse("not_an_action", `${f.question.message_id}/${f.question.key} is a question; done is for action items. Nothing changed.`, "question");
      ownOnly(ctx, f, "mark done");
      const note = a.words.join(" ") || `Saw it done: ${one(f.question.prompt, 200)}`;
      const { result, hint, ...wait } = await send(ctx, f.thread, { reply_to: f.question.message_id, body: note, done: [`${f.question.message_id}/${f.question.key}`] }, a.flags.get("--key"));
      return { text: `Marked ${f.question.message_id}/${f.question.key} seen done in ${labelOf(f.thread)}.\n`, json: { message_id: result.message_id ?? null, done: result.done ?? [questionShape(f).id] }, ...wait, subject: f.question.prompt };
    },
  },
];

/** A plan as every command prints it (`--json`). */
export interface PlanShape {
  id: string;
  state: string;
  version: number;
  summary: string | null;
  goal: string | null;
  steps: string[];
  verdict: { outcome: string; comments: number; at: string } | null;
  replied: boolean;
  asked_by: { host: string | null; session: string | null; name: string | null };
  asked_at: string | null;
  thread: { id: string; name: string };
  computer: string | null;
}

interface FoundPlan {
  shape: PlanShape;
  thread: ThreadRef;
}

async function plansOf(ctx: Ctx<Target>, thread: ThreadRef): Promise<FoundPlan[]> {
  const messages = await messagesOf(ctx, thread);
  const states = inboxPlanStates(messages as never, isInboxNote as never);
  return messages.flatMap((m) => {
    const state = states.get(m.id);
    const plan = state ? parseInboxPlanBlock(m.body) : null;
    if (!state || !plan) return [];
    const result = state.result as { outcome: string; comments: number; at: string } | null;
    return [{
      thread,
      shape: {
        id: m.id,
        state: state.state,
        version: state.version,
        summary: plan.summary,
        goal: (plan as { goal?: string }).goal ?? null,
        steps: plan.steps.map((s) => s.title),
        verdict: result ? { outcome: result.outcome, comments: result.comments, at: result.at } : null,
        replied: state.replied,
        asked_by: { host: m.author.host ?? null, session: m.author.session ?? null, name: m.author.name ?? null },
        asked_at: m.created_at ?? null,
        thread: { id: thread.row.thread_id, name: nameOf(thread) },
        computer: thread.computer.name,
      },
    }];
  });
}

const verdictWords = (p: PlanShape) => (p.verdict ? (p.verdict.outcome === "send_back" ? `sent back with ${p.verdict.comments} ${p.verdict.comments === 1 ? "comment" : "comments"}` : "started") : p.replied ? "answered in words" : p.state);

export const PLAN_COMMANDS: readonly Command<Target>[] = [
  {
    noun: "plans",
    verb: "list",
    args: "[--thread <t>] [--project <p>] [--computer <c>] [--state <s>] [--mine] [--limit <n> | --all] [--after <mark>]",
    refs: 0,
    flags: ["--thread", "--project", "--state", "--limit", "--after"],
    switches: ["--mine", "--all"],
    help: "The plans waiting on the person's Start or Send back, every thread. With --thread, every plan of that thread and its verdict. States: open, started, sent_back, superseded.",
    example: "list --thread msg_01JZ…",
    run: async (a, ctx) => {
      const flag = (name: string) => (typeof a.flags.get(name) === "string" ? String(a.flags.get(name)) : null);
      const thread = flag("--thread");
      const project = flag("--project")?.toLowerCase();
      const session = typeof ctx.by?.session === "string" ? ctx.by.session : null;
      if (a.flags.has("--mine") && !session) refuse("session_unknown", "--mine needs your session, and this shell names none. Pass --session <host>:<id>.");
      const threads = thread ? [THREADS_KIND.find(threadsOf(ctx), thread, [], ctx.self)] : threadsOf(ctx).filter((t) => t.row.plan_waiting);
      const found = (await Promise.all(threads.map((t) => plansOf(ctx, t)))).flat();
      const all = found
        .filter((p) => thread || (p.shape.state === "open" && !p.shape.replied))
        .filter((p) => !project || p.thread.row.project.name.toLowerCase() === project || p.thread.row.project.id === flag("--project"))
        .filter((p) => !flag("--state") || p.shape.state === flag("--state"))
        .filter((p) => !a.flags.has("--mine") || p.shape.asked_by.session === session);
      const { items, next, left, missed } = page(all, a, (p) => `p${p.shape.asked_at ?? ""}\u0000${p.shape.id}`, (p) => p.shape.asked_at);
      const json = { plans: items.map((p) => p.shape), total: all.length, next, ...(missed ? { missed } : {}) };
      if (all.length === 0) return { text: thread ? "No plans in that thread.\n" : "No plan waits on the person.\n", json };
      const lines = items.map((p) => `${p.shape.id}  v${p.shape.version} ${verdictWords(p.shape)}  "${one(p.shape.summary ?? p.shape.steps[0] ?? "", 60)}"  (${one(labelOf(p.thread), 40)}, ${p.shape.steps.length} steps)`.slice(0, 159));
      return { text: `${[`${all.length} ${all.length === 1 ? "plan" : "plans"}${thread ? "" : " waiting on the person"}`, ...lines, ...more(left, next, missed)].join("\n")}\n`, json };
    },
  },
  {
    noun: "plans",
    verb: "show",
    args: "<plan> [--thread <t>]",
    refs: 1,
    flags: ["--thread"],
    help: "One plan (its message id): its summary, steps and the person's verdict.",
    example: "show msg_01JZ…",
    run: async (a, ctx) => {
      const target = a.refs[0]!;
      const thread = await threadFor(ctx, target, a, target.id, true);
      const plan = (await plansOf(ctx, thread)).find((p) => p.shape.id === target.id);
      if (!plan) return refuse("plan_not_found", `${labelOf(thread)} has no plan in message ${target.id}.`, "plan");
      const p = plan.shape;
      const lines = [
        `${p.id}  plan v${p.version}, ${verdictWords(p)}`,
        `  In ${labelOf(thread)} (${p.thread.id}), by ${p.asked_by.name ?? p.asked_by.host ?? "an agent"}${p.asked_at ? ` at ${localTime(p.asked_at)}` : ""}`,
        ...(p.summary ? [`  ${p.summary}`] : []),
        ...(p.goal ? [`  Goal: ${p.goal}`] : []),
        ...p.steps.map((s, i) => `  ${i + 1}. ${one(s, 140)}`),
      ];
      return { text: `${lines.join("\n")}\n`, json: { plan: p } };
    },
  },
];

/**
 * Questions and plans are named by id (`<message id>/<key>`, a message id), or a thread by its id or name (`ask`):
 * the threads are loaded as `threads` loads them, so every computer's are there.
 */
export const TARGETS_KIND: Kind<Target> = {
  load: async (request, computers, scope) => {
    const { listed, silent } = await THREADS_KIND.load(request, computers, scope);
    return { listed: listed.map((thread) => ({ thread, id: thread.row.thread_id })), silent };
  },
  find: (listed, ref, silent, self) => {
    const threads = listed.flatMap((t) => (t.thread ? [t.thread] : []));
    const messageId = QUESTION_ID.exec(ref)?.[1] ?? (/^msg_[A-Za-z0-9]+$/.test(ref) ? ref : null);
    if (messageId) return { thread: threads.find((t) => t.row.thread_id === messageId) ?? null, id: ref };
    const thread = THREADS_KIND.find(threads, ref, silent, self);
    return { thread, id: thread.row.thread_id };
  },
  where: (target) => ({ id: target.thread!.row.thread_id, computer: target.thread!.computer }),
};
