/**
 * send_message's "points at pictures outside it" advice: a question that asks about pictures, films or pages that
 * stand only in the message around its block ("finish it like these pictures", "Is this the card you want?").
 *
 * A card is often shown alone: in Decide, in a coordinator's chat, in Only questions. It now brings those pictures
 * along as a list (core `inbox-question-alone.ts`), but only the agent knows which picture belongs to which words,
 * and a picture choice beats a list. So the agent is told once, at the send. The person, 2026-12-16: "they're
 * referencing images in their question cards, and I can't see the goddamn images".
 *
 * It fires only when the question itself points: words such as "like this", "these pictures", "shown above", "the
 * screenshot below", or a prompt that opens with "Is this…" / "Does this…". A plain question under a report's
 * pictures is none of this (the owner, 2026-11-11: "not every question needs pictures"). A question whose choices
 * the outside pictures show one by one has its own, stronger advice (`inbox-picture-choices.ts`); the send leaves it
 * out here.
 *
 * Pure; never throws on any body.
 */
import { questionAround } from "@plannotator/core/inbox-question-alone";
import { findQuestionBlocks } from "@plannotator/core/question-block";
import { parseInboxQuestionBlocks } from "@plannotator/core/inbox-questions";
import { blankCode } from "@plannotator/shared/inbox/message-images";

/** What the person looks at, as agents name it. */
const SEEN = "(?:pictures?|images?|screenshots?|screens?|shots?|mocks?|mock-?ups?|films?|videos?|recordings?|clips?|drawings?|designs?)";
/** Words that point at something shown: at most one capture, the words themselves, for the advice. */
const POINTS_RE = new RegExp(
  [
    `\\b(?:like|as in|as on|see|in|on|from) (?:this|these|the|those) (?:\\w+ )?${SEEN}\\b`,
    `\\b(?:this|these|those|both|the (?:two|three|four|first|second|third|last)) ${SEEN}\\b`,
    `\\b${SEEN} (?:above|below)\\b`,
    `\\b(?:shown|pictured|drawn|seen|as) (?:above|below)\\b`,
    `\\blike (?:this|these|so)\\b`,
  ].join("|"),
  "i",
);
/** A prompt that asks about a thing it does not name: "Is this the card you want?", "Does this look right?". */
const DEICTIC_PROMPT_RE = /^(?:\W*)(?:is|are|was|were|does|do|did|should|can|could|would|will) (?:this|these|it look|they look)\b/i;
/** A picture anywhere in the block: the question shows something itself. */
const PICTURE_IN_BLOCK_RE = /!\[[^\]\n]*\]\(|<img\b/i;

export interface QuestionPointsOut {
  /** The question's key. */
  question: string;
  /** The words that point, as written, at most 60 characters. */
  words: string;
  /** How many pictures, films and pages of the message the block does not name. */
  outside: number;
}

/** Each open-ended pointer once, in block order. `skip`: keys another advice already speaks of. */
export function questionsPointingOut(body: string, skip: readonly string[] = []): QuestionPointsOut[] {
  try {
    if (typeof body !== "string" || !body.includes(":::question")) return [];
    const blocks = new Map(findQuestionBlocks(body, { frontmatter: false }).map((b) => [b.key, b.text]));
    const out: QuestionPointsOut[] = [];
    for (const q of parseInboxQuestionBlocks(body)) {
      if (skip.includes(q.key)) continue;
      const text = blocks.get(q.key);
      if (!text || PICTURE_IN_BLOCK_RE.test(text)) continue;
      const outside = questionAround(body, q.key).length;
      if (outside === 0) continue;
      const words = DEICTIC_PROMPT_RE.exec(q.prompt) ? q.prompt : POINTS_RE.exec(blankCode(text))?.[0];
      if (!words) continue;
      const said = words.replace(/\s+/g, " ").trim();
      out.push({ question: q.key, words: said.length > 60 ? `${said.slice(0, 59)}…` : said, outside });
    }
    return out;
  } catch {
    return [];
  }
}

/** The result's advice for each, a line of text that joins the sent line. "" when there is none. */
export function questionsPointingOutText(messageId: string, list: readonly QuestionPointsOut[]): string {
  return list
    .map(
      ({ question, words, outside }) =>
        ` "${words}" points at ${outside === 1 ? "something" : `${outside} things`} the message shows outside this question. The card is often shown alone, so it lists ${outside === 1 ? "it" : "them"} under the question; inside the block you decide what each one is. Put it there next time: \`- [ ] Label — ![alt](path) what it means\` when a picture is a choice, \`Shows: ![alt](path) why it matters\` when it is what the question is about. If which picture is which matters here, send it again with reply_to "${messageId}" and supersedes ["${messageId}/${question}@0"]; if the person has picked or answered by then, that is refused and nothing is lost: send the pictures as a reply instead.`,
    )
    .join("");
}
