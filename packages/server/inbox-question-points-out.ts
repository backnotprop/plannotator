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

/** A line that shows a thing by itself, a drawing (a fenced `html`, `svg`, `mermaid` or plain-text mock) or `<svg>`. */
const SHOWING_LINE_RE = /^\s*(?:[-*]\s+)?(?:`{3,}|~{3,}|(?:[*_]{1,2})?(?:Shows|Before|After|Prototype|Try)(?:[*_]{1,2})?\s*:|<svg\b)/im;
/** A link to something to open; a link into a thread (`#thread=…`) or to a PR or an issue shows no screen. */
const LINK_RE = /\[[^\]\n]+\]\((?!#)(?![^)\s]*\/(?:pull|pulls|issues|merge_requests)\/)[^)\s]+[^)\n]*\)/;

/** The block shows something itself, in any form the card accepts. */
const showsSomething = (text: string) => PICTURE_IN_BLOCK_RE.test(text) || SHOWING_LINE_RE.test(text) || LINK_RE.test(text);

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
      if (!text || showsSomething(text)) continue;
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
        ` "${words}" points at ${outside === 1 ? "something" : `${outside} things`} the message shows outside this question. The card is often shown alone, so it lists ${outside === 1 ? "it" : "them"} under the question; inside the block you decide what each one is. Put it there next time: \`- [ ] Label — ![alt](path) what it means\` when a picture is a choice, \`Shows: ![alt](path) why it matters\` when it is what the question is about. If which picture is which matters here, send it again now with reply_to "${messageId}" and supersedes "${messageId}/${question}".`,
    )
    .join("");
}

/** A thing that stands somewhere on a screen, as agents name it. No page or link here: where a page goes is often its address. */
const CONTROL =
  "(?:buttons?|icons?|badges?|menus?|sidebars?|toolbars?|footers?|headers?|banners?|tooltips?|popovers?|modals?|dialogs?|drawers?|drop-?downs?|tabs?|toggles?|switch(?:es)?|cards?|rows?|panels?|dots?|composer|search (?:bar|box|field))";
/** The same, with what can look some way or show something but has no place of its own. */
const PART = `(?:${CONTROL}|pages?|screens?|windows?|labels?|links?|layout|dark mode|empty state)`;
/** What shows something on a screen. Not a link or a label: what those show is their words. */
const SHOWING_PART = `(?:${CONTROL}|pages?|screens?|windows?|empty state)`;
/**
 * A line that names a document, not a screen: "What should the onboarding doc's second page show?", "the release
 * notes' first link". Its pages and links are the document's, so the line gets no hint.
 */
const DOCUMENT_RE =
  /\b(?:docs?|documents?|documentation|notes|readme|e-?mails?|newsletters?|pdfs?|slides?|slide ?decks?|decks?|reports?|articles?|blog|posts?|changelog|specs?|wiki|guides?|plans?|tickets?|issues?|pull requests?|prs?|commits?|letters?|books?|papers?)\b/i;
/** Up to four words before it ("the new", "each thread's"). */
const BEFORE_PART = "(?:[\\w'’-]+ ){0,4}?";
const PERSON = "(?:you|they|i|we|someone|somebody|people|users?|(?:the|a) (?:person|user|reader|visitor|customer))";
const GESTURE = "(?:taps?|clicks?|press(?:es)?|hovers?|swipes?|drags?|long-press(?:es)?|double-clicks?)";
/**
 * First lines that can only be about what the person sees or does on a screen. A screen word alone is not enough:
 * "Should the Export button include deleted projects?" asks what is exported, not how the button looks. English only.
 */
const SCREEN_PROMPT_RE = new RegExp(
  [
    `\\bwhere (?:should|do|does|would|will|could) ${BEFORE_PART}${CONTROL} (?:go|sit|stand|appear|show(?: up)?|be|live|open)(?= ?(?:[?,;:]|$|on\\b|in the (?:header|sidebar|menu|toolbar|footer|window|page|app)\\b))`,
    `\\bhow should ${BEFORE_PART}${PART} look(?! (?:up|for|at)\\b)`,
    `\\bwhat (?:should|does) ${BEFORE_PART}${SHOWING_PART} show\\b`,
    `\\bwhat should ${BEFORE_PART}${PART} look like\\b`,
    `\\bwhich (?:[\\w'’-]+ )?(?:look|layout|mock-?up|icon|animation|colou?r) (?:should|do|does) ${BEFORE_PART}${PART} (?:use|have|get|take)\\b`,
    `\\bwhat (?:should happen|happens) (?:when|if|after|once) ${PERSON} ${GESTURE}\\b`,
    `\\b(?:when|if|after|once) ${PERSON} ${GESTURE}\\b.*\\bwhat (?:should happen|happens)\\b`,
    `\\bwhat should (?:a|the) (?:tap|click|press|swipe|hover|long press|double click) (?:on |of )?.*\\bdo\\b`,
  ].join("|"),
  "i",
);
export interface QuestionWithoutPictures {
  /** The question's key. */
  question: string;
  /** Its first line, at most 60 characters. */
  prompt: string;
  /** The choices with no picture that stand between two that have one; [] when the question shows nothing at all. */
  choices: string[];
}

