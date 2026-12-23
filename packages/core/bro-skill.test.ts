/**
 * The built-in `/bro` skill is the maintainer's own skill, byte for byte: an edit to it, even a space, is a change to
 * their words and needs their approval. Pinned so nobody edits it by accident.
 */
import { expect, test } from "bun:test";
import { BRO_SKILL, broSkill } from "./bro-skill";

const APPROVED =
  "Restate your last message. Stop using jargon and speak coherently. State it more simply and concisely, like one human talking to another.";

test("the /bro skill is the maintainer's text, byte for byte", () => {
  expect(BRO_SKILL.body).toBe(APPROVED);
  expect(broSkill("bro")?.body).toBe(APPROVED);
  expect(broSkill("show-me")).toBeUndefined();
});
