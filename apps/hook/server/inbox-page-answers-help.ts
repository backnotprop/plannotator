/**
 * `plannotator inbox --help`, while the experimental `views` switch is on: how an agent makes an `html` page whose
 * button answers its own open question (core frame-guard.ts, server inbox-artifact-answers.ts). Off, the guide says
 * nothing of it, so no other agent carries these words.
 */
import { INBOX_ATTACHMENTS_PICTURES_LINE } from "@plannotator/shared/inbox/connection";

export const INBOX_PAGE_ANSWERS_HELP_SECTION: readonly string[] = [
  "## Pages that answer your question",
  "",
  "A button in an `html` block can answer your open question in the same thread: one press sends you the person's answer, as their card's Send would (on the question's own card, pressing a choice, picture or not, only picks it; their Send sends it). Ask the question in a `:::question` block first (in the same message, or an earlier one of yours in the thread); the page only answers it.",
  "",
  "```html",
  `<button data-pn-answers='{"question":"Which picture goes on the harbor page?","pick":"Harbor at dawn"}'>Use this one</button>`,
  "```",
  "",
  "- `data-pn-answers` is JSON in a single-quoted attribute. `question` is the question's words as you wrote them. `pick` is one choice's label as you wrote it, a list of labels for `:::question-multi`, or the person's words for `:::question-text`. `note` (optional) is a note beside the pick, as the card's Add note. One button answers one question.",
  "- An apostrophe inside it is written `&#39;` (`\"pick\":\"Ada&#39;s draft\"`); a bare `'` ends the attribute and the press answers nothing. From script, `button.setAttribute('data-pn-answers', JSON.stringify({ question, pick }))` needs no escaping.",
  "- The answer must be on the button before the person presses it. When the page has choices or a text field, keep the Send button's `data-pn-answers` current as they change, never in its own click handler. A choice and a note in one press:",
  "",
  "```html",
  `<label><input type="radio" name="r" value="Canary first" checked> Canary first</label> <label><input type="radio" name="r" value="All at once"> All at once</label>`,
  `<textarea id="note"></textarea> <button id="send">Send</button>`,
  "<script>",
  "const sync = () => document.getElementById('send').setAttribute('data-pn-answers', JSON.stringify({ question: 'Which rollout for v2?', pick: document.querySelector('[name=r]:checked').value, note: document.getElementById('note').value }));",
  "sync(); addEventListener('change', sync); addEventListener('input', sync);",
  "</script>",
  "```",
  "",
  "- Pictures for a page go in `attachments`, and the page draws them by file name: `<img src=\"harbor-01.png\">`. They need no `![]()` in the body.",
  "- A press that cannot answer (already answered, a pick that is not a choice) still reaches you as a click in your page, with the reason.",
  "- An `id:` line under `:::question` is only a label: it is never the question's key. `question` here takes the question's words; `supersedes` and `Replaces:` take `<message id>/<key>`, with the `q-…` key read_thread gives.",
];

/** The `html` page's own picture source, named where the general rules say pictures go (send_message, `views` on). */
const PAGE_PICTURES = "Pictures an `html` block draws are the exception: attach them to the same message and use their file name (see Pages that answer your question).";

/** send_message's guide lines with the page-pictures exception where the picture rules stand. */
export function withPagePictures(lines: readonly string[]): string[] {
  return lines.map((line) =>
    line.startsWith("- Pictures: ")
      ? `${line} ${PAGE_PICTURES}`
      : line
          .replace(INBOX_ATTACHMENTS_PICTURES_LINE, `${INBOX_ATTACHMENTS_PICTURES_LINE} ${PAGE_PICTURES}`)
          .replace("(give images as https or data: URLs)", "(give images as https or data: URLs, or attach them to the same message and use their file name)"),
  );
}
