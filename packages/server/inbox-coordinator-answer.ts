/**
 * `pass-up`, `take-back`, `answer` and `plan` (docs/agent-guides/inbox-coordinator.md), after inbox-coordinator-agent.ts's
 * guards. No count or rate cap (the person, 2026-12-14). `answer` and `plan` go through the person's own Send
 * (`sendReply`), so they close, plan and deliver exactly as the person's; `coordinator_note` and `picked_by` keep them
 * from reading as the person's look, act or decision.
 */
import { questionAround } from "@plannotator/core/inbox-question-alone";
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
import { launchOff } from "./inbox-coordinator-linked";
import { coordinatorNoteName } from "./inbox-coordinator-run";
import type { CoordinatorStandIn } from "./inbox-coordinator-stand-in";
import { personStoppedRefusal } from "./inbox-coordinator-stop";
import type { InboxThreadAgents, ThreadAgent } from "./inbox-thread-agent";

export const COORDINATOR_ANSWER_VERBS = ["pass-up", "take-back", "answer", "plan"] as const;
export type CoordinatorAnswerVerb = (typeof COORDINATOR_ANSWER_VERBS)[number];
export const isCoordinatorAnswerVerb = (verb: string): verb is CoordinatorAnswerVerb => (COORDINATOR_ANSWER_VERBS as readonly string[]).includes(verb);

/** A plan the person replied to in words (`InboxPlanState.replied`), in `planNotOpen`. */
const REPLIED = "they replied to it in words";

/** DRAFT words: the owner approves them. Refusals shared with other verbs keep their own words. */
export const COORDINATOR_ANSWER_WORDS = {
  notManaged: (thread: string) => `${thread} is not on your list of threads. Your threads: plannotator inbox coordinator list.`,
  noQuestion: (id: string) => `No question ${id} in a thread you coordinate.`,
  questionNotOpen: (id: string, state: string) => `${id} is not waiting on the person (${state}).`,
  nothingThere: (message: string) => `${message} holds no plan or question in a thread you coordinate.`,
  noOpenQuestion: (message: string) => `No question in ${message} is waiting on the person.`,
  planNotOpen: (message: string, state: string) => `The plan in ${message} is not waiting on the person (${state.replace("_", " ")}).`,
  noPlan: (message: string) => `${message} holds no plan in a thread you coordinate.`,
  standsFor: (as: string, item: string) => `${as} now stands for ${item}: the person's answer to yours goes straight to that agent.`,
  standsAlone: (id: string) => `The person reads it in your chat without that thread around it. If it does not say by itself which part of the product it is about, what that is like today, what each choice changes and what they already decided that a choice goes against, add what is missing: ask it in your own words with \`For: ${id}\` in the block, or take it back and pass it up again with --why.`,
  aroundIt: (id: string, names: readonly string[]) => `${id} has ${names.length === 1 ? "something to look at" : `${names.length} things to look at`} outside its block (${names.join(", ")}). Your chat lists ${names.length === 1 ? "it" : "them"} under the question. If the person has to see ${names.length === 1 ? "it" : "them"} large, or which picture belongs to which choice, ask it yourself with the pictures in the block and \`For: ${id}\`.`,
  aroundNotInYours: (as: string, names: readonly string[]) => `That agent's message also shows ${names.join(", ")}, which ${as} does not bring: if the person needs ${names.length === 1 ? "it" : "them"} to decide, put ${names.length === 1 ? "it" : "them"} in your question.`,
  asText: (labels: readonly string[]) => `${labels.map((label) => `"${label}"`).join(", ")} ${labels.length === 1 ? "is" : "are"} no choice of that agent's question: picked, ${labels.length === 1 ? "it goes" : "they go"} to it as text.`,
  passedUp: (ids: readonly string[]) => `Passed up to the person: ${ids.join(", ")}. They see it in your chat as it is.`,
  alreadyPassedUp: (ids: readonly string[]) => `Already passed up: ${ids.join(", ")}. Nothing changed.`,
  notPassedUp: (item: string) => `${item} is no message you sent, and you have not passed it up.`,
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
  item?: string;
  question?: string;
  why?: string;
  pick?: string[];
  words?: string;
  message?: string;
  outcome?: "start" | "send_back";
  comments?: string;
  /** pass-up: the coordinator's own question that stands for it. */
  as?: string;
}

