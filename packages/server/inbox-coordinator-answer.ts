/**
 * The coordinator's verbs on a worker's questions and plans (`plannotator inbox coordinator pass-up | take-back |
 * answer | plan`), behind the experimental switch `coordinator` (docs/agent-guides/inbox-coordinator.md). Called by
 * the commands' route (inbox-coordinator-agent.ts) after its guards: the switch is on, this computer's own request,
 * and the caller is the session that owns a live coordinator's chat now. Bun only (the Inbox).
 *
 * The person's words (2026-12-14): "control those plans programmatically as well. But like present them to me", and
 * "when an agent has a question... you can just answer it directly ... Coordinator should always be proactive." No
 * limits: no count cap on passed-up items, no rate cap on these verbs.
 *
 * - `pass-up` keeps an open question (`<message>/<key>`), or a message's open plan (else its open questions), on the
 *   held thread's entry as `passed_up`, so the person is shown it in the coordinator's chat as it is. The same item
 *   again answers the one already there. Whether the person answered it since is read from the thread
 *   (coordinator-pass-up.ts), never stored.
 * - `take-back` takes passed-up items back while nobody answered them.
 * - `answer` and `plan` write the person's own reply (`InboxStore.sendReply`): the answers (or the plan's Start or
 *   Send back) are planned, closed and delivered exactly as the person's are. The reply is marked `coordinator_note`
 *   (`answer` / `plan`), and the answers `picked_by` the coordinator, so the wake leads with a notice that the
 *   coordinator answered (coordinator-words.ts) and nothing reads it as the person's own press. Refused when the person
 *   stopped any launch in the thread (a reply starts each again). Its answer says where the reply went in the words the
 *   person's own reply reads (queued, or saved for a session that ended), never "queued" alone.
 *
 * Every sentence an agent reads here is in `COORDINATOR_ANSWER_WORDS` (DRAFT, for the owner's approval).
 */
