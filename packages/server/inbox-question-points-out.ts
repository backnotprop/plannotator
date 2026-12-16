/**
 * Advice to the sender only. A card can appear alone, so look at each question separately.
 * A screen decision can be missing pictures even when the message has no other content.
 * A report outside a block is not evidence on its own. The question has to describe
 * something visible or refer to the pictures.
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
/** Strong visual nouns, or an interaction with a visible target. Avoid bare "open", "show", "view" and "card". */
const SCREEN = /\b(?:layouts?|screenshots?|mock-?ups?|wireframes?|sidebars?|toolbars?|footers?|popovers?|tooltips?|banners?|icons?|buttons?|badges?|avatars?|modals?|dialogs?|drawers?|tabs?|menus?|bottom sheets?|dashboards?|thumbnails?|animations?|swatches?|colou?rs?|fonts?|spacing|typography|alignment|dark mode|light mode|status dots?|trend charts?)\b/i;
const INTERACTION = /\b(?:taps?|tapping|clicks?|clicking|press(?:es|ing)?|swip(?:e|ing)|hover(?:s|ing)?|drag(?:s|ging)?|scroll(?:s|ing)?|opens?|closes?|expand|collapse|slide|fade|dismiss|where|appear|display|show|hide|position|beside|above|below|on the (?:left|right))\b/i;
const TARGET = /\b(?:screens?|pages?|header|cards?|windows?|panels?|rows?|list|grid|links?|panes?|filters?|controls?|field|sheet|preview|composer|search bar|navigation|mobile|desktop|phone|ui)\b/i;
const LOOK = /\b(?:look(?:s)? (?:better|right|good|like|best)|which (?:look|design|style)|how should [^?]* look|on[- ]screen)\b/i;
// Exclude the subject of the decision, even if it names the affected screen.
const OTHER_DECISIONS = [
  /\b(?:costs?|budget|prices?|pricing|pay|spend|charge|fees?|money|dollars?|subscription|how much)\b/i,
  /\b(?:names?|naming|rename|called|what should we call|wording|copy|spell|translate|words?|say)\b/i,
  /\b(?:code|class|function|variable|component|api|database|schema|implementation|refactor|package|library|tests?)\b/i,
  /\b(?:plans?|roadmap|milestone|sprint|schedule|prioriti[sz]e|deadline|estimate|merge|deploy|pull request|pr)\b/i,
];
const NONVISUAL_OPTIONS = /[$€£]\s*\d|\b(?:api|backend|background job|database|library|refactor|merge|pr|deploy|sprint|budget|per month)\b/i;
const NO_CURRENT = /(?:^\s*Before:\s*none\s*$|\b(?:nothing (?:there|exists) yet|no (?:current|existing) (?:screen|page|design)|brand[- ]new (?:screen|page)|from scratch|doesn['’]t exist yet)\b)/im;
const PLAIN = /^(?:(?:neither|none|skip)\b|(?:yes|no|both|either|not (?:now|yet)|later|something else|change something first|cancel|other|go ahead|start over)$)/i;
const TODAY = /\b(?:today|current(?:ly)?|as is|as it is|unchanged|keep as is)\b/i;
const PICTURE = /!\[[^\]\n]*\]\([^)]+\)|<img\b[^>]*>/i;

export interface QuestionPointsOut {
  question: string;
  words: string;
  outside: number;
  today: boolean;
  choices: string[];
}

/** matched: choices already matched to individual pictures outside the block by inbox-picture-choices.ts. */
export function questionsPointingOut(body: string, matched: readonly string[] = []): QuestionPointsOut[] {
  try {
    if (typeof body !== "string" || !body.includes(":::question")) return [];
    const blocks = new Map(findQuestionBlocks(body, { frontmatter: false }).map((b) => [b.key, b.text]));
    const out: QuestionPointsOut[] = [];
    for (const q of parseInboxQuestionBlocks(body)) {
      const prompt = blankCode(q.prompt).trim();
      const { choices, context, shows, looks } = q.parsed;
      const text = blankCode(blocks.get(q.key) ?? "");
      if (!text) continue;
      const intent = [prompt, ...choices.map(c => blankCode(c.label))].join(" ");
      if (OTHER_DECISIONS.some(pattern => pattern.test(prompt)) || NONVISUAL_OPTIONS.test(intent)) continue;
      const pointer = DEICTIC_PROMPT_RE.test(prompt) ? prompt : POINTS_RE.exec(text)?.[0];
      const contextText = blankCode(context ?? "");
      const screen = matched.includes(q.key) || choices.some(c => c.image) || SCREEN.test(intent) || LOOK.test(intent) ||
        /\b(?:pictures?|images?|drawings?|designs?) (?:above|below)\b/i.test(text) ||
        (TARGET.test(intent) && INTERACTION.test(intent)) ||
        (INTERACTION.test(intent) && TARGET.test(contextText) && INTERACTION.test(contextText));
      if (!screen && !pointer) continue;

      // A complete comparison already shows the change. Plain yes/no and "both" need no mock of their own.
      if (/^\s*After:\s*!\[/im.test(contextText) && /^\s*Before:\s*(?:none|!\[)/im.test(contextText)) continue;
      const hasContext = shows?.kind === "image" || looks?.some(item => item.kind === "image") ||
        PICTURE.test(contextText) || PICTURE.test(prompt) ||
        choices.some(c => c.image && TODAY.test([c.label, c.image.alt, c.description].join(" ")));
      const today = !hasContext && !NO_CURRENT.test(text);
      const missing = choices
        .filter(c => !c.image && !PLAIN.test(c.label.trim()) && !TODAY.test(c.label))
        .map(c => c.label);
      if (!today && !missing.length) continue;
      const outside = questionAround(body, q.key).length;
      if (!screen && !outside) continue;
      const words = (pointer || q.prompt).replace(/\s+/g, " ").trim();
      out.push({ question: q.key, words: words.length > 60 ? words.slice(0, 59) + "…" : words, outside, today, choices: missing });
    }
    return out;
  } catch {
    return [];
  }
}

export function questionsPointingOutText(messageId: string, list: readonly QuestionPointsOut[]): string {
  return list.map(({ question, words, outside, today, choices }) => {
    const where = outside ? " Pictures or previews sit outside this question." : "";
    const current = today ? " Add `Shows: ![Today](path)`. Nothing there yet? Leave Today out." : "";
    const options = choices.length ? ` Add a screenshot or mock for ${choices.map(label => JSON.stringify(label)).join(", ")} as \`- [ ] Label — ![Result](path) what changes\`.` : "";
    return ` "${words}" — the card may appear alone.${where}${current}${options} Resend with reply_to "${messageId}" and supersedes ["${messageId}/${question}"].`;
  }).join("");
}
