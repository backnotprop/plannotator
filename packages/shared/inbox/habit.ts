/**
 * The person keeps answering the same kind of question the same way (the owner, 2026-12-15): an agent sees only its own
 * question, the Inbox sees them all. When a reply takes an agent's recommendation as it stood, and questions like it in
 * other threads were answered the same way, the wake names them and the agent judges whether they are one kind and saves
 * one rule (`add_rule`). A hint only: nothing is saved here, nothing is asked of the person. Pure; the words to compare
 * are the question's own and its recommended choice's.
 */
import { isInboxCoordinatorPick, type InboxQuestionRecord } from "@plannotator/core/inbox-types";

/** How alike two questions must be (cosine over their words, 0 to 1), and how far back one counts. */
export const INBOX_HABIT_ALIKE = 0.45;
export const INBOX_HABIT_DAYS = 30;
/** Earlier questions answered the same way before the wake says so, and how many it names. */
export const INBOX_HABIT_EARLIER = 2;
const NAMED = 3;
/** Of the questions alike, the share that must have been answered by taking the recommendation as it stood. */
const SAME_SHARE = 0.8;

const COMMON = new Set(
  "the and for are this that you your our with from does should which what how when where can could would will not yes now have has into its their they them then than more but was were who why all any".split(" "),
);

const wordsOf = (text: string): string[] =>
  (text.toLowerCase().match(/\p{L}{3,}/gu) ?? []).filter((word) => !COMMON.has(word)).map((word) => (word.length > 4 && word.endsWith("s") ? word.slice(0, -1) : word));

const recommendedOf = (question: InboxQuestionRecord): string[] => question.parsed.choices.filter((choice) => choice.recommended).map((choice) => choice.label);

/** The person's own sent answer, not a skip, a coordinator's pick or an answer in someone else's words. */
export const inboxHabitAnswered = (question: InboxQuestionRecord): boolean =>
  question.kind !== "action" && !!question.answer && !question.answer.skipped && question.sent_reply_id !== null && question.sent_revision === question.revision && !isInboxCoordinatorPick(question.picked_by);

/** They took the recommendation and added nothing. */
export function inboxTookAsIs(question: InboxQuestionRecord): boolean {
  if (!inboxHabitAnswered(question)) return false;
  const answer = question.answer!;
  const recommended = recommendedOf(question);
  if (recommended.length === 0 || answer.other?.trim() || answer.text?.trim() || answer.note?.trim()) return false;
  return answer.selected.length === recommended.length && recommended.every((label) => answer.selected.includes(label));
}

export interface InboxHabit {
  question: InboxQuestionRecord;
  earlier: InboxQuestionRecord[];
}

/**
 * Of `now` (the questions one reply answered), those taken as recommended with enough alike before them, taken the same
 * way in at least two other threads. `threadOf`: a question's thread.
 */
export function inboxHabits(now: readonly InboxQuestionRecord[], all: Iterable<Readonly<InboxQuestionRecord>>, threadOf: (question: InboxQuestionRecord) => string | null, at: number): InboxHabit[] {
  const asked = now.filter(inboxTookAsIs);
  if (asked.length === 0) return [];
  const since = at - INBOX_HABIT_DAYS * 86_400_000;
  const mine = new Set(now.map((question) => question.id));
  const past = [...all].filter((question) => !mine.has(question.id) && inboxHabitAnswered(question) && Date.parse(question.picked_at ?? "") >= since) as InboxQuestionRecord[];
  if (past.length < INBOX_HABIT_EARLIER) return [];
  const counts = new Map<string, Map<string, number>>();
  const inHowMany = new Map<string, number>();
  for (const question of [...asked, ...past]) {
    const words = new Map<string, number>();
    for (const word of wordsOf([question.prompt, ...recommendedOf(question)].join(" "))) words.set(word, (words.get(word) ?? 0) + 1);
    counts.set(question.id, words);
    for (const word of words.keys()) inHowMany.set(word, (inHowMany.get(word) ?? 0) + 1);
  }
  const total = counts.size;
  const weighed = (id: string): Map<string, number> => {
    const weights = new Map([...counts.get(id)!].map(([word, n]) => [word, (1 + Math.log(n)) * Math.log(1 + total / inHowMany.get(word)!)] as const));
    const size = Math.hypot(...weights.values()) || 1;
    return new Map([...weights].map(([word, weight]) => [word, weight / size]));
  };
  const before = past.map((question) => ({ question, weights: weighed(question.id) }));
  const habits: InboxHabit[] = [];
  for (const question of asked) {
    const weights = weighed(question.id);
    const alike = before
      .map((other) => ({ question: other.question, score: [...weights].reduce((sum, [word, weight]) => sum + weight * (other.weights.get(word) ?? 0), 0) }))
      .filter((other) => other.score >= INBOX_HABIT_ALIKE)
      .sort((a, b) => b.score - a.score);
    const same = alike.filter((other) => inboxTookAsIs(other.question)).map((other) => other.question);
    const threads = new Set(same.map(threadOf));
    threads.delete(threadOf(question));
    if (same.length >= INBOX_HABIT_EARLIER && threads.size >= 2 && same.length / alike.length >= SAME_SHARE) habits.push({ question, earlier: same.slice(0, NAMED) });
  }
  return habits;
}

const oneLine = (text: string): string => {
  const line = text.replace(/[*_`"]+/g, "").replace(/\s+/g, " ").trim();
  return line.length > 120 ? `${line.slice(0, 119).trimEnd()}…` : line;
};

/** The wake's paragraph, or "" with no habit. `replyId`: the person's reply it rides on. */
export function inboxHabitParagraph(habits: readonly InboxHabit[], replyId: string): string {
  if (habits.length === 0) return "";
  return [
    "The person keeps taking the recommendation on questions like yours:",
    ...habits.map(({ question, earlier }) => `- "${oneLine(question.prompt)}" now, and before: ${earlier.map((other) => `"${oneLine(other.prompt)}"`).join(", ")}.`),
    `If these are one kind and none of their rules covers it, save one short rule (add_rule, reply_to: "${replyId}") and tell them in one line that you did. Don't ask them about the rule. Leave it when the questions only look alike, or when the next one could cost money, lose data or be impossible to undo.`,
  ].join("\n");
}
