/**
 * send_message's picture hints for questions about a screen (the person, 2026-12-16: "I can't answer a question
 * without the context").
 *
 * What regresses if this fails: a question about a screen with nothing to look at passes in silence again; or a
 * correct card is flagged and its agent resends it (a false alarm costs more than a miss); or the resend loses a
 * pick; or a question about a look gets the "do it yourself" note.
 */
import { expect, test } from "bun:test";
import { questionsAboutLooks, questionsWithoutPictures, questionsWithoutPicturesText } from "./inbox-question-pictures";

const SHOTS = "![New message](/shots/1-new.png)\n\n![The chat](/shots/2-chat.png)\n\n";

const pick = (prompt: string, lines: string[] = [], choices = ["- [ ] Top", "- [ ] Bottom"], kind = "question") =>
  [`:::${kind}`, prompt, "", ...lines, ...(lines.length ? [""] : []), ...choices, ":::"].join("\n");
const missing = (body: string) => questionsWithoutPictures(body).map((q) => q.choices);
const WHERE = "Where should the Export button go?";
const A = "- [ ] Top — ![Top](a.png) beside the title";
const B = "- [ ] Bottom — ![Bottom](b.png) under the rows";

test("a question that can only be about a screen, with nothing to look at, gets the hint", () => {
  for (const prompt of [
    WHERE,
    "How should a closed group's header look?",
    "What should happen when you tap a row?",
    "When you click a thread in the list, what should happen?",
    "What should a click on a name do?",
    "Which layout should the Rows page use?",
    "What should an empty thread page show?",
  ]) expect([prompt, missing(pick(prompt))]).toEqual([prompt, [[]]]);
  expect(missing(pick(WHERE, [], [], "question-text"))).toEqual([[]]);
  // A thread or a PR linked in the block shows no screen.
  expect(missing(pick(WHERE, ["You asked for it in [your message](#thread=msg_1&msg=msg_1), built in [#12](https://github.com/o/r/pull/12)."]))).toEqual([[]]);
});

test("quiet: whatever the card accepts as something to look at", () => {
  for (const lines of [
    ["Shows: ![Today](today.png)"],
    ["Shows: [The mock](mock.html) click the button"],
    ["Prototype: mock.html"],
    ["```html", "<button>Export</button>", "```"],
    ["```svg", "<svg></svg>", "```"],
    ["Where: The report's top bar.", "Before: none", "After: ![With the button](a.png)"],
    ["The options are in [the mock](mock.html)."],
    ['<img src="today.png">'],
  ]) expect([lines[0], missing(pick(WHERE, lines))]).toEqual([lines[0], []]);
  expect(missing(pick(WHERE, [], ["- [ ] Top", "    Prototype: top.html", "- [ ] Bottom", "    Prototype: bottom.html"]))).toEqual([]);
});

test("quiet: pictures on the choices are never asked for today's view, a new control included", () => {
  expect(missing(pick(WHERE, [], [A, B]))).toEqual([]);
  expect(missing(pick("Where should the new Share button go?", ["There is no way to share a report."], [A, B]))).toEqual([]);
});

test("quiet: a screen word in a question about something else", () => {
  for (const prompt of [
    "Should the Export button include deleted projects?",
    "Where should the button's code live?",
    "Where should the new front page go, besides example.com/teams?",
    "How should the page look up a user?",
    "Which icon library should we use?",
    "Which database layout should we use?",
    "What should we call this button?",
    "Where should the edit that loses a sync conflict go?",
    "Merge the menu PR?",
    "Should we pay for this dashboard?",
    // A document's pages and links are not a screen's.
    "What should the onboarding doc's second page show?",
    "What should the release notes' first link show?",
    "How should the report's first page look?",
    "What should the link show when it is shared?",
  ]) {
    expect([prompt, missing(pick(prompt))]).toEqual([prompt, []]);
    expect([prompt, missing(SHOTS + pick(prompt))]).toEqual([prompt, []]);
  }
  expect(missing("```md\n" + pick(WHERE) + "\n```")).toEqual([]);
});

test("a gap in a row of picture choices is named in any language; the plain first and last choices and pick-several are left alone", () => {
  const C = "- [ ] Links — ![Links](c.png)";
  expect(missing(pick("Wohin mit dem Export-Knopf?", [], [A, "- [ ] Mitte", C]))).toEqual([["Mitte"]]);
  expect(missing(pick("Wohin mit dem Export-Knopf?", [], ["- [ ] Wie heute", A, C, "- [ ] Keine davon"]))).toEqual([]);
  expect(missing(pick(WHERE, [], [A, "- [ ] Middle", "    Prototype: middle.html", B]))).toEqual([]);
  expect(missing(pick("Which of these should we fix?", [], [A, "- [ ] The slow search", B], "question-multi"))).toEqual([]);
  // Without pictures, a question in another language gets no hint: the words are read in English only.
  expect(missing(pick("Wohin mit dem Export-Knopf?"))).toEqual([]);
});

test("the hint resends only if pictures are added, naming the question at the revision it was sent at", () => {
  const [q] = questionsWithoutPictures(pick(WHERE));
  const text = questionsWithoutPicturesText("msg_1", [q!]);
  expect(text).toContain("If you add pictures (");
  // Looks are picture choices; Where/Before/After never beside several choices (the person, 2026-12-16: "extremely confusing").
  expect(text).toContain("one per choice, `- [ ] A · Label — ![Label](path) what changes`, and today at most once");
  expect(text).toContain("`Where:` / `Before:` / `After:` only for one small yes-or-no change");
  // Named at the revision it was sent at: once the person picks or answers, the server refuses the resend.
  expect(text).toContain(`resend with reply_to "msg_1" and supersedes ["msg_1/${q!.question}@0"]`);
  expect(text).toContain("if the person has picked or answered by then, that is refused and nothing is lost: send the pictures as a reply instead");
  const [gap] = questionsWithoutPictures(pick(WHERE, [], [A, "- [ ] Middle", B]));
  expect(questionsWithoutPicturesText("msg_1", [gap!])).toContain(`If you add it, resend with reply_to "msg_1" and supersedes ["msg_1/${gap!.question}@0"]`);
  expect(questionsWithoutPicturesText("msg_1", [])).toBe("");
});

test("a question about how something looks is known as one, even when the screen hint misses it", () => {
  const keys = (body: string) => questionsAboutLooks(body).length;
  for (const prompt of [
    "How should delayed voyages look on the Voyages page?",
    "Which colour for the warning state?",
    "Compact or roomy spacing for the list?",
    WHERE,
  ]) expect([prompt, keys(pick(prompt))]).toEqual([prompt, 1]);
  // Pictures in the block or on a choice make it one, in any language.
  expect(keys(pick("Welche?", [], [A, B]))).toBe(1);
  expect(keys(pick("Passt das?", ["Shows: ![Heute](today.png)"]))).toBe(1);
  for (const prompt of ["Should I retry the flaky test?", "Should I look into the slow build first?", "Which branch should the fix go to?"])
    expect([prompt, keys(pick(prompt))]).toEqual([prompt, 0]);
});
