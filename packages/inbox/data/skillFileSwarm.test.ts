/**
 * `/swarm` has two texts under one name: the skill's, and Make this a swarm's (packages/core/swarm-skill.ts). Opening
 * the skill from a message shows the text that message carried, the one its agents read. The failure this guards: the
 * person opens "swarm" on Make this a swarm's message and reads the plan step its agents were never asked for.
 */
import { expect, test } from 'bun:test';
import { INBOX_BUILTIN_SKILL_ROOT } from '@plannotator/core/inbox-review';
import { composeInboxSkillsBlock } from '@plannotator/core/inbox-skills-compose';
import { INBOX_MESSAGE_SKILL_AUDIENCE } from '@plannotator/core/skill-reference-block';
import type { SkillCatalogEntry } from '@plannotator/core/skill-references-render';
import { SWARM_CONVERT_BODY, SWARM_SKILL } from '@plannotator/core/swarm-skill';
import { readSkillFile } from './skillFile';

const REF = { name: SWARM_SKILL.name, root: INBOX_BUILTIN_SKILL_ROOT, humanOnly: true } as SkillCatalogEntry;
const bodyWith = (text: string) => `/swarm\n\n${composeInboxSkillsBlock([REF], new Map([[SWARM_SKILL.name, { content: text, truncated: false, dir: '', path: '' }]]), INBOX_MESSAGE_SKILL_AUDIENCE)}`;

test("a message's swarm skill opens as the text that message carried", async () => {
  const converted = await readSkillFile('swarm', { thread: null, message: { body: bodyWith(SWARM_CONVERT_BODY) } });
  expect(converted).toMatchObject({ found: true, name: 'swarm', text: SWARM_CONVERT_BODY, sent: true });
  const started = await readSkillFile('swarm', { thread: null, message: { body: bodyWith(SWARM_SKILL.body) } });
  expect(started).toMatchObject({ found: true, text: SWARM_SKILL.body });
  // The skill's own text is the skill's, not a text only that message carried.
  expect((started as { sent?: true }).sent).toBeUndefined();
});
