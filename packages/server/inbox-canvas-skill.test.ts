/**
 * `/canvas` in the Inbox's skill catalog (inbox-canvas.md, "/canvas"): listed with every switch off, after
 * `/picture-it`, as a built-in the window pastes (the window offers it only on a thread whose canvas is available,
 * packages/inbox/canvas/canvasSkill.test.tsx). Its text names the thread, so with no thread there is none: the skill
 * file route answers not found rather than a text with no thread in it, and the window shows the message's copy.
 *
 * What regresses: `/canvas` missing from the list (nothing to offer), a person's own `canvas` losing to it, or a text
 * with no thread id reaching the person or an agent.
 */
import { expect, test } from "bun:test";
import { CANVAS_SKILL, canvasSkill } from "@plannotator/core/inbox-skills-compose";
import { INBOX_BUILTIN_SKILL_ROOT } from "@plannotator/core/inbox-review";
import { inboxSkillCatalog, inboxSkillEntries } from "./inbox-skills";
import { inboxSkillFile } from "./inbox-skill-file";

type Row = { name: string; root: string; humanOnly?: boolean; description?: string };
const rows = async (response: Response) => ((await response.json()) as { skills: Row[] }).skills;
const none = () => [];

test("the / list offers /canvas with every switch off, right after /picture-it, as a built-in", async () => {
  expect((await rows(inboxSkillCatalog(false, none, false))).map((s) => s.name)).toEqual(["picture-it", "canvas", "diagram", "bro", "show-me"]);
  expect((await rows(inboxSkillCatalog(true, none, true))).slice(0, 2)).toEqual([
    { name: "picture-it", root: INBOX_BUILTIN_SKILL_ROOT, description: expect.any(String), humanOnly: true },
    { name: "canvas", root: INBOX_BUILTIN_SKILL_ROOT, description: CANVAS_SKILL.description, humanOnly: true },
  ]);
});

test("a skill of the person's own named canvas wins over the built-in", async () => {
  const mine = await rows(inboxSkillCatalog(false, () => [{ name: "canvas", root: "/x", description: "mine" }] as never, false));
  expect(mine.filter((s) => s.name === "canvas")).toEqual([{ name: "canvas", root: "/x", description: "mine" } as Row]);
});

test("with no thread there is no text: the skill file is not found, and no text without a thread id exists", () => {
  expect(canvasSkill("canvas", undefined)).toBeUndefined();
  expect(canvasSkill("canvas", "")).toBeUndefined();
  expect(inboxSkillFile("canvas", inboxSkillEntries({ codeReview: false, routines: false }, none), true)).toEqual({ found: false });
});
