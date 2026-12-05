/**
 * The built-in `/show-me` skill is the maintainer's own skill, byte for byte (its SKILL.md after the front matter):
 * an edit to it, even a space, is a change to their words and needs their approval. Pinned by its SHA-256 so nobody
 * edits it by accident; an approved edit updates the hash here in the same change.
 */
import { createHash } from "node:crypto";
import { expect, test } from "bun:test";
import { SHOW_ME_SKILL, showMeSkill } from "./show-me-skill";

const APPROVED_SHA256 = "56419a7c9342221f9840ea11b63b51ad16c39ce2377cb5646b6093fc060384b2";

test("the /show-me skill is the maintainer's text, byte for byte", () => {
  expect(createHash("sha256").update(SHOW_ME_SKILL.body).digest("hex")).toBe(APPROVED_SHA256);
  expect(SHOW_ME_SKILL.body.startsWith("Help the user understand the current topic of conversation visually.")).toBe(true);
  expect(showMeSkill("show-me")?.body).toBe(SHOW_ME_SKILL.body);
  expect(showMeSkill("bro")).toBeUndefined();
});
