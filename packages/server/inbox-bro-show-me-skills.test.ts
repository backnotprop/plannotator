import { expect, test } from "bun:test";
import { BRO_SKILL, composeInboxSkillsBlock, inboxBuiltinSkillContent, SHOW_ME_SKILL } from "@plannotator/core/inbox-skills-compose";
import { INBOX_BUILTIN_SKILL_ROOT } from "@plannotator/core/inbox-review";
import { INBOX_REPLY_SKILL_AUDIENCE, splitInboxSkillsBlock } from "@plannotator/core/skill-reference-block";
import type { SkillCatalogEntry } from "@plannotator/core/skill-references-render";
import { inboxSkillCatalog, inboxSkillEntries } from "./inbox-skills";
import { inboxSkillFile } from "./inbox-skill-file";

type Row = { name: string; root: string; humanOnly?: boolean; description?: string };
const rows = async (response: Response) => ((await response.json()) as { skills: Row[] }).skills;
const none = () => [];

test("the / list offers /bro and /show-me with every switch off, as built-ins the window pastes", async () => {
  const all = await rows(inboxSkillCatalog(false, none, false));
  expect(all.filter((s) => s.name === "bro" || s.name === "show-me")).toEqual([
    { name: "bro", root: INBOX_BUILTIN_SKILL_ROOT, description: BRO_SKILL.description, humanOnly: true },
    { name: "show-me", root: INBOX_BUILTIN_SKILL_ROOT, description: SHOW_ME_SKILL.description, humanOnly: true },
  ]);
});

test("a skill of the person's own named bro wins over the built-in", async () => {
  const mine = await rows(inboxSkillCatalog(false, () => [{ name: "bro", root: "/x", description: "mine" }] as never, false));
  expect(mine.filter((s) => s.name === "bro")).toEqual([{ name: "bro", root: "/x", description: "mine" } as Row]);
  // The other built-in stays.
  expect(mine.some((s) => s.name === "show-me" && s.root === INBOX_BUILTIN_SKILL_ROOT)).toBe(true);
});

test("a reply naming /bro or /show-me carries the skill's whole text between its markers", () => {
  for (const skill of [BRO_SKILL, SHOW_ME_SKILL]) {
    const ref: SkillCatalogEntry = { name: skill.name, root: INBOX_BUILTIN_SKILL_ROOT, humanOnly: true, description: skill.description };
    const content = inboxBuiltinSkillContent(ref, true);
    expect(content?.content).toBe(skill.body);
    const block = composeInboxSkillsBlock([ref], new Map([[ref.name, content!]]), INBOX_REPLY_SKILL_AUDIENCE);
    const begin = `--- BEGIN SKILL INSTRUCTIONS: ${skill.name} ---\n`;
    const end = `\n--- END SKILL INSTRUCTIONS: ${skill.name} ---`;
    expect(block).toEndWith(end);
    expect(block.slice(block.indexOf(begin) + begin.length, -end.length).trim()).toEndWith(skill.body.trim());
    // The thread folds it under the person's words as a skills block that includes this skill.
    expect(splitInboxSkillsBlock(`Please. /${skill.name}\n\n${block}`)?.skills).toEqual([expect.objectContaining({ name: skill.name, included: true })]);
  }
});

test("the window opens /bro and /show-me as Plannotator skills, from the built-in text", () => {
  const catalog = inboxSkillEntries({}, none);
  expect(inboxSkillFile("bro", catalog, true)).toEqual({ found: true, name: "bro", source: "plannotator", root: INBOX_BUILTIN_SKILL_ROOT, text: BRO_SKILL.body });
  expect(inboxSkillFile("show-me", catalog, true)).toEqual({ found: true, name: "show-me", source: "plannotator", root: INBOX_BUILTIN_SKILL_ROOT, text: SHOW_ME_SKILL.body });
});
