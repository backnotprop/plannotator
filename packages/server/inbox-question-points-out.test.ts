/**
 * The send tells an agent when its question points at pictures outside its block (the person, 2026-12-16).
 *
 * What regresses if this fails: the real cases pass in silence again, or a plain question under a report's pictures
 * is told to carry them (the owner, 2026-11-11: "not every question needs pictures").
 */
import { expect, test } from "bun:test";
import { questionsPointingOut } from "./inbox-question-points-out";

const ask = (prompt: string, context = "", extra = "") =>
  [":::question", prompt, "", ...(context ? [context, ""] : []), "- [ ] Yes", "- [ ] Change something first", ...(extra ? ["", extra] : []), ":::"].join("\n");
const SHOTS = "![New message](/shots/1-new.png)\n\n![The chat](/shots/2-chat.png)\n\n";

const words = (body: string) => questionsPointingOut(body).map((p) => p.words);

test("the real cases: a question that points at what stands above or below it", () => {
  expect(words(SHOTS + ask("Is this how a coordinator should start?", "A yes means I finish it like these pictures, on the phone too."))).toEqual(["Is this how a coordinator should start?"]);
  expect(words(SHOTS + ask("Build the new start?", "A yes means I finish it like these pictures."))).toEqual(["like these pictures"]);
  expect(words(SHOTS + ask("Ship the steps panel?", "The panel opens as shown above."))).toEqual(["shown above"]);
  expect(words(ask("Keep the new card?", "It reads as in the second screenshot.") + "\n\n" + SHOTS)).toEqual(["as in the second screenshot"]);
  // A film or a page is a thing to look at too.
  expect(words("The film: [checklist](checklist-review.mp4)\n\n" + ask("Does this look the same to you?"))).toEqual(["Does this look the same to you?"]);
  expect(words("[Click through it](First-message.html)\n\n" + ask("Finish it like this?"))).toEqual(["like this"]);
});

test("quiet: no visual evidence or the card is self-contained", () => {
  expect(words(ask("Is this how a coordinator should start?"))).toEqual([]);
  expect(words(SHOTS + ask("Merge the steps change?", "It is tested on the phone and the computer."))).toEqual([]);
  expect(words(SHOTS + ask("Which folder should exports go to?", "The above folder stays."))).toEqual([]);
  expect(words(SHOTS + ask("Is this the card you want?", "", "Shows: ![The card](/shots/card.png)"))).toEqual([]);
  // Code is not words.
  expect(words(SHOTS + ask("Rename the helper?", "`like these pictures` is the old name."))).toEqual([]);
});

const pick = (prompt: string, context = "", left = "Above", right = "Below") =>
  [":::question", prompt, "", context, "", "- [ ] " + left, "- [ ] " + right, ":::"].join("\n");

test("a missing current view and the specific unpictured choices, independently per card", () => {
  const prompt = "Where should the Export button go?";
  const today = "Shows: ![Today](today.png)";
  const top = "Above — ![Top](a.png)";
  const bottom = "Below — ![Bottom](b.png)";
  const body = [
    pick(prompt), pick(prompt, today, top), pick(prompt, "", top, bottom),
    pick(prompt, today, top, bottom), pick(prompt, "Before: none", top, bottom),
    pick(prompt, today, top, "Neither"), pick(prompt, "Brand-new screen", top, "Both"),
    pick(prompt, "Where: Menu\nBefore: ![Current](a.png)\nAfter: ![Preview](b.png)"),
  ].join("\n\n");
  expect(questionsPointingOut(body)).toMatchObject([
    { today: true, choices: ["Above", "Below"] },
    { today: false, choices: ["Below"] },
    { today: true, choices: [] },
  ]);
});

test("a pointer without its image, an interaction, and a free-text prompt need context too", () => {
  expect(words(ask("Which of the pictures above do you prefer?"))).toHaveLength(1);
  expect(words(pick("After tapping a row, should details slide up or open on a full page?"))).toHaveLength(1);
  expect(words(":::question-text\nWhere should the sidebar open?\n\n`![sample](fake.png)`\n:::")).toHaveLength(1);
  expect(words("```md\n" + pick("Where should the button go?") + "\n```")).toEqual([]);
});

test("money, names, code and plans stay quiet even with nearby screenshots and UI vocabulary", () => {
  const controls = [
    "Should we pay for this dashboard?", "Is this icon pack worth $40?", "What should we charge for dark mode?", "How much for the sidebar?",
    "What should we call this button?", "Rename the menu?", "Which name for the dashboard?", "What should the dialog say?",
    "Which component renders this toolbar?", "Should we refactor the sidebar?", "Is this the right API for a modal?", "What is the HTTP header?",
    "Which sprint should include the dashboard?", "Is this the plan for the sidebar?", "Do we merge the button PR?", "Should we schedule the menu work?",
  ];
  expect(words(pick("Which approach for the dashboard export?", "", "Streaming API", "Background job"))).toEqual([]);
  for (const prompt of controls) {
    expect(words(ask(prompt))).toEqual([]);
    expect(words(SHOTS + ask(prompt))).toEqual([]);
  }
});
