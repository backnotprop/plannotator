/**
 * A coordinator's own question asked in place of a worker's (its `For:` line, docs/agent-guides/inbox-coordinator.md),
 * pure: what the person's answer to one is on the other, and which side is behind. The records are the chat's question
 * (`InboxQuestionRecord.stand_in`) and the worker's own; packages/server/inbox-coordinator-stand-in.ts brings them level.
 */
import type { QuestionAnswer, QuestionKind } from "@plannotator/core/question-block";
import type { InboxQuestion, InboxQuestionState, InboxStandIn } from "@plannotator/core/inbox-types";

type Asked = Pick<InboxQuestion, "key" | "kind" | "prompt"> & { choices: readonly { label: string; stands_for?: string }[] };

const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
/** The same words first, so two labels that differ only in case stay apart. */
const labelIn = (choices: readonly { label: string }[], label: string): string | null => (choices.find((c) => c.label === label) ?? choices.find((c) => same(c.label, label)))?.label ?? null;

/** The worker's choice one of the coordinator's stands for: the one it names, else the one that reads the same. Null: none. */
export const standsForChoice = (choice: Asked["choices"][number], worker: Pick<Asked, "kind" | "choices">): string | null => (worker.kind === "text" ? null : labelIn(worker.choices, choice.stands_for ?? choice.label));

/** A `For:` under a choice that names no choice of the worker's question. */
export const unknownStandsFor = (asked: Asked, worker: Pick<Asked, "kind" | "choices">): string[] =>
  asked.choices.flatMap((c) => (c.stands_for !== undefined && labelIn(worker.choices, c.stands_for) === null ? [c.stands_for] : []));

/** The coordinator's choices that stand for none of the worker's: picked, they go as text. */
export const asTextChoices = (asked: Asked, worker: Pick<Asked, "kind" | "choices">): string[] => (worker.kind === "text" ? [] : asked.choices.flatMap((c) => (standsForChoice(c, worker) === null ? [c.label] : [])));

const written = (parts: readonly (string | null | undefined)[]) => parts.filter((p): p is string => !!p && p.trim() !== "").join("\n\n");

/** `answer`, given with the labels of one question, as the same answer to `to`: `labels` finds a picked label's own there. */
function carried(answer: QuestionAnswer, to: Asked, labels: (label: string) => string | null): QuestionAnswer {
  const base = { v: 1 as const, key: to.key, kind: to.kind as QuestionKind, prompt: to.prompt, ...(answer.note ? { note: answer.note } : {}), ...(answer.images?.length ? { images: answer.images.map((file) => ({ ...file })) } : {}) };
  if (answer.skipped) return { ...base, selected: [], skipped: true };
  if (to.kind === "text") return { ...base, selected: [], text: written([answer.selected.join(", "), answer.other, answer.text]) };
  const found = answer.selected.map((label) => ({ label, there: labels(label) }));
  const known = [...new Set(found.flatMap((f) => (f.there === null ? [] : [f.there])))];
  // One choice there, several picked here: none is dropped, so all of them go in words.
  const fits = to.kind === "multi" || known.length <= 1;
  const other = written([found.filter((f) => !fits || f.there === null).map((f) => f.label).join(", "), answer.other, answer.text]);
  return { ...base, selected: fits ? known : [], ...(other ? { other } : {}) };
}

/** The person's answer to the coordinator's question, as their answer to the worker's. */
export const answerForWorker = (asked: Asked, answer: QuestionAnswer, worker: Asked): QuestionAnswer =>
  carried(answer, worker, (label) => {
    const choice = asked.choices.find((c) => c.label === label);
    return choice ? standsForChoice(choice, worker) : null;
  });

/** An answer the worker's question got elsewhere, as it reads on the coordinator's card. */
export const answerForChat = (asked: Asked, answer: QuestionAnswer, worker: Asked): QuestionAnswer =>
  carried(answer, asked, (label) => asked.choices.find((c) => standsForChoice(c, worker) === label)?.label ?? null);

const COMMON = new Set("the and for are was you your this that with from should which what when how does can will have has not its our any all one two ask way does into than then them they".split(" "));
const wordsOf = (text: string) => new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => w.length > 2 && !COMMON.has(w)));