/**
 * Questions about a screen that lack pictures (the person, 2026-12-16: "I can't answer a question without the
 * context"). A false alarm costs more than a miss: the agent sends the card again and a pick already made on it is
 * lost. So there are two cases only:
 *
 *  - the first line can only be about a screen (SCREEN_PROMPT_RE) and the block shows nothing: no picture, film, page,
 *    prototype, drawing, `Shows:` or before and after of any kind;
 *  - a pick-one question has a choice with no picture between two that have one. The first and the last choice are
 *    often rightly plain ("As today", "Neither"), and a pick-several question may mix both kinds.
 *
 * The second case reads no words, so it works in every language. The first reads English; a question in another
 * language gets no hint, and the agent has the rule itself (INBOX_SCREEN_RULE) from the tool.
 *
 * A question whose choices have pictures is never asked for today's view: only its agent knows whether there is one.
 * `skip`: keys another advice already speaks of. Pure; never throws.
 */
export function questionsWithoutPictures(body: string, skip: readonly string[] = []): QuestionWithoutPictures[] {
  try {
    if (typeof body !== "string" || !body.includes(":::question")) return [];
    const blocks = new Map(findQuestionBlocks(body, { frontmatter: false }).map((b) => [b.key, b.text]));
    const out: QuestionWithoutPictures[] = [];
    for (const q of parseInboxQuestionBlocks(body)) {
      const text = blocks.get(q.key);
      if (!text || skip.includes(q.key)) continue;
      const line = q.prompt.replace(/\s+/g, " ").trim();
      const prompt = line.length > 60 ? `${line.slice(0, 59)}…` : line;
      const { choices } = q.parsed;
      const pictured = choices.flatMap((choice, i) => (choice.image ? [i] : []));
      if (pictured.length > 0) {
        if (q.kind !== "single") continue;
        const missing = choices.slice(pictured[0], pictured.at(-1)).filter((choice) => !choice.image && !choice.prototype);
        if (missing.length > 0) out.push({ question: q.key, prompt, choices: missing.map((choice) => choice.label) });
        continue;
      }
      if (showsSomething(text)) continue;
      const words = blankCode(line);
      if (SCREEN_PROMPT_RE.test(words) && !DOCUMENT_RE.test(words)) out.push({ question: q.key, prompt, choices: [] });
    }
    return out;
  } catch {
    return [];
  }
}

/** Words that ask how something looks or where it sits. Wide on purpose: it only keeps a note away. */
const LOOK_WORDS_RE =
  /\b(?:look(?:s|ing)?(?! (?:into|up|for|at|over|through)\b)|layouts?|designs?|styl(?:e|es|ing)|colou?rs?|fonts?|icons?|appearance|appears?|visual(?:ly|s)?|mock-?ups?|screenshots?|animations?|themes?|dark mode|light mode|spacing|placement)\b/i;

/**
 * The questions that are about how something looks: a picture or anything shown in the block, a picture choice, or
 * words that ask about a look or a place on screen. These never get the "you could do it yourself" note (do-it.ts):
 * a look is the person's to pick, even with a recommendation. Pure; never throws.
 */
export function questionsAboutLooks(body: string): string[] {
  try {
    if (typeof body !== "string" || !body.includes(":::question")) return [];
    const blocks = new Map(findQuestionBlocks(body, { frontmatter: false }).map((b) => [b.key, b.text]));
    return parseInboxQuestionBlocks(body).flatMap((q) => {
      const text = blocks.get(q.key) ?? "";
      const words = blankCode(q.prompt.replace(/\s+/g, " "));
      const about = showsSomething(text) || q.parsed.choices.some((choice) => choice.image || choice.prototype) || SCREEN_PROMPT_RE.test(words) || LOOK_WORDS_RE.test(words);
      return about ? [q.key] : [];
    });
  } catch {
    return [];
  }
}

/** The result's advice for each, text that joins the sent line. Conditional on purpose: the agent may have nothing to show. "" when there is none. */
export function questionsWithoutPicturesText(messageId: string, list: readonly QuestionWithoutPictures[]): string {
  return list
    .map(({ question, prompt, choices }) => {
      // A resend replaces the card: a pick on it would be lost, and an answered one would stand beside a new open copy.
      // `@0` (the revision it was sent at) makes the server refuse the resend once the person has touched it, however
      // late the agent checked; the words say what to do then.
      const resend = `resend with reply_to "${messageId}" and supersedes ["${messageId}/${question}@0"]; if the person has picked or answered by then, that is refused and nothing is lost: send the pictures as a reply instead`;
      return choices.length > 0
        ? ` "${prompt}": ${choices.map((label) => JSON.stringify(label)).join(", ")} ${choices.length === 1 ? "has" : "have"} no picture between choices that do. If you add ${choices.length === 1 ? "it" : "them"}, ${resend}.`
        : ` "${prompt}" asks about a screen and shows none. If you add pictures (one per choice, \`- [ ] A · Label — ![Label](path) what changes\`, and today at most once, as its own choice or \`Shows: ![Today](path)\`; \`Where:\` / \`Before:\` / \`After:\` only for one small yes-or-no change), ${resend}.`;
    })
    .join("");
}