import { capQuestionPrompt, type QuestionAnswer } from "@plannotator/core/question-block";
import { INBOX_PLAN_REFUSALS, inboxPlanStates, parseInboxPlanBlock } from "@plannotator/core/inbox-actions";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { deliveryText } from "@plannotator/core/inbox-delivery-line";
import { inboxAgentName, isInboxNote, type InboxMessage, type InboxQuestion, type InboxRowDelivery, type InboxRun, type InboxThread } from "@plannotator/core/inbox-types";
import type { InboxCoordinator, InboxCoordinatorPassedUp, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { cleanLine, cleanLines, COORDINATOR_CAPS } from "@plannotator/shared/inbox/coordinator-fields";
import { passedUpNow, questionParts } from "@plannotator/shared/inbox/coordinator-pass-up";
import { InboxError } from "@plannotator/shared/inbox/schema";
import type { InboxReplyInput } from "@plannotator/shared/inbox/store";
import type { InboxCoordinatorStore } from "./inbox-coordinators";
import { coordinatorNoteName } from "./inbox-coordinator-run";
import { personStoppedRefusal } from "./inbox-coordinator-stop";

export const COORDINATOR_ANSWER_VERBS = ["pass-up", "take-back", "answer", "plan"] as const;
export type CoordinatorAnswerVerb = (typeof COORDINATOR_ANSWER_VERBS)[number];
export const isCoordinatorAnswerVerb = (verb: string): verb is CoordinatorAnswerVerb => (COORDINATOR_ANSWER_VERBS as readonly string[]).includes(verb);

/** Characters in an answer's own words (`--words`) and a Send back's comments, as a tell's. */
const WORDS_MAX = 8000;

/**
 * DRAFT, for the owner's approval: every sentence an agent reads from these verbs (refusals and `text` answers). The
 * existing refusals they share (`thread_not_managed`, `question_not_found`, `question_not_open`, `stopped_by_person`,
 * the plan's settled and superseded words) keep their own words.
 */
export const COORDINATOR_ANSWER_WORDS = {
  notManaged: (thread: string) => `${thread} is not on your list of threads. Your threads: plannotator inbox coordinator list.`,
  noQuestion: (id: string) => `No question ${id} in a thread you coordinate.`,
  questionNotOpen: (id: string, state: string) => `${id} is not waiting on the person (${state}).`,
  nothingThere: (message: string) => `${message} holds no plan or question in a thread you coordinate.`,
  noOpenQuestion: (message: string) => `No question in ${message} is waiting on the person.`,
  planNotOpen: (message: string, state: string) => `The plan in ${message} is not waiting on the person (${state.replace("_", " ")}).`,
  noPlan: (message: string) => `${message} holds no plan in a thread you coordinate.`,
  passedUp: (ids: readonly string[]) => `Passed up to the person: ${ids.join(", ")}. They see it in your chat as it is.`,
  alreadyPassedUp: (ids: readonly string[]) => `Already passed up: ${ids.join(", ")}. Nothing changed.`,
  notPassedUp: (item: string) => `You have not passed up ${item}.`,
  alreadyAnswered: (item: string) => `${item} was already answered; there is nothing to take back.`,
  tookBack: (ids: readonly string[]) => `Took back ${ids.join(", ")}.`,
  picked: (id: string) => `The person has picked an answer to ${id} and not sent it yet. Leave it to them.`,
  permission: "That is a permission prompt. Only the person answers those, in the Inbox window.",
  pickOrWords: "--pick with a choice, or --words with your answer, one of them.",
  textTakesWords: "this question takes a written answer: --words, not --pick.",
  onePick: "this question takes one choice: one --pick.",
  notAChoice: (pick: string, labels: readonly string[]) => `"${pick}" is not one of its choices: ${labels.join(", ")}.`,
  answered: (id: string, words: string, delivery: string) => `Answered ${id} for the person: ${words}. ${delivery}`,
  needsComments: "send-back needs --comments: what to change.",
  started: (message: string, steps: number | null, delivery: string) => `Started the plan in ${message} for the person.${steps ? ` Its ${steps === 1 ? "step is" : `${steps} steps are`} now the thread's checklist.` : ""} ${delivery}`,
  sentBack: (message: string, delivery: string) => `Sent the plan in ${message} back with your comments. ${delivery}`,
} as const;

export interface CoordinatorAnswerAsk {
  verb: CoordinatorAnswerVerb;
  /** `pass-up`, `take-back`: `<message>` or `<message>/<key>`. */
  item?: string;
  /** `answer`: `<message>/<key>`. */
  question?: string;
  why?: string;
  /** `answer`: the choices' labels. */
  pick?: string[];
  /** `answer`: a written answer, or an "Other" one. */
  words?: string;
  /** `plan`: the plan's message, and what to do with it. */
  message?: string;
  outcome?: "start" | "send_back";
  comments?: string;
}

export interface CoordinatorAnswerDeps {
  coordinators: InboxCoordinatorStore;
  /** A thread on this computer with its messages' questions and their state (`store.windowThread`), or null. */
  thread: (threadId: string) => InboxThread | null;
  /** The thread a message is in on this computer, or null. */
  threadOfMessage: (messageId: string) => string | null;
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  /** The person's own reply path (`store.sendReply`). Absent: `answer` and `plan` are refused. */
  reply?: (messageId: string, input: InboxReplyInput) => { reply: InboxMessage; replayed: boolean };
  /**
   * Every launch in the thread and its run line (the launch engine's `threadRuns`): a reply starts each of them again, so
   * one the person stopped refuses. Absent: none is.
   */
  runs?: (threadId: string) => readonly { run: InboxRun | null }[];
  /**
   * Where the thread's latest reply is now, by the rule the person's own reply reads (the list row's `delivery`): queued
   * for a live session, saved for one that has ended or only reads. Absent or null: saved for its next read.
   */
  delivery?: (threadId: string) => InboxRowDelivery | null;
  now: () => number;
}

type Answer = { text: string; json: Record<string, unknown> };

const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });
const sameLabel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** A question the coordinator may name: not an action item (only the person does one). */
const questionsOf = (m: { questions?: InboxQuestion[] | null }) => (m.questions ?? []).filter((q) => q.kind !== "action");

