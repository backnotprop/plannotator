/**
 * The skill list's project part (#3112). The failures this catches: a linked machine's thread offering this
 * computer's project skills (or none) instead of the ones on the machine its agent runs on; an older linked Inbox,
 * whose answer has no `project_skills`, changing the list; a project skill pushing out the person's own of that name.
 */
import { afterEach, expect, test } from 'bun:test';
import { rememberMachine, resetMachineRoutes } from '../inboxUrl';
import { fetchScopedSkillCatalog, setSkillScope, withProjectSkills } from './skillScope';
import { inboxSkillsBlock, INBOX_MESSAGE_SKILL_AUDIENCE, INBOX_REPLY_SKILL_AUDIENCE } from '../skills';
import { composeSkillSources } from '../compose/composeSkills';

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
  setSkillScope(null);
  resetMachineRoutes();
});

const MACHINE = 'ibx_01JA0000000000000000000000';
const own = [{ name: 'deploy-notes', root: 'claude' as const, humanOnly: false }];

function answering(body: unknown): string[] {
  const asked: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    asked.push(String(input));
    return Response.json(body);
  }) as typeof fetch;
  return asked;
}

test("a linked machine's thread: its project skills come from that machine, after the person's own", async () => {
  rememberMachine(['msg_far'], MACHINE);
  setSkillScope('msg_far');
  const asked = answering({ project_skills: [{ name: 'deploy-notes', root: 'universal' }, { name: 'ship-it', root: 'universal', dir: '/far/repo/.agents/skills/ship-it' }] });
  expect((await withProjectSkills(own)).map((s) => s.name)).toEqual(['deploy-notes', 'ship-it']);
  expect(asked).toEqual([`/api/inbox/m/${MACHINE}/skills?thread=msg_far`]);
});

test('an older linked Inbox answers without project skills: the list is what it was', async () => {
  rememberMachine(['msg_old'], MACHINE);
  setSkillScope('msg_old');
  answering({ skills: [{ name: 'its-own-global', root: 'claude' }] });
  expect(await withProjectSkills(own)).toEqual(own);
});

test('fetchScopedSkillCatalog: local thread makes one /skills?thread= request (never double-fetches /skills)', async () => {
  setSkillScope('msg_here');
  let ownCalls = 0;
  const asked = answering({
    skills: own,
    project_skills: [{ name: 'deploy-notes', root: 'universal' }, { name: 'local-ship', root: 'universal', dir: '/repo/.agents/skills/local-ship' }],
  });
  const list = await fetchScopedSkillCatalog(async () => {
    ownCalls++;
    return { skills: own };
  });
  expect(ownCalls).toBe(0);
  expect(asked).toEqual(['/api/inbox/skills?thread=msg_here']);
  expect(list.map((s) => s.name)).toEqual(['deploy-notes', 'local-ship']);
});

test("fetchScopedSkillCatalog: linked machine's thread fetches own skills and remote project_only=1 in parallel", async () => {
  rememberMachine(['msg_far'], MACHINE);
  setSkillScope('msg_far');
  let ownCalls = 0;
  const asked = answering({
    project_skills: [{ name: 'deploy-notes', root: 'universal' }, { name: 'far-ship', root: 'universal', dir: '/far/.agents/skills/far-ship' }],
  });
  const list = await fetchScopedSkillCatalog(async () => {
    ownCalls++;
    return { skills: own };
  });
  expect(ownCalls).toBe(1);
  expect(asked).toEqual([`/api/inbox/m/${MACHINE}/skills?thread=msg_far&project_only=1`]);
  expect(list.map((s) => s.name)).toEqual(['deploy-notes', 'far-ship']);
});

test('a failed personal catalog read never lets a linked project namesake send its instructions', async () => {
  let unavailable = true;
  let contentReads = 0;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    if (String(input) === '/api/inbox/skills') return unavailable ? Response.json({}, { status: 503 }) : Response.json({ skills: own });
    if (String(input).includes('/skills/content?')) contentReads++;
    return Response.json({ project_skills: [{ name: 'deploy-notes', root: 'universal', humanOnly: true, dir: '/far/.agents/skills/deploy-notes' }] });
  }) as typeof fetch;
  const sources = composeSkillSources(MACHINE, 'project=prj_far');
  expect(await inboxSkillsBlock(['/deploy-notes'], INBOX_MESSAGE_SKILL_AUDIENCE, sources)).toBe('');
  unavailable = false;
  expect(await inboxSkillsBlock(['/deploy-notes'], INBOX_MESSAGE_SKILL_AUDIENCE, sources)).toContain('deploy-notes');
  expect(contentReads).toBe(0);
});

test('inboxSkillsBlock skips catalog fetch when no text contains / or $', async () => {
  let catalogCalls = 0;
  const block = await inboxSkillsBlock(['Looks good, ship it!'], INBOX_REPLY_SKILL_AUDIENCE, {
    catalog: async () => {
      catalogCalls++;
      return own;
    },
    content: async () => undefined,
  });
  expect(block).toBe('');
  expect(catalogCalls).toBe(0);
});