export interface CoordinatorAnswerDeps {
  coordinators: InboxCoordinatorStore;
  thread: (threadId: string) => InboxThread | null;
  threadOfMessage: (messageId: string) => string | null;
  threadOwner: (threadId: string) => { host: string | null; session: string } | null;
  /** Where an answer to `message` goes when its writer's thread was given to another agent since, and an agent's name there. */
  agents?: Pick<InboxThreadAgents, "since" | "nameOf" | "machineOf">;
  /** Absent: `answer` and `plan` are refused. */
  reply?: (messageId: string, input: InboxReplyInput) => { reply: InboxMessage; replayed: boolean };
  /** Every launch in the thread: a reply starts each of them again, not only the newest. */
  runs?: (threadId: string) => readonly { run: InboxRun | null }[];
  /** The list row's `delivery`, so the answer says where the reply went as the person's own reply does. */
  delivery?: (threadId: string) => InboxRowDelivery | null;
  /** The coordinator's own question that stands for one of these (inbox-coordinator-stand-in.ts). */
  standIn?: Pick<CoordinatorStandIn, "linkSent" | "unlink">;
  /** Whether words for this agent may go (inbox-coordinator-run.ts `mayWake`). Absent: yes. */
  mayWake?: (threadId: string, session: string) => boolean;
  /** The coordinator's own messages here, which `take-back` takes back too. */
  unread?: { isOwn: (messageId: string, coordinator: string) => boolean; takeBack: (messageId: string, coordinator: string) => Answer };
  now: () => number;
}

type Answer = { text: string; json: Record<string, unknown> };

const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });
const sameLabel = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** Only the person does an action item. */
const questionsOf = (m: { questions?: InboxQuestion[] | null }) => (m.questions ?? []).filter((q) => q.kind !== "action");

/** The activity's line for an answer, as the person reads it: their question, what was said, and where they decided it. */
export const answeredLine = (question: string, said: string, why: string | null): string => `Answered "${cleanLine(question, 120) ?? "a question"}": ${cleanLine(said, 120) ?? said}${why ? `. Why: ${why}` : ""}`;