export function createCoordinatorAnswer(deps: CoordinatorAnswerDeps) {
  const W = COORDINATOR_ANSWER_WORDS;

  /** The held live thread a message is in, its thread read now, and the message; else the right refusal. */
  const held = (c: InboxCoordinator, messageId: string, missing: () => InboxError): { entry: InboxCoordinatorThread; thread: InboxThread; message: InboxThread["messages"][number] } => {
    const threadId = deps.threadOfMessage(messageId);
    if (!threadId) throw missing();
    const entry = c.managed.find((m) => m.thread_id === threadId && isLiveEntry(m));
    if (!entry) throw new InboxError("thread_not_managed", W.notManaged(threadId));
    const thread = deps.thread(threadId);
    const message = thread?.messages.find((m) => m.id === messageId);
    if (!thread || !message) throw missing();
    return { entry, thread, message };
  };

  /** The newest message the coordinator's own agent wrote in its chat: what a passed-up item hangs under. */
  const newestChatMessage = (c: InboxCoordinator): string | null => {
    const session = deps.threadOwner(c.thread_id)?.session;
    if (!session) return null;
    return [...(deps.thread(c.thread_id)?.messages ?? [])].reverse().find((m) => m.author.kind === "agent" && m.author.session === session)?.id ?? null;
  };

  const noteOf = (c: InboxCoordinator, kind: "answer" | "plan"): NonNullable<InboxMessage["coordinator_note"]> => ({ coordinator: c.id, name: coordinatorNoteName(c), host: deps.threadOwner(c.thread_id)?.host ?? null, kind });

  const passUp = (ask: CoordinatorAnswerAsk, c: InboxCoordinator): Answer => {
    const item = ask.item!;
    const parts = questionParts(item);
    const messageId = parts?.message ?? item;
    const { entry, thread, message } = held(c, messageId, () => (parts ? new InboxError("question_not_found", W.noQuestion(item)) : new InboxError("plan_not_found", W.nothingThere(item))));
    // The whole sentence, never cut (the owner, 2026-12-14: "no limits anywhere").
    const why = ask.why === undefined ? null : cleanLine(ask.why, Number.POSITIVE_INFINITY);
    let items: Omit<InboxCoordinatorPassedUp, "at">[];
    if (parts) {
      const q = questionsOf(message).find((x) => x.key === parts.key);
      if (!q) throw new InboxError("question_not_found", W.noQuestion(item));
      if (q.state !== "open" && q.state !== "picked") throw new InboxError("question_not_open", W.questionNotOpen(item, q.state));
      items = [{ id: item, kind: "question", prompt: q.prompt }];
    } else {
      const plan = inboxPlanStates(thread.messages, isInboxNote).get(messageId);
      const open = questionsOf(message).filter((q) => q.state === "open" || q.state === "picked");
      if (plan?.state === "open") items = [{ id: messageId, kind: "plan", prompt: parseInboxPlanBlock(message.body)?.summary ?? messageId }];
      else if (open.length) items = open.map((q) => ({ id: `${messageId}/${q.key}`, kind: "question" as const, prompt: q.prompt }));
      else if (plan) throw new InboxError("plan_settled", W.planNotOpen(messageId, plan.state));
      else if (questionsOf(message).length) throw new InboxError("question_not_open", W.noOpenQuestion(messageId));
      else throw new InboxError("plan_not_found", W.nothingThere(messageId));
    }
    const from = newestChatMessage(c);
    const at = new Date(deps.now());
    const saved = deps.coordinators.passUp(c.id, entry.thread_id, items.map((x) => ({ ...x, why, from_message_id: from })), at);
    if (!saved) throw new InboxError("thread_not_managed", W.notManaged(entry.thread_id));
    if (saved.added.length) {
      const what = saved.added.length === 1 ? `${saved.added[0]!.kind} ${saved.added[0]!.id}` : `${saved.added.length} questions in ${messageId}`;
      deps.coordinators.log(c.id, { kind: "passed_up", thread_id: entry.thread_id, text: `Passed up ${what}${why ? `: ${why}` : ""}` }, at);
    }
    const now = deps.coordinators.get(c.id)?.managed.find((m) => m.thread_id === entry.thread_id && isLiveEntry(m))?.passed_up ?? [];
    const mine = [...saved.added, ...saved.already].map((x) => passedUpNow(now.find((p) => p.id === x.id) ?? x, thread));
    const text = [saved.added.length ? W.passedUp(saved.added.map((x) => x.id)) : null, saved.already.length ? W.alreadyPassedUp(saved.already.map((x) => x.id)) : null].filter(Boolean).join(" ");
    return { text, json: { thread: entry.thread_id, passed_up: mine, added: saved.added.map((x) => x.id), already: saved.already.map((x) => x.id) } };
  };

  const takeBack = (ask: CoordinatorAnswerAsk, c: InboxCoordinator): Answer => {
    const item = ask.item!;
    const parts = questionParts(item);
    const threadId = deps.threadOfMessage(parts?.message ?? item);
    const entry = threadId ? c.managed.find((m) => m.thread_id === threadId && isLiveEntry(m)) : undefined;
    if (threadId && !entry) throw new InboxError("thread_not_managed", W.notManaged(threadId));
    const named = (entry?.passed_up ?? []).filter((p) => (parts ? p.id === item : p.id === item || p.id.startsWith(`${item}/`)));
    if (!entry || named.length === 0) throw new InboxError("passed_up_not_found", W.notPassedUp(item));
    const thread = deps.thread(entry.thread_id);
    const open = named.filter((p) => !passedUpNow(p, thread).answered);
    if (open.length === 0) throw new InboxError("passed_up_answered", W.alreadyAnswered(item));
    const gone = deps.coordinators.takeBack(c.id, entry.thread_id, open.map((p) => p.id));
    return { text: W.tookBack(gone), json: { thread: entry.thread_id, taken_back: gone } };
  };

  /** Each `--pick` matched to one of the question's labels: the same words first, else trimmed and in any case. */
  const labelsOf = (q: InboxQuestion, picks: readonly string[]): string[] => {
    const labels = q.choices.map((choice) => choice.label);
    const out: string[] = [];
    for (const pick of picks) {
      const label = labels.find((l) => l === pick) ?? labels.find((l) => sameLabel(l, pick));
      if (label === undefined) throw bad("pick", W.notAChoice(pick.trim(), labels));
      if (!out.includes(label)) out.push(label);
    }
    return out;
  };

  /** A reply starts every launch in the thread again (the launch engine's rule): refused when the person stopped any of them. */
  const stoppedByPerson = (threadId: string) => {
    for (const launch of deps.runs?.(threadId) ?? []) {
      const refusal = personStoppedRefusal(launch);
      if (refusal) throw refusal;
    }
  };

  /**
   * Where the reply went, in the words the person's own reply reads in the thread (core inbox-delivery-line.ts): queued
   * for a live session, saved for one that ended (it gets it if resumed) or that only reads the Inbox.
   */
  const deliveryOf = (threadId: string, asked: InboxMessage) => {
    const name = asked.author.kind === "agent" ? inboxAgentName(asked.author) : "its agent";
    const now = deps.delivery?.(threadId) ?? null;
    const reason = now?.reason ?? "reads";
    const text = deliveryText(reason, { name, at: null, time: (iso) => iso, undeliveredHost: name, endedName: name, now: deps.now() });
    return { state: now?.state ?? "saved", reason, text };
  };

  const answer = (ask: CoordinatorAnswerAsk, c: InboxCoordinator): Answer => {
    const id = ask.question!;
    const parts = questionParts(id)!;
    const { entry, message } = held(c, parts.message, () => new InboxError("question_not_found", W.noQuestion(id)));
    const q = questionsOf(message).find((x) => x.key === parts.key);
    if (!q) throw new InboxError("question_not_found", W.noQuestion(id));
    if (message.author.kind === "agent" && isInboxPermissionSession(message.author.session)) throw new InboxError("permission_prompt", W.permission);
    if (q.state === "picked") throw new InboxError("question_picked", W.picked(id));
    if (q.state !== "open") throw new InboxError("question_not_open", W.questionNotOpen(id, q.state));
    const picks = (ask.pick ?? []).filter((p) => p.trim() !== "");
    const words = ask.words === undefined ? null : cleanLines(ask.words, WORDS_MAX);
    if ((picks.length > 0) === (words !== null)) throw bad("answer", W.pickOrWords);
    let chosen: Pick<QuestionAnswer, "selected" | "other" | "text">;
    if (q.kind === "text") {
      if (picks.length) throw bad("pick", W.textTakesWords);
      chosen = { selected: [], text: words! };
    } else if (picks.length) {
      const selected = labelsOf(q, picks);
      if (q.kind === "single" && selected.length > 1) throw bad("pick", W.onePick);
      chosen = { selected };
    } else chosen = { selected: [], other: words! };
    // A reply starts a stopped agent again: never one the person stopped.
    stoppedByPerson(entry.thread_id);
    if (!deps.reply) throw new InboxError("validation_error", "verb: answer is not taken by this Inbox.", { field: "verb" });
    const value: QuestionAnswer = { v: 1, key: q.key, kind: q.kind as QuestionAnswer["kind"], prompt: capQuestionPrompt(q.prompt), ...chosen };
    const t = deps.now();
    const sent = deps.reply(q.message_id, {
      idempotency_key: `coordinator-${c.id}-answer-${id}-r${q.revision}`,
      words: "",
      questions: [{ key: q.key, revision: q.revision, answer: value }],
      coordinator_note: noteOf(c, "answer"),
      picked_by: { id: c.id, name: coordinatorNoteName(c) },
    });
    const said = [...chosen.selected, chosen.other, chosen.text].filter((x): x is string => !!x).join(", ");
    const why = ask.why === undefined ? null : cleanLine(ask.why, COORDINATOR_CAPS.why);
    deps.coordinators.log(c.id, { kind: "answered", thread_id: entry.thread_id, text: `Answered ${id}: ${why ?? said}` }, new Date(t));
    const went = deliveryOf(entry.thread_id, message);
    return { text: W.answered(id, cleanLine(said, 200) ?? said, went.text), json: { thread: entry.thread_id, question: id, answer: { selected: chosen.selected, other: chosen.other ?? null, text: chosen.text ?? null }, reply: sent.reply.id, delivered: went.state, delivery: went.reason } };
  };

  const plan = (ask: CoordinatorAnswerAsk, c: InboxCoordinator): Answer => {
    const messageId = ask.message!;
    const { entry, thread } = held(c, messageId, () => new InboxError("plan_not_found", W.noPlan(messageId)));
    const state = inboxPlanStates(thread.messages, isInboxNote).get(messageId);
    if (!state) throw new InboxError("plan_not_found", W.noPlan(messageId));
    if (state.state === "started" || state.state === "sent_back") throw new InboxError("plan_settled", INBOX_PLAN_REFUSALS.settled);
    if (state.state === "superseded") throw new InboxError("plan_superseded", INBOX_PLAN_REFUSALS.superseded);
    const comments = ask.comments === undefined ? null : cleanLines(ask.comments, WORDS_MAX);
    if (ask.outcome === "send_back" && !comments) throw bad("comments", W.needsComments);
    stoppedByPerson(entry.thread_id);
    if (!deps.reply) throw new InboxError("validation_error", "verb: plan is not taken by this Inbox.", { field: "verb" });
    const t = deps.now();
    // The person's own Start / Send back (shared/inbox/plan-reply.ts): the lead line, `plan_result`, and on Start the
    // plan's steps as its agent's checklist, exactly as their press writes them.
    const sent = deps.reply(messageId, {
      idempotency_key: `coordinator-${c.id}-plan-${messageId}`,
      words: comments ?? "",
      questions: [],
      plan: { outcome: ask.outcome, message_id: messageId },
      coordinator_note: noteOf(c, "plan"),
    });
    const result = sent.reply.plan_result;
    const steps = result?.checklist ? (parseInboxPlanBlock(thread.messages.find((m) => m.id === messageId)!.body)?.steps.length ?? null) : null;
    const startedIt = ask.outcome === "start";
    deps.coordinators.log(c.id, { kind: "planned", thread_id: entry.thread_id, text: startedIt ? `Started the plan in ${messageId}` : `Sent back the plan in ${messageId}: ${comments}` }, new Date(t));
    const went = deliveryOf(entry.thread_id, thread.messages.find((m) => m.id === messageId)!);
    return {
      text: startedIt ? W.started(messageId, steps, went.text) : W.sentBack(messageId, went.text),
      json: { thread: entry.thread_id, plan: messageId, outcome: ask.outcome, version: result?.version ?? state.version, checklist: result?.checklist === true, reply: sent.reply.id, delivered: went.state, delivery: went.reason },
    };
  };

  return async (ask: CoordinatorAnswerAsk, c: InboxCoordinator): Promise<Answer> => {
    if (ask.verb === "pass-up") return passUp(ask, c);
    if (ask.verb === "take-back") return takeBack(ask, c);
    if (ask.verb === "answer") return answer(ask, c);
    return plan(ask, c);
  };
}
