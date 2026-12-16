/**
 * `/canvas`, the Inbox's built-in skill for a drawing on the thread's canvas (inbox-canvas.md, "/canvas"). Typed in a
 * thread's reply box, the Send adds the skill's text to the reply the agent reads, with that thread's id in its
 * commands, so the agent never has to find the thread.
 *
 * What regresses: the text reaching the agent changed, or naming another thread (or none); `/canvas` offered on a
 * thread with no canvas (+ → Canvas absent), where its commands would answer canvas_off; a reply without it changed; the sent skill's chip opening as "Your skill"
 * or as missing (its text exists only with a thread, so the message's copy is what shows).
 *
 * The real ThreadPane, composer field and ui picker, with fetch answering for the Inbox; no Inbox server.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import { CANVAS_SKILL } from '@plannotator/core/inbox-skills-compose';
import { PICTURE_IT_SKILL } from '@plannotator/core/picture-it-skill';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { resetSkillCatalogCache, setSkillCatalogTransport, resetSkillCatalogTransport } = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');
const { readSkillFile } = (hasDom ? await import('../data/skillFile') : {}) as typeof import('../data/skillFile');

/**
 * The contract: the owner's exact words (approved 2026-11-26), with THREAD where the thread's id goes. The title is
 * the skill's title line as the built-ins write theirs (`# Picture it`). Change this only with the owner's new words.
 */
const APPROVED = `# Canvas

The person asked for a canvas on this thread. Draw what would help with what you are discussing.
1. Read this thread's canvas: \`plannotator inbox canvas THREAD\`. Note the rev.
2. Draw with: \`plannotator inbox canvas THREAD --base <rev> --do '<json list>'\`. \`plannotator inbox canvas --help\` lists what you can add, mermaid diagrams included.
3. If the canvas already holds something, keep it and add beside it.
4. Tell the person in one line that the canvas is ready.`;

const PROJECT: InboxProject = { id: 'prj_1', key: 'harbor-abcdef', name: 'harbor', root: '/work/harbor', created_at: '2026-11-08T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const ROOT = 'msg_01K7CANVASSKILLCANVASSK01';
const MESSAGE = {
  id: ROOT,
  project_id: PROJECT.id,
  thread_id: ROOT,
  reply_to: null,
  author: AGENT,
  subject: 'Retry flow',
  subject_question: null,
  body: 'The retry loop now lives in the client.',
  created_at: '2026-11-08T10:00:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  attachments: [],
  questions: [],
} as unknown as InboxMessageWire;
const THREAD: InboxThread = { thread_id: ROOT, project: PROJECT, subject: 'Retry flow', thread_name: null, resolved_at: null, messages: [MESSAGE] } as unknown as InboxThread;

/** The built-ins as the Inbox's catalog lists them (packages/server/inbox-skills.ts). */
const builtin = (skill: { name: string; description: string }): SkillCatalogEntry => ({ name: skill.name, root: 'plannotator', description: skill.description, humanOnly: true });
const CATALOG = [builtin(PICTURE_IT_SKILL), builtin(CANVAS_SKILL)];

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
/** Every reply the window posted, with its body. */
let replies: { url: string; body: Record<string, unknown> }[] = [];

beforeAll(() => {
  if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:4000/');
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  if (hasDom) {
    resetSkillCatalogTransport();
    resetSkillCatalogCache();
    document.body.replaceChildren();
    window.sessionStorage.clear();
  }
});

function serve() {
  replies = [];
  resetSkillCatalogCache();
  setSkillCatalogTransport(async () => CATALOG);
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (url.includes('/draft')) return Response.json({ draft: null });
    if (method === 'POST' && url.endsWith('/reply')) replies.push({ url, body });
    if (url.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    return Response.json({});
  }) as typeof fetch;
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};

async function until(check: () => boolean, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
}

const replyBox = () => document.querySelector<HTMLTextAreaElement>('.ib-rbox textarea.ib-rtext');
const listed = () => [...document.querySelectorAll<HTMLElement>('[data-skill-menu] [data-skill-item]')].map((row) => row.dataset.skillItem);

