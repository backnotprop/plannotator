/**
 * The send tells an agent when its question points at pictures outside its block (the person, 2026-12-16).
 *
 * What regresses if this fails: the real cases pass in silence again, or a plain question under a report's pictures
 * is told to carry them (the owner, 2026-11-11: "not every question needs pictures").
 */
import { expect, test } from "bun:test";
import { parseInboxQuestionBlocks } from "@plannotator/core/inbox-questions";
import { questionsPointingOut } from "./inbox-question-points-out";

const ask = (prompt: string, context = "", extra = "") =>
  [":::question", prompt, "", ...(context ? [context, ""] : []), "- [ ] Yes", "- [ ] Change something first", ...(extra ? ["", extra] : []), ":::"].join("\n");
const SHOTS = "![New message](/shots/1-new.png)\n\n![The chat](/shots/2-chat.png)\n\n";

const words = (body: string, skip?: string[]) => questionsPointingOut(body, skip).map((p) => p.words);

test("the real cases: a question that points at what stands above or below it", () => {
  expect(words(SHOTS + ask("Is this how a coordinator should start?", "A yes means I finish it like these pictures, on the phone too."))).toEqual(["Is this how a coordinator should start?"]);
  expect(words(SHOTS + ask("Build the new start?", "A yes means I finish it like these pictures."))).toEqual(["like these pictures"]);
  expect(words(SHOTS + ask("Ship the steps panel?", "The panel opens as shown above."))).toEqual(["shown above"]);
  expect(words(ask("Keep the new card?", "It reads as in the second screenshot.") + "\n\n" + SHOTS)).toEqual(["as in the second screenshot"]);
  // A film or a page is a thing to look at too.
  expect(words("The film: [checklist](checklist-review.mp4)\n\n" + ask("Does this look the same to you?"))).toEqual(["Does this look the same to you?"]);
  expect(words("[Click through it](First-message.html)\n\n" + ask("Finish it like this?"))).toEqual(["like this"]);
});

test("quiet: nothing outside, pictures in the block, no pointing words, or another advice covers it", () => {
  expect(words(ask("Is this how a coordinator should start?"))).toEqual([]);
  expect(words(SHOTS + ask("Merge the steps change?", "It is tested on the phone and the computer."))).toEqual([]);
  expect(words(SHOTS + ask("Which folder should exports go to?", "The above folder stays."))).toEqual([]);
  expect(words(SHOTS + ask("Is this the card you want?", "", "Shows: ![The card](/shots/card.png)"))).toEqual([]);
  // Code is not words.
  expect(words(SHOTS + ask("Rename the helper?", "`like these pictures` is the old name."))).toEqual([]);
  const body = SHOTS + ask("Is this right?");
  expect(words(body, [parseInboxQuestionBlocks(body)[0]!.key])).toEqual([]);
});
