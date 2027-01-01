/**
 * A coordinator's own question asked in place of a worker's (`For: <message id>/<key>` in its `:::question` block, or
 * `pass-up <question> --as <its question>`; docs/agent-guides/inbox-coordinator.md). The two are answered as one:
 *
 * - `check`, before the send is written: a link that cannot hold refuses the send, so no card ever stands for nothing.
 * - `link`, after it: the question's own `stand_in` is what the two are kept level by; the coordinator's `passed_up`
 *   item names it (`as`), so every list and count reads one question, not two.
 * - `look`, whenever either side moved: one rule (`standInMove`) says which side is behind. Nothing is remembered in
 *   between, so a restart, a lost answer and a computer that was away all end level by the next look.
 *
 * The person's answer goes as their own Send in the worker's thread: `sendReply` here, the reply route through the
 * outbox on a linked computer, each under a key made of the two revisions, so it lands once.
 */
import { forEachTopLevelLine, formatQuestionAnswerText, type QuestionAnswer } from "@plannotator/core/question-block";
import { isInboxPermissionSession } from "@plannotator/core/inbox-permission";
import { parseInboxQuestionBlocks } from "@plannotator/core/inbox-questions";
import { INBOX_HOST_NAMES, isInboxCoordinatorPick, type InboxAttachment, type InboxMessage, type InboxQuestion, type InboxStandIn, type InboxThread, isAgentAuthor } from "@plannotator/core/inbox-types";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { questionParts } from "@plannotator/shared/inbox/coordinator-pass-up";
import { answerForChat, answerForWorker, asTextChoices, QUESTIONS_ALIKE, questionsAlike, standInClosedWords, standInMove, unknownStandsFor, type StandInClosedHow } from "@plannotator/shared/inbox/coordinator-stand-in";
import type { InboxCoordinator, InboxCoordinatorThread } from "@plannotator/shared/inbox/coordinator-types";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { INBOX_PERSON, type InboxReplyInput, type InboxStore } from "@plannotator/shared/inbox/store";
import { inboxUploadAttachments, inboxUploadFromAttachment, removeInboxAttachmentFiles } from "@plannotator/shared/inbox/uploads";
import type { InboxCoordinatorStore } from "./inbox-coordinators";
import type { OutboxFile } from "./inbox-outbox-files";
import type { OutboxEntry } from "./inbox-outbox";

/** DRAFT words: the owner approves them. */
export const STAND_IN_WORDS = {
  notCoordinator: "For: is for a question a coordinator asks in its own chat, in place of one of its agents'. Take the line out, or send it in your chat. Nothing was sent.",
  badId: (id: string) => `For: ${id} is not a question's id. It is <message id>/<key>, as plannotator inbox coordinator person prints it. Nothing was sent.`,
  notFound: (id: string) => `For: ${id}: no such question in a thread you coordinate. plannotator inbox coordinator person lists them with their ids. Nothing was sent.`,
  closed: (id: string, state: string) => `For: ${id} is not waiting for an answer any more (${state}). Nothing was sent.`,
  permission: (id: string) => `For: ${id} is a permission prompt: the person answers it as it is. Nothing was sent.`,
  twice: (id: string) => `For: ${id} is named by two of your questions. One question stands for it. Nothing was sent.`,
  asked: (id: string, by: string) => `You already asked ${id} as ${by}, and it still waits. To ask it again, put this line in the new block too: Replaces: ${by}. Nothing was sent.`,
  noChoice: (label: string, id: string, labels: readonly string[]) => `For: ${label} is not a choice of ${id}. Its choices: ${labels.join(", ")}. Nothing was sent.`,
  noQuestion: (id: string) => `${id} is not a question of yours in your chat.`,
  notBack: "The other computer did not answer, so the answer its agent has still stands there. Try again when it is back.",
  taken: (as: string, other: string) => `${as} already stands for ${other}. One question stands for one: ask this one in a question of its own, or pass it up as it is.`,
  late: (prompt: string, answer: string) => `> ${prompt.split("\n").join("\n> ")}\n\n${answer}`,
} as const;

/** One question of a send and the worker's question it stands for. */
export interface StandInLink {
  key: string;
  question: string;
  entry: InboxCoordinatorThread;
  worker: InboxQuestion;
  /** The choices that stand for none of the worker's: picked, they go to its agent as text. */
  as_text: string[];
}

