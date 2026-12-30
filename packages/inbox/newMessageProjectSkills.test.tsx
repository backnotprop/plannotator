/**
 * New message and the compose dialog write to another agent, so the open thread's project skills (#3112,
 * data/skillScope.ts) are not theirs: while one is open the skill list leaves them out and a typed `/name` adds no
 * skills block; closed, they come back. The failure this catches: New message offering the open thread's project
 * skills and sending that skill's block to an agent in another project.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { fetchSkillCatalog, resetSkillCatalogCache, resetSkillCatalogTransport, setSkillCatalogTransport } from '@plannotator/ui/utils/skillCatalog';
import { setSkillScope, withProjectSkills } from './data/skillScope';

const hasDom = typeof document !== 'undefined';
const { NewMessageComposer } = (hasDom ? await import('./components/NewMessage') : {}) as typeof import('./components/NewMessage');

const realFetch = globalThis.fetch;
const posted: string[] = [];
let root: Root | null = null;
let host: HTMLElement | null = null;

beforeEach(() => {
  posted.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/skills?thread=')) return Response.json({ project_skills: [{ name: 'ship-it', root: 'universal', dir: '/work/open-repo/.agents/skills/ship-it' }] });
    if (url.endsWith('/message') && init?.method === 'POST') {
      posted.push(JSON.parse(String(init.body)).body);
      return Response.json({ message: null, replayed: false });
    }
    return Response.json({});
  }) as typeof fetch;
  setSkillCatalogTransport(async () => withProjectSkills([]));
  setSkillScope('msg_open');
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = host = null;
  setSkillScope(null);
  resetSkillCatalogTransport();
  resetSkillCatalogCache();
  globalThis.fetch = realFetch;
});

const thread = { thread_id: 'msg_open', project: { id: 'prj_1', name: 'open-repo', root: '/work/open-repo' } } as unknown as InboxThread;
const target = { session: 'ses_other', host: 'claude-code', started_at: '2026-11-27T09:00:00.000Z', last_seen_at: '2026-11-27T10:20:00.000Z', busy: false, idle_since: null, wrote_thread: true };
const names = async () => (await fetchSkillCatalog()).map((skill) => skill.name);

function openNewMessage() {
  host = document.createElement('div');
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host!);
    root.render(<div className="pn-inbox"><NewMessageComposer thread={thread} target={target} onCancel={() => {}} onSent={async () => {}} /></div>);
  });
  return host;
}

test.skipIf(!hasDom)("while New message is open the open thread's project skills are out of the list, and come back when it closes", async () => {
  expect(await names()).toEqual(['ship-it']);
  openNewMessage();
  expect(await names()).toEqual([]);
  act(() => root!.unmount());
  root = null;
  expect(await names()).toEqual(['ship-it']);
});

test.skipIf(!hasDom)("a typed /name of the open thread's project skill sends no skills block to the other agent", async () => {
  const el = openNewMessage();
  const words = 'Please run /ship-it on your branch';
  act(() => {
    const field = el.querySelector<HTMLTextAreaElement>('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, words);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
  const send = [...el.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === 'Send')!;
  await act(async () => send.click());
  for (let i = 0; i < 50 && posted.length === 0; i++) await act(async () => new Promise((r) => setTimeout(r, 10)));
  expect(posted).toEqual([words]);
});