/** How much two questions read alike, 0 to 1: the share of the shorter one's words (prompt and choices) the other has too. */
export function questionsAlike(a: Pick<Asked, "prompt" | "choices">, b: Pick<Asked, "prompt" | "choices">): number {
  const [x, y] = [a, b].map((q) => wordsOf([q.prompt, ...q.choices.map((c) => c.label)].join(" "))) as [Set<string>, Set<string>];
  const [few, many] = x.size <= y.size ? [x, y] : [y, x];
  return few.size === 0 ? 0 : [...few].filter((w) => many.has(w)).length / few.size;
}
/** From here on, a question the coordinator already passed up as it is is named too: it looks asked twice. */
export const QUESTIONS_ALIKE = 0.5;

export type StandInMove =
  /** The person's answer goes to the worker's agent; `late`: its question closed meanwhile, so it goes in words. */
  | { do: "pass"; late: boolean }
  /** The worker's question was answered, or the person set it aside there: the coordinator's card says so. */
  | { do: "settle"; state: "answered" | "closed" }
  /** The worker's question ended with no answer from the person: the coordinator's card stays open as its own. */
  | { do: "let go"; why: StandInLetGo }
  /** The worker's question is open again: the coordinator's card is too. */
  | { do: "reopen" }
  /** A skip that went is undone on the coordinator's card. */
  | { do: "unskip" }
  /** The answer that went was seen there: from now on, open there means it was taken back. */
  | { do: "seen" };

/** How the worker's side ended unanswered: its agent took it back or replaced it, its thread was archived, or it is gone. */
export type StandInLetGo = { by: "taken back" } | { by: "replaced"; with: string } | { by: "archived" } | { by: "gone" };

type WorkerSide = { state: InboxQuestionState; set_aside_at?: string | null; superseded_by?: { message_id: string; key: string | null } | null };

const letGoOf = (worker: WorkerSide | "gone"): StandInLetGo =>
  worker === "gone" ? { by: "gone" }
    : worker.state !== "superseded" ? { by: "archived" }
      : worker.superseded_by?.key ? { by: "replaced", with: `${worker.superseded_by.message_id}/${worker.superseded_by.key}` }
        : { by: "taken back" };

/** What the coordinator is told when its card lets go (DRAFT words: the owner approves them). */
export function standInLetGoWords(why: StandInLetGo, prompt: string, as: string): string {
  const asked = `"${prompt.replace(/\s+/g, " ").trim().slice(0, 60)}"`;
  const what = why.by === "taken back" ? `its agent took back ${asked} unanswered`
    : why.by === "replaced" ? `its agent replaced ${asked} with ${why.with} unanswered`
      : why.by === "archived" ? `its thread was archived with ${asked} unanswered`
        : `${asked} is gone from its thread unanswered`;
  return `${what}; your question ${as} stays open, and its answer now comes to you, not to the agent`;
}

const waits = (state: InboxQuestionState) => state === "open" || state === "picked";
const answered = (state: InboxQuestionState) => state === "sent" || state === "answered_in_reply";

/** What brings the two level, or null. `worker` null: not known now (a linked computer not read yet); `gone`: its question is no more. */
export function standInMove(chat: { state: InboxQuestionState; revision: number; stand_in: InboxStandIn }, worker: WorkerSide | "gone" | null): StandInMove | null {
  if (worker === null) return null;
  const { settled, passed } = chat.stand_in;
  const there = worker === "gone" ? "closed" : worker.state;
  if (settled) return waits(there) ? { do: "reopen" } : null;
  if (waits(chat.state)) {
    if (waits(there)) return null;
    // Answered there by this card, which the person opened again: their next Send goes there too.
    if (passed && answered(there)) return passed.skip ? { do: "unskip" } : null;
    if (answered(there)) return { do: "settle", state: "answered" };
    // The person's own Mark read there is their answer; anything else unanswered leaves this card the only one asking.
    if (worker !== "gone" && there === "closed" && worker.set_aside_at) return { do: "settle", state: "closed" };
    return { do: "let go", why: letGoOf(worker) };
  }
  if (chat.state !== "sent") return null;
  if (passed?.revision !== chat.revision) return { do: "pass", late: !waits(there) && !answered(there) };
  if (waits(there)) return passed.seen ? { do: "reopen" } : null;
  return passed.seen ? null : { do: "seen" };
}