/** An agent's question still waiting after its coordinator asked the person something without naming it. */
export interface StandInForgotten {
  question: string;
  prompt: string;
  /** The coordinator's own question, the one that reads most like it. */
  yours: string;
  alike?: true;
}

export interface StandInDeps {
  store: Pick<InboxStore, "dir" | "message" | "questionsOf" | "threadMessageIds" | "sendReply" | "savePicks" | "setStandIn" | "settleStandIn" | "reopenStandIn" | "subscribe">;
  coordinators: Pick<InboxCoordinatorStore, "list" | "passUp" | "takeBack" | "log">;
  on: () => boolean;
  threadOwner: (threadId: string) => { session: string } | null;
  /** A held thread on a linked computer as it last read (inbox-coordinator-linked.ts). */
  linked: (threadId: string) => InboxThread | null;
  /** A question's id behind a coordinator's inbox id (`i4101`); any other id as it is. */
  questionOf: (c: InboxCoordinator, id: string) => string;
  /** Where an answer goes when the asking agent's thread was given to another since. */
  givenTo: (asked: InboxMessage) => InboxReplyInput["to"] | null;
  /** A write to a linked computer, held while it is away (inbox-machines.ts `holdWrite`). */
  hold: (machine: string, route: string, body: Record<string, unknown>, thread: string, files: readonly OutboxFile[], waitMs?: number) => Promise<OutboxEntry | null> | null;
  held: (key: string) => OutboxEntry | null;
  /** Take back a held write that never left. */
  cancel: (key: string) => void;
  /** One item into the coordinator's inbox about a thread it holds, once per key; it wakes it. `said`: the agent's own words. */
  tell: (c: InboxCoordinator, threadId: string, key: string, detail: string, said: string | null) => void;
  log?: (line: string) => void;
  now?: () => number;
}

/** How long a press of Take back waits for a linked computer. */
const TAKE_BACK_WAIT_MS = 6000;
const neverLanded = (entry: OutboxEntry) => entry.state === "cancelled" || entry.state === "refused" || entry.state === "dropped" || (entry.state === "queued" && !entry.left);

/** The reply a delivered answer made on its computer, and the key its take-back goes under. */
const replyOf = (entry: OutboxEntry): string | null => {
  const reply = (entry.answer as { reply?: { id?: unknown } } | null)?.reply?.id;
  return typeof reply === "string" ? reply : null;
};
const backKey = (held: string) => `${held}-back`;

const refused = (words: string, code = "stand_in_refused") => new InboxError(code, words, { field: "body" });
const waits = (q: Pick<InboxQuestion, "state">) => q.state === "open" || q.state === "picked";