export function createCoordinatorAnswer(deps: CoordinatorAnswerDeps) {
  const W = COORDINATOR_ANSWER_WORDS;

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

  /** What the message shows outside this question's block, by name (core inbox-question-alone.ts). */
  const aroundOf = (message: InboxThread["messages"][number], key: string): string[] => questionAround(message.body, key).map((x) => x.label || x.src);

  const newestChatMessage = (c: InboxCoordinator): string | null => {
    const session = deps.threadOwner(c.thread_id)?.session;
    if (!session) return null;
    return [...(deps.thread(c.thread_id)?.messages ?? [])].reverse().find((m) => m.author.kind === "agent" && m.author.session === session)?.id ?? null;
  };

  const noteOf = (c: InboxCoordinator, kind: "answer" | "plan", why: string | null = null): NonNullable<InboxMessage["coordinator_note"]> => ({ coordinator: c.id, name: coordinatorNoteName(c), host: deps.threadOwner(c.thread_id)?.host ?? null, kind, ...(why ? { why } : {}) });

  const passUp = (ask: CoordinatorAnswerAsk, c: InboxCoordinator): Answer => {
    const item = ask.item!;
    const parts = questionParts(item);
    const messageId = parts?.message ?? item;
    const { entry, thread, message } = held(c, messageId, () => (parts ? new InboxError("question_not_found", W.noQuestion(item)) : new InboxError("plan_not_found", W.nothingThere(item))));
    // Never cut (the owner, 2026-12-14: "no limits anywhere").
    const why = ask.why === undefined ? null : cleanLine(ask.why, Number.POSITIVE_INFINITY);
    if (ask.as !== undefined) {
      if (!parts || !deps.standIn) throw bad("as", "goes with one question: pass-up <message>/<key> --as <your message>/<key>.");
      const link = deps.standIn.linkSent(c, item, ask.as, why);
      const asked = questionParts(ask.as);
      const own = asked ? deps.thread(c.thread_id)?.messages.find((m) => m.id === asked.message)?.body ?? "" : "";
      // One the coordinator's message shows too is brought already.
      const around = questionAround(message.body, parts.key).filter((x) => !own.includes(x.src)).map((x) => x.label || x.src);
      const text = [W.standsFor(ask.as, item), link.as_text.length ? W.asText(link.as_text) : null, around.length ? W.aroundNotInYours(ask.as, around) : null].filter(Boolean).join(" ");
      return { text, json: { thread: entry.thread_id, question: item, as: ask.as, as_text: link.as_text } };
    }
    let items: Omit<InboxCoordinatorPassedUp, "at">[];
    if (parts) {
      const q = questionsOf(message).find((x) => x.key === parts.key);
      if (!q) throw new InboxError("question_not_found", W.noQuestion(item));
      if (q.state !== "open" && q.state !== "picked") throw new InboxError("question_not_open", W.questionNotOpen(item, q.state));
      items = [{ id: item, kind: "question", prompt: q.prompt }];
    } else {
      const plan = inboxPlanStates(thread.messages, isInboxNote).get(messageId);
      const open = questionsOf(message).filter((q) => q.state === "open" || q.state === "picked");
      if (plan?.state === "open" && !plan.replied) items = [{ id: messageId, kind: "plan", prompt: parseInboxPlanBlock(message.body)?.summary ?? messageId }];
      else if (open.length) items = open.map((q) => ({ id: `${messageId}/${q.key}`, kind: "question" as const, prompt: q.prompt }));
      else if (plan) throw new InboxError("plan_settled", W.planNotOpen(messageId, plan.state === "open" ? REPLIED : plan.state));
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
    const around = saved.added.flatMap((x) => {
      const key = x.kind === "question" ? questionParts(x.id)?.key : undefined;
      const names = key ? aroundOf(message, key) : [];
      return names.length ? [W.aroundIt(x.id, names)] : [];
    });
    const text = [saved.added.length ? W.passedUp(saved.added.map((x) => x.id)) : null, saved.already.length ? W.alreadyPassedUp(saved.already.map((x) => x.id)) : null, !why && saved.added[0]?.kind === "question" ? W.standsAlone(saved.added[0].id) : null, ...around].filter(Boolean).join(" ");
    return { text, json: { thread: entry.thread_id, passed_up: mine, added: saved.added.map((x) => x.id), already: saved.already.map((x) => x.id) } };
  };

  const takeBack = (ask: CoordinatorAnswerAsk, c: InboxCoordinator): Answer => {
    const item = ask.item!;
    const parts = questionParts(item);
    if (!parts && deps.unread?.isOwn(item, c.id)) return deps.unread.takeBack(item, c.id);
    const threadId = deps.threadOfMessage(parts?.message ?? item);
    const entry = threadId ? c.managed.find((m) => m.thread_id === threadId && isLiveEntry(m)) : undefined;
    if (threadId && !entry) throw new InboxError("thread_not_managed", W.notManaged(threadId));
    const named = (entry?.passed_up ?? []).filter((p) => (parts ? p.id === item : p.id === item || p.id.startsWith(`${item}/`)));
    if (!entry || named.length === 0) throw new InboxError("passed_up_not_found", W.notPassedUp(item));
    const thread = deps.thread(entry.thread_id);
    const open = named.filter((p) => passedUpNow(p, thread).state !== "answered");
    if (open.length === 0) throw new InboxError("passed_up_answered", W.alreadyAnswered(item));
    const gone = deps.coordinators.takeBack(c.id, entry.thread_id, open.map((p) => p.id));
    for (const p of open) if (p.as) deps.standIn?.unlink(p.as);
    return { text: W.tookBack(gone), json: { thread: entry.thread_id, taken_back: gone } };
  };

  /** The same words first, so two labels that differ only in case stay apart. */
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

  const stoppedByPerson = (threadId: string) => {
    for (const launch of deps.runs?.(threadId) ?? []) {
      const refusal = personStoppedRefusal(launch);
      if (refusal) throw refusal;
    }
  };

  /** An answer starts a stopped agent again, as a tell does: not while the person has "Starting agents" off. */
  const mayReach = (threadId: string, asked: InboxMessage) => {
    const session = givenTo(threadId, asked)?.agent.session ?? (asked.author.kind === "agent" ? asked.author.session : null);
    if (session && deps.mayWake && !deps.mayWake(threadId, session)) throw launchOff();
  };

  /** The agent the thread was given to since, when its agent then is the one that asked: the answer is for it now. */
  const givenTo = (threadId: string, asked: InboxMessage): { agent: ThreadAgent; to: { host: string; session: string; machine?: string } } | null => {
    const agent = deps.agents?.since(asked) ?? null;
    if (!agent?.host) return null;
    const machine = deps.agents!.machineOf(threadId, agent.session);
    return { agent, to: { host: agent.host, session: agent.session, ...(machine ? { machine } : {}) } };
  };

  const deliveryOf = (threadId: string, asked: InboxMessage, agent: ThreadAgent | null) => {
    const writer = agent ?? (asked.author.kind === "agent" && asked.author.session ? { host: asked.author.host ?? null, session: asked.author.session } : null);
    const name = writer && deps.agents ? deps.agents.nameOf(threadId, writer) : asked.author.kind === "agent" ? inboxAgentName(asked.author) : "its agent";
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
    // Never cut: the owner asked for no limits on what the coordinator writes.
    const words = ask.words === undefined ? null : cleanLines(ask.words, Number.POSITIVE_INFINITY);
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
    stoppedByPerson(entry.thread_id);
    mayReach(entry.thread_id, message);
    if (!deps.reply) throw new InboxError("validation_error", "verb: answer is not taken by this Inbox.", { field: "verb" });
    const value: QuestionAnswer = { v: 1, key: q.key, kind: q.kind as QuestionAnswer["kind"], prompt: capQuestionPrompt(q.prompt), ...chosen };
    const t = deps.now();
    const given = givenTo(entry.thread_id, message);
    const why = ask.why === undefined ? null : cleanLine(ask.why, COORDINATOR_CAPS.why);
    const sent = deps.reply(q.message_id, {
      ...(given ? { to: given.to } : {}),
      idempotency_key: `coordinator-${c.id}-answer-${id}-r${q.revision}`,
      words: "",
      questions: [{ key: q.key, revision: q.revision, answer: value }],
      // Its why goes with the answer, so its own decisions read with their reasons in its inbox (coordinator-item-read.ts).
      coordinator_note: noteOf(c, "answer", why),
      picked_by: { id: c.id, name: coordinatorNoteName(c) },
    });
    const said = [...chosen.selected, chosen.other, chosen.text].filter((x): x is string => !!x).join(", ");
    deps.coordinators.log(c.id, { kind: "answered", thread_id: entry.thread_id, text: answeredLine(q.prompt, said, why) }, new Date(t));
    const went = deliveryOf(entry.thread_id, message, given?.agent ?? null);
    return { text: W.answered(id, cleanLine(said, 200) ?? said, went.text), json: { thread: entry.thread_id, question: id, prompt: capQuestionPrompt(q.prompt), answer: { selected: chosen.selected, other: chosen.other ?? null, text: chosen.text ?? null }, reply: sent.reply.id, delivered: went.state, delivery: went.reason } };
  };

  const plan = (ask: CoordinatorAnswerAsk, c: InboxCoordinator): Answer => {
    const messageId = ask.message!;
    const { entry, thread, message } = held(c, messageId, () => new InboxError("plan_not_found", W.noPlan(messageId)));
    const state = inboxPlanStates(thread.messages, isInboxNote).get(messageId);
    if (!state) throw new InboxError("plan_not_found", W.noPlan(messageId));
    if (state.state === "started" || state.state === "sent_back") throw new InboxError("plan_settled", INBOX_PLAN_REFUSALS.settled);
    if (state.state === "superseded") throw new InboxError("plan_superseded", INBOX_PLAN_REFUSALS.superseded);
    // The person answered it in words: as the plan card, it no longer waits on Start or Send back.
    if (state.replied) throw new InboxError("plan_settled", W.planNotOpen(messageId, REPLIED));
    const comments = ask.comments === undefined ? null : cleanLines(ask.comments, Number.POSITIVE_INFINITY);
    if (ask.outcome === "send_back" && !comments) throw bad("comments", W.needsComments);
    stoppedByPerson(entry.thread_id);
    mayReach(entry.thread_id, message);
    if (!deps.reply) throw new InboxError("validation_error", "verb: plan is not taken by this Inbox.", { field: "verb" });
    const t = deps.now();
    const planned = thread.messages.find((m) => m.id === messageId)!;
    const given = givenTo(entry.thread_id, planned);
    const sent = deps.reply(messageId, {
      ...(given ? { to: given.to } : {}),
      idempotency_key: `coordinator-${c.id}-plan-${messageId}`,
      words: comments ?? "",
      questions: [],
      plan: { outcome: ask.outcome, message_id: messageId },
      coordinator_note: noteOf(c, "plan"),
    });
    const result = sent.reply.plan_result;
    const steps = result?.checklist ? (parseInboxPlanBlock(thread.messages.find((m) => m.id === messageId)!.body)?.steps.length ?? null) : null;
    const startedIt = ask.outcome === "start";
    deps.coordinators.log(c.id, { kind: "planned", thread_id: entry.thread_id, text: startedIt ? `Started the plan in ${messageId}${ask.why ? `: ${cleanLine(ask.why, COORDINATOR_CAPS.why)}` : ""}` : `Sent back the plan in ${messageId}: ${comments}` }, new Date(t));
    const went = deliveryOf(entry.thread_id, planned, given?.agent ?? null);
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
