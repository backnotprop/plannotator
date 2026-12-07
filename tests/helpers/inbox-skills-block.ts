/**
 * A skills block as the window composes it at a Send (`composeInboxSkillsBlock`, the reply audience): one human-only
 * skill, `readback`, whose SKILL.md is pasted whole. Made-up content, for tests of where the block goes and where it
 * must not show.
 */
import { composeInboxSkillsBlock } from '../../packages/core/inbox-skills-compose';
import { INBOX_REPLY_SKILL_AUDIENCE } from '../../packages/core/skill-reference-block';

type Entry = Parameters<typeof composeInboxSkillsBlock>[0][number];
type Content = Parameters<typeof composeInboxSkillsBlock>[1] extends ReadonlyMap<string, infer C> ? C : never;

const READBACK: Entry = { name: 'readback', root: 'claude' as Entry['root'], humanOnly: true, description: 'Read a plan back before acting on it.' };
const SKILL_MD = '# Readback\n\nRead the plan back to me line by line.\nWait for my yes before you change anything.';

export const SKILLS_BLOCK = composeInboxSkillsBlock([READBACK], new Map([['readback', { content: SKILL_MD, truncated: false, dir: '', path: '' } as Content]]), INBOX_REPLY_SKILL_AUDIENCE);

/** The skill's own words: shown nowhere in the person's message (folded behind the skills line). */
export const SKILL_TEXT = 'Read the plan back to me line by line.';