export function createCoordinatorStandIn(deps: StandInDeps) {
  const { store, coordinators } = deps;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => void process.stderr.write(`[coordinator questions] ${line}\n`));

  /** Replies a linked computer gave up, by the write that made each: a reading from before still says they stand. */
  const givenUp = new Map<string, string>();

  const coordinatorOf = (session: string | null, threadId: string | null): InboxCoordinator | null =>
    (deps.on() && session && threadId && coordinators.list().find((c) => !c.ended_at && c.thread_id === threadId && deps.threadOwner(c.thread_id)?.session === session)) || null;

  /** The worker's question as it stands now; null: its linked computer was not read yet; "gone": it is no more. */
  const workerOf = (threadId: string, machine: string | undefined, id: string): { q: InboxQuestion; message: InboxMessage } | "gone" | null => {
    const parts = questionParts(id);
    if (!parts) return "gone";
    if (machine) {
      const thread = deps.linked(threadId);
      if (!thread) return null;
      const message = thread.messages.find((m) => m.id === parts.message);
      const q = message?.questions?.find((x) => x.key === parts.key);
      if (q?.sent_reply_id && [...givenUp.values()].includes(q.sent_reply_id)) return null;
      return message && q ? { q, message: message as InboxMessage } : "gone";
    }
    const message = store.message(parts.message);
    const q = message && message.thread_id === threadId ? store.questionsOf(message.id).find((x) => x.key === parts.key) : undefined;
    return message && q ? { q, message } : "gone";
  };

  const entryOfQuestion = (c: InboxCoordinator, id: string) => {
    const message = questionParts(id)?.message;
    if (!message) return null;
    const threadId = store.message(message)?.thread_id;
    return c.managed.find((m) => isLiveEntry(m) && (m.machine ? deps.linked(m.thread_id)?.messages.some((x) => x.id === message) : m.thread_id === threadId)) ?? null;
  };

  /** The waiting question of this chat that already stands for `id`. */
  const standing = (entry: InboxCoordinatorThread, id: string): string | null => {
    const as = entry.passed_up?.find((p) => p.id === id)?.as;
    const parts = as ? questionParts(as) : null;
    const q = parts ? store.questionsOf(parts.message).find((x) => x.key === parts.key) : undefined;
    return q && waits(q) && q.stand_in?.question === id ? as! : null;
  };

  const linkOf = (c: InboxCoordinator, asked: { key: string; kind: InboxQuestion["kind"]; prompt: string; choices: InboxQuestion["choices"] }, raw: string, replaces: readonly string[]): StandInLink => {
    const W = STAND_IN_WORDS;
    const id = deps.questionOf(c, raw);
    if (!questionParts(id)) throw refused(W.badId(raw));
    const entry = entryOfQuestion(c, id);
    const worker = entry ? workerOf(entry.thread_id, entry.machine ?? undefined, id) : "gone";
    if (!entry || worker === null || worker === "gone" || worker.q.kind === "action") throw refused(W.notFound(id), "question_not_found");
    if (worker.message.author.kind === "agent" && isInboxPermissionSession(worker.message.author.session)) throw refused(W.permission(id), "permission_prompt");
    if (!waits(worker.q)) throw refused(W.closed(id, worker.q.state), "question_not_open");
    const by = standing(entry, id);
    if (by && !replaces.some((r) => by === r || by.startsWith(`${r}/`) || by.endsWith(`/${r}`))) throw refused(W.asked(id, by));
    const unknown = worker.q.kind === "text" ? [] : unknownStandsFor(asked, worker.q);
    if (unknown.length) throw refused(W.noChoice(unknown[0]!, id, worker.q.choices.map((choice) => choice.label)));
    return { key: asked.key, question: id, entry, worker: worker.q, as_text: asTextChoices(asked, worker.q) };
  };

  /** Before a send is written: every `For:` of its body, or a refusal. Nothing for a body without one. */
  const check = (input: { body: string; session: string | null; thread_id: string | null; supersedes?: readonly string[] | null }): StandInLink[] => {
    if (!/\bfor\b/i.test(input.body)) return [];
    const asked = parseInboxQuestionBlocks(input.body).filter((q) => q.parsed.stands_for);
    if (asked.length === 0) return [];
    const c = coordinatorOf(input.session, input.thread_id);
    if (!c) throw refused(STAND_IN_WORDS.notCoordinator);
    const links = asked.map((q) => linkOf(c, { key: q.key, kind: q.kind, prompt: q.prompt, choices: q.parsed.choices }, q.parsed.stands_for!, [...q.replaces, ...(input.supersedes ?? [])]));
    const twice = links.find((link, i) => links.findIndex((other) => other.question === link.question) !== i);
    if (twice) throw refused(STAND_IN_WORDS.twice(twice.question));
    return links;
  };

  const record = (c: InboxCoordinator, messageId: string, link: StandInLink, why: string | null) => {
    const as = `${messageId}/${link.key}`;
    const { entry } = link;
    const at = new Date(now());
    coordinators.passUp(c.id, entry.thread_id, [{ id: link.question, kind: "question", prompt: link.worker.prompt, why, from_message_id: messageId, as }], at);
    store.setStandIn(as, { question: link.question, thread_id: entry.thread_id, ...(entry.machine ? { machine: entry.machine } : {}) });
    coordinators.log(c.id, { kind: "passed_up", thread_id: entry.thread_id, text: `Asked question ${link.question} in your own words (${as})` }, at);
  };

  /** After the send: its questions stand for those. A replayed send finds them linked already. */
  const link = (message: InboxMessage, links: readonly StandInLink[]) => {
    if (links.length === 0 || !isAgentAuthor(message.author)) return;
    const c = coordinatorOf(message.author.session ?? null, message.thread_id);
    if (!c) return;
    for (const one of links) {
      if (!store.questionsOf(message.id).find((q) => q.key === one.key)?.stand_in) record(c, message.id, one, null);
    }
    later();
  };

  /** `pass-up <question> --as <its own question>`: one sent without its `For:` line. */
  const linkSent = (c: InboxCoordinator, id: string, as: string, why: string | null): StandInLink => {
    const parts = questionParts(as);
    const message = parts ? store.message(parts.message) : null;
    const own = message && message.thread_id === c.thread_id && message.author.kind === "agent" ? store.questionsOf(message.id).find((q) => q.key === parts!.key) : undefined;
    if (!own || own.kind === "action") throw new InboxError("question_not_found", STAND_IN_WORDS.noQuestion(as), { field: "as" });
    if (own.stand_in && own.stand_in.question !== id && !own.stand_in.settled) throw new InboxError("stand_in_refused", STAND_IN_WORDS.taken(as, own.stand_in.question), { field: "as" });
    if (!waits(own)) throw new InboxError("question_not_open", STAND_IN_WORDS.closed(as, own.state), { field: "as" });
    const made = linkOf(c, own, id, own.stand_in?.question === id ? [as] : []);
    record(c, parts!.message, made, why);
    later();
    return made;
  };

  /**
   * After a coordinator asked in its chat with no `For:`: its agents' questions that wait and that it has not passed up,
   * and one it has that reads like this one. Each with the new question it reads most like, the most alike first.
   */
  const forgotten = (message: InboxMessage): StandInForgotten[] => {
    if (!isAgentAuthor(message.author)) return [];
    const c = coordinatorOf(message.author.session ?? null, message.thread_id);
    const asked = c ? store.questionsOf(message.id).filter((q) => q.kind !== "action" && !q.stand_in && waits(q)) : [];
    if (!c || asked.length === 0) return [];
    const out: { one: StandInForgotten; alike: number }[] = [];
    for (const entry of c.managed) {
      if (!isLiveEntry(entry)) continue;
      const messages = entry.machine
        ? (deps.linked(entry.thread_id)?.messages ?? []).map((m) => ({ author: m.author, questions: m.questions ?? [], id: m.id }))
        : store.threadMessageIds(entry.thread_id).map((id) => ({ author: store.message(id)?.author, questions: store.questionsOf(id), id }));
      for (const m of messages) {
        if (m.author?.kind !== "agent" || isInboxPermissionSession(m.author.session)) continue;
        for (const q of m.questions) {
          if (q.kind === "action" || !waits(q)) continue;
          const id = `${m.id}/${q.key}`;
          const passed = entry.passed_up?.find((p) => p.id === id);
          if (passed?.as) continue;
          const best = asked.map((mine) => ({ mine, alike: questionsAlike(mine, q) })).reduce((a, b) => (b.alike > a.alike ? b : a));
          if (passed && best.alike < QUESTIONS_ALIKE) continue;
          out.push({ one: { question: id, prompt: q.prompt, yours: `${message.id}/${best.mine.key}` }, alike: best.alike });
        }
      }
    }
    return out.sort((a, b) => b.alike - a.alike).map(({ alike, one }) => ({ ...one, ...(alike >= QUESTIONS_ALIKE ? { alike: true as const } : {}) }));
  };

  /** A coordinator may be asking its own question with no open worker question to match. */
  const threadContextHint = (message: InboxMessage): string | null => {
    if (!isAgentAuthor(message.author) || !store.questionsOf(message.id).some(q => q.kind !== "action" && !q.stand_in && waits(q))) return null;
    const c = coordinatorOf(message.author.session ?? null, message.thread_id);
    if (!c?.managed.some(entry => !entry.released_at)) return null;
    let linked = false;
    forEachTopLevelLine(message.body, {}, line => {
      for (const ref of line.matchAll(/#thread=(msg_[A-Z0-9]{26})\b/g)) {
        if (c.managed.some(entry => entry.thread_id === ref[1])) linked = true;
      }
    });
    return linked ? null : "If this question is about a worker's work, the person cannot see which thread. Include [its name](#thread=msg_…) above the question, where to open it, their words with the time, and how it worked before. For a worker's existing question use pass-up or For: <question id>.";
  };

  // ── Keeping the two level ──────────────────────────────────────────────

  const passing = new Set<string>();
  const keyOf = (id: string, q: InboxQuestion, worker: InboxQuestion, late: boolean) => `stand-in-${id}-r${q.revision}-${late ? "late" : `w${worker.revision}`}`;

  /** The files of an answer (pictures pasted into Other), as this Inbox's pending uploads: the chat's reply holds them. */
  const filesOf = async (answer: QuestionAnswer, replyId: string | null): Promise<{ upload: string; name: string; path: string }[]> => {
    const attachments = (replyId ? store.message(replyId)?.attachments : null) ?? [];
    const named = (answer.images ?? []).flatMap((file) => attachments.find((a) => a.id === file.path.split("/")[0]) ?? []);
    return Promise.all(named.map(async (attachment: InboxAttachment) => {
      const upload = await inboxUploadFromAttachment(store.dir, attachment, "sent", { at: new Date(now()).toISOString() });
      return { upload: upload.upload_id, name: upload.name, path: attachment.id };
    }));
  };

  const pass = async (id: string, q: InboxQuestion, standIn: InboxStandIn, worker: { q: InboxQuestion; message: InboxMessage }, late: boolean) => {
    const answer = q.answer;
    if (!answer || passing.has(id)) return;
    passing.add(id);
    let moved = false;
    try {
      const files = await filesOf(answer, q.sent_reply_id);
      const images = files.flatMap((file) => {
        const was = answer.images?.find((x) => x.path.startsWith(`${file.path}/`));
        return was ? [{ ...was, path: `${file.upload}/${file.name}` }] : [];
      });
      const { images: _images, ...rest } = answerForWorker(q, answer, worker.q);
      const key = keyOf(id, q, worker.q, late);
      const words = late ? STAND_IN_WORDS.late(worker.q.prompt, formatQuestionAnswerText(rest)) : "";
      const passed = { revision: q.revision, at: new Date(now()).toISOString() };
      // A card's Skip closes the question and wakes no one, there as here.
      const skip = !late && rest.skipped === true && q.sent_reply_id === null;
      const questions = (value: QuestionAnswer) => (late ? [] : [{ key: worker.q.key, revision: worker.q.revision, answer: value }]);
      if (standIn.machine) {
        // Its files go up beside the words: the answer itself cannot name an upload of that computer.
        const route = `messages/${worker.message.id}/${skip ? "picks" : "reply"}`;
        void deps.hold(standIn.machine, route, { idempotency_key: key, ...(skip ? { skip_now: true, unsent_only: true } : { words, ...(files.length ? { uploads: files.map((file) => file.upload) } : {}) }), questions: questions(rest) }, standIn.thread_id, files);
        store.setStandIn(id, { ...standIn, passed: { ...passed, held: key, ...(skip ? { skip: true } : {}) } });
        return;
      }
      if (skip) {
        if (waits(worker.q)) store.savePicks(worker.message.id, questions(rest), { skipNow: true });
        store.setStandIn(id, { ...standIn, passed: { ...passed, skip: true } });
        return;
      }
      const attachments = files.length ? await inboxUploadAttachments(store.dir, files.map((file) => file.upload), passed.at) : [];
      // Taken back while its files were copied: it goes nowhere, and what the question is now is looked at next.
      const own = questionParts(id)!;
      const live = store.questionsOf(own.message).find((x) => x.key === own.key);
      moved = live?.state !== "sent" || live.revision !== q.revision || live.stand_in?.question !== standIn.question;
      if (moved) return removeInboxAttachmentFiles(store.dir, attachments);
      const to = deps.givenTo(worker.message);
      const sent = store.sendReply(worker.message.id, { idempotency_key: key, words, questions: questions(images.length ? { ...rest, images } : rest), ...(attachments.length ? { attachments } : {}), ...(to ? { to } : {}) });
      store.setStandIn(id, { ...standIn, passed: { ...passed, reply: sent.reply.id } });
    } catch (error) {
      // The next look tries again: the question still says it was not passed on.
      log(`the answer to ${id} did not reach ${standIn.question}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      passing.delete(id);
      if (moved) later();
    }
  };

  const unskip = (id: string, standIn: InboxStandIn, worker: { q: InboxQuestion; message: InboxMessage }) => {
    const entry = { key: worker.q.key, revision: worker.q.revision, answer: null };
    if (standIn.machine) void deps.hold(standIn.machine, `messages/${worker.message.id}/picks`, { idempotency_key: `stand-in-${id}-open-w${worker.q.revision}`, questions: [entry] }, standIn.thread_id, []);
    else store.savePicks(worker.message.id, [entry]);
    store.setStandIn(id, { ...standIn, passed: null });
  };

  /** Bring one question of a chat level with the worker's it stands for. */
  const level = (c: InboxCoordinator, entry: InboxCoordinatorThread, question: string, id: string) => {
    const parts = questionParts(id);
    const q = parts ? store.questionsOf(parts.message).find((x) => x.key === parts.key) : undefined;
    // Withdrawn by the coordinator, or its message is gone: the worker's question is nobody's on the person's side again.
    if (!q?.stand_in || q.stand_in.question !== question || q.state === "superseded") {
      coordinators.takeBack(c.id, entry.thread_id, [question]);
      if (q?.stand_in) store.setStandIn(id, null);
      return;
    }
    const standIn = q.stand_in;
    const worker = workerOf(standIn.thread_id, standIn.machine, question);
    // Refused there because its question moved meanwhile (picked in its own thread): it goes again as that question is now.
    const held = standIn.passed?.held ? deps.held(standIn.passed.held) : null;
    if (held && (held.state === "refused" || held.state === "dropped") && worker !== null && worker !== "gone" && waits(worker.q) && keyOf(id, q, worker.q, false) !== standIn.passed!.held) {
      return void store.setStandIn(id, { ...standIn, passed: null });
    }
    // Take back there landed after the press stopped waiting for it: the agent has no answer, so this card is open too.
    const back = held?.state === "delivered" && q.state === "sent" ? deps.held(backKey(standIn.passed!.held!)) : null;
    const gaveUp = back?.state === "delivered" ? replyOf(held!) : null;
    if (gaveUp) {
      givenUp.set(standIn.passed!.held!, gaveUp);
      return store.reopenStandIn(id);
    }
    // Settled as skipped from a reading a linked computer has since answered past: opened, and it settles with that answer.
    if (standIn.settled?.state === "answered" && q.answer?.skipped && worker !== null && worker !== "gone" && worker.q.sent_reply_id !== null && worker.q.answer && !worker.q.answer.skipped) return store.reopenStandIn(id);
    const move = standInMove({ state: q.state, revision: q.revision, stand_in: standIn }, worker === null || worker === "gone" ? worker : worker.q);
    if (!move) return;
    if (move.do === "reopen") return store.reopenStandIn(id);
    if (move.do === "seen") return store.setStandIn(id, { ...standIn, passed: { ...standIn.passed!, seen: true } });
    // Told before the card settles: a look after a stop finds it told, so it is told once and never lost.
    const tellClosed = (how: StandInClosedHow, reason: string | null) =>
      deps.tell(c, entry.thread_id, `${question} closed with ${id}`, standInClosedWords(how, entry.passed_up?.find((p) => p.id === question)?.prompt ?? q.prompt, id), reason);
    if (worker === null || worker === "gone") {
      if (move.do !== "settle") return;
      tellClosed("gone", null);
      store.settleStandIn(id, { state: "closed", at: new Date(now()).toISOString() }, null, INBOX_PERSON);
      return;
    }
    if (move.do === "unskip") {
      // Answered there since, or before the Skip: its agent has that answer, and this card takes it next.
      if (!worker.q.answer?.skipped || worker.q.sent_reply_id !== null) return store.setStandIn(id, { ...standIn, passed: null });
      return unskip(id, standIn, worker);
    }
    if (move.do === "pass") return void pass(id, q, standIn, worker, move.late);
    const by = isInboxCoordinatorPick(worker.q.picked_by) ? "coordinator" : "person";
    const answer = worker.q.answer ? answerForChat(q, { ...worker.q.answer, images: undefined }, worker.q) : null;
    // Taken back or replaced by its agent: who, and the few words it gave on why. Mark read there is the person's own.
    const reason = move.state === "replaced" ? (worker.q.superseded_by?.reason ?? null) : null;
    const author = worker.message.author;
    const closedBy = move.state === "replaced" && isAgentAuthor(author) ? author.name?.trim() || (author.host ? (INBOX_HOST_NAMES[author.host] ?? author.host) : "An agent") : null;
    if (move.state === "replaced") tellClosed(worker.q.superseded_by?.key ? "replaced" : "taken back", reason);
    else if (move.state === "closed" && !worker.q.set_aside_at) tellClosed("archived", null);
    store.settleStandIn(id, { state: move.state, by, at: worker.q.picked_at ?? new Date(now()).toISOString(), ...(closedBy ? { closed_by: closedBy } : {}), ...(reason ? { reason } : {}) }, answer, worker.q.picked_by ?? INBOX_PERSON);
  };

  const look = () => {
    if (!deps.on()) return;
    for (const c of coordinators.list()) {
      if (c.ended_at) continue;
      for (const entry of c.managed) {
        if (entry.released_at) continue;
        for (const item of entry.passed_up ?? []) {
          if (!item.as) continue;
          try {
            level(c, entry, item.id, item.as);
          } catch (error) {
            log(`${item.as} and ${item.id}: ${error instanceof Error ? error.message : String(error)}`);
          }
        }
      }
    }
  };

  /**
   * Before the person's reply in the chat is taken back: each linked computer its answers went to gives them up first
   * (its agent may have them, and then this is refused in that computer's words). Answers given here go with the reply.
   */
  const beforeTakeBack = async (message: InboxMessage): Promise<void> => {
    if (!message.passed_on || message.taken_back_at) return;
    for (const id of store.threadMessageIds(message.thread_id)) {
      for (const q of store.questionsOf(id)) {
        const { machine, thread_id, passed } = q.stand_in ?? {};
        if (q.sent_reply_id !== message.id || !machine || !thread_id || !passed?.held) continue;
        const entry = deps.held(passed.held);
        if (!entry || neverLanded(entry)) continue;
        const reply = entry.state === "delivered" ? replyOf(entry) : null;
        if (!reply) throw new InboxError("cannot_take_back", STAND_IN_WORDS.notBack);
        const key = backKey(passed.held);
        const back = await deps.hold(machine, `messages/${reply}/take-back`, { idempotency_key: key }, thread_id, [], TAKE_BACK_WAIT_MS);
        if (back?.state === "delivered") {
          givenUp.set(passed.held, reply);
          continue;
        }
        const answer = (back?.state === "refused" ? back.answer : null) as { code?: unknown; error?: unknown } | null;
        if (typeof answer?.code === "string" && typeof answer.error === "string") throw new InboxError(answer.code, answer.error);
        deps.cancel(key);
        throw new InboxError("cannot_take_back", STAND_IN_WORDS.notBack);
      }
    }
  };

  let timer: ReturnType<typeof setTimeout> | null = null;
  /** After the write that moved one side is whole: a Send writes its answers before its reply. */
  const later = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      look();
    }, 0);
    (timer as { unref?: () => void }).unref?.();
  };
  const unsubscribe = store.subscribe((line) => {
    // A thread's root line is where it is archived.
    if (line.kind === "question" || (line.kind === "message" && line.record.id === line.record.thread_id)) later();
  });
  later();

  return {
    check,
    link,
    linkSent,
    forgotten,
    threadContextHint,
    beforeTakeBack,
    /** The store's side of a take-back (`InboxStore.heldAnswers`). */
    heldAnswers: {
      takeable: (key: string) => givenUp.has(key) || ((entry) => !!entry && neverLanded(entry))(deps.held(key)),
      take: (key: string) => void (givenUp.has(key) || deps.cancel(key)),
    },
    /** The coordinator took the worker's question back: its own is an ordinary one again. */
    unlink: (as: string) => store.setStandIn(as, null),
    /** A linked computer said something new, or a coordinator's record moved. */
    changed: later,
    stop() {
      unsubscribe();
      if (timer) clearTimeout(timer);
    },
  };
}
export type CoordinatorStandIn = ReturnType<typeof createCoordinatorStandIn>;
