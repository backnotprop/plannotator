import { describe, expect, test } from 'bun:test';
import type { SkillCatalogEntry } from '../../../utils/skillReferences';
import { inboxSkillFilter } from './skillFilter';

const entry = (name: string, root: SkillCatalogEntry['root'], roots?: SkillCatalogEntry['roots']): SkillCatalogEntry => ({
  name,
  root,
  humanOnly: false,
  ...(roots ? { roots } : {}),
});

const CATALOG = [
  entry('picture-it', 'plannotator'),
  entry('claude-only', 'claude'),
  entry('codex-only', 'codex'),
  entry('agents', 'universal'),
  entry('pi-own', 'pi'),
  entry('both', 'claude', ['claude', 'universal']),
];
const offered = (hosts?: readonly (string | null)[]) => CATALOG.filter(inboxSkillFilter(false, false, hosts)).map((s) => s.name);

// #6770: naming a skill the thread's agent cannot load asks it for a skill it does not have.
describe('inboxSkillFilter by the thread agents\' hosts', () => {
  test('a Pi thread offers only what Pi loads, Plannotator\'s own skills, and a skill also in ~/.agents/skills', () => {
    expect(offered(['pi'])).toEqual(['picture-it', 'agents', 'pi-own', 'both']);
  });

  test('a Claude Code thread does not offer ~/.agents/skills or Pi\'s folder', () => {
    expect(offered(['claude-code'])).toEqual(['picture-it', 'claude-only', 'both']);
  });

  test('agents from two harnesses in one thread: what either loads', () => {
    expect(offered(['pi', 'codex'])).toEqual(['picture-it', 'codex-only', 'agents', 'pi-own', 'both']);
  });

  test('no agent yet, a host whose folders are unknown, or an agent that never named its host: every skill', () => {
    const all = CATALOG.map((s) => s.name);
    expect(offered()).toEqual(all);
    expect(offered(['cursor'])).toEqual(all);
    expect(offered(['pi', null])).toEqual(all);
  });
});