/** The thread on screen with its reply box open; `canvas`: the thread's canvas is available (+ → Canvas is there). */
async function openReply(canvas: boolean) {
  serve();
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <div className="pn-inbox">
        <ThreadPane thread={THREAD} sent={null} onQuestions={() => {}} onChanged={async () => {}} onClose={() => {}} file={null} onOpenFile={() => {}} onOpenGuide={() => {}} onOpenCanvas={canvas ? () => {} : null} />
      </div>,
    );
  });
  await settle();
  await until(() => document.querySelector('[data-reply-button]') !== null, 'the Reply button');
  await act(async () => document.querySelector<HTMLElement>('[data-reply-button]')!.click());
  await until(() => replyBox() !== null, 'the reply box');
  await act(async () => replyBox()!.focus());
  await settle();
}

async function type(value: string) {
  const el = replyBox()!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.selectionStart = el.selectionEnd = value.length;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

/** Send what the box holds; the reply the window posted. */
async function send(): Promise<Record<string, unknown>> {
  await act(async () => document.querySelector<HTMLButtonElement>('[data-reply-send]')!.click());
  await until(() => replies.length > 0, 'the reply');
  return replies[0]!.body;
}

/** The skill's own text in a skills block: between its BEGIN marker's preamble line and its END marker. */
function skillText(feedback: string, name: string): string | null {
  const begin = `--- BEGIN SKILL INSTRUCTIONS: ${name} ---\n`;
  const at = feedback.indexOf(begin);
  const end = feedback.indexOf(`--- END SKILL INSTRUCTIONS: ${name} ---`);
  if (at < 0 || end < 0) return null;
  const inside = feedback.slice(at + begin.length, end);
  return inside.slice(inside.indexOf('\n\n') + 2).trimEnd();
}

test.skipIf(!hasDom)('a thread with a canvas: /canvas is offered, and the reply carries its text naming this thread in both commands', async () => {
  await openReply(true);
  await type('/');
  await until(() => listed().includes('picture-it'), 'the "/" list');
  expect(listed()).toContain('canvas');
  await type('the retry flow, please /canvas');
  const reply = await send();
  expect(reply.words).toBe('the retry flow, please /canvas');
  const feedback = String(reply.feedback ?? '');
  expect(skillText(feedback, 'canvas')).toBe(APPROVED.split('THREAD').join(ROOT));
  // Both commands name this thread, and no other id is in the block.
  expect(feedback.split(`plannotator inbox canvas ${ROOT}`)).toHaveLength(3);
  expect(feedback.match(/msg_[0-9A-Za-z]+/g)).toEqual([ROOT, ROOT]);
});

test.skipIf(!hasDom)("the sent /canvas opens as a Plannotator skill, with the text that message carried (no computer has it without its thread)", async () => {
  await openReply(true);
  await type('/canvas');
  const reply = await send();
  const body = `${String(reply.words)}\n\n${String(reply.feedback)}`;
  // This computer's skills/file answers found: false for it (fetch's `{}` here).
  expect(await readSkillFile('canvas', { thread: null, message: { body } })).toEqual({
    found: true,
    name: 'canvas',
    source: 'plannotator',
    text: APPROVED.split('THREAD').join(ROOT),
    tooLarge: false,
    machine: null,
    sent: true,
  });
});

test.skipIf(!hasDom)('a thread with no canvas: /canvas is not offered, and a typed /canvas is plain words with nothing added', async () => {
  await openReply(false);
  await type('/');
  await until(() => listed().includes('picture-it'), 'the "/" list');
  // The Inbox's own `/ship` is in every open thread's list; `/canvas` is not here.
  expect(listed()).toEqual(['picture-it', 'ship']);
  await type('the retry flow, please /canvas');
  const reply = await send();
  expect(reply.words).toBe('the retry flow, please /canvas');
  expect(reply.feedback).toBeUndefined();
});

test.skipIf(!hasDom)('a reply that names no skill is the same with or without a canvas: nothing is added', async () => {
  const bodies: Record<string, unknown>[] = [];
  for (const canvas of [true, false]) {
    await openReply(canvas);
    await type('Looks right, ship it.');
    const { idempotency_key: _key, ...reply } = await send();
    bodies.push(reply);
    await act(async () => root?.unmount());
    root = null;
    document.body.replaceChildren();
  }
  expect(bodies[0]).toEqual(bodies[1]!);
  expect(bodies[0]!.words).toBe('Looks right, ship it.');
  expect(bodies[0]!.feedback).toBeUndefined();
});
