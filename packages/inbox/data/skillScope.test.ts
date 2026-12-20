/**
 * The skill list's project part (#3112). The failures this catches: a linked machine's thread offering this
 * computer's project skills (or none) instead of the ones on the machine its agent runs on; an older linked Inbox,
 * whose answer has no `project_skills`, changing the list; a project skill pushing out the person's own of that name.
 */
import { afterEach, expect, test } from 'bun:test';
import { rememberMachine, resetMachineRoutes } from '../inboxUrl';
import { setSkillScope, withProjectSkills } from './skillScope';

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
