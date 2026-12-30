/**
 * `/side` and `/btw`, the reply box's built-ins for the side chat (the owner, 2026-11-09: "Similar to draw, I want a
 * baked in command for side chat"; 2026-12-14: "we should have `/side` and `/btw` built in and all it does is send the
 * prompt to the threads ask-ai side chat vs send to the main thread"). Both are rows of the reply box's "/" list beside
 * Plannotator's other built-ins; a pick puts the name at the head of the reply, and a Send of a reply that starts with
 * one asks its words in the thread's side chat, which opens showing them. Nothing goes to the thread.
 *
 * Failures to catch: the words posted into the thread, lost, or left in the reply after the chat took them; `/btw`
 * doing something else; a bare `/side` sending or wiping anything; a thread whose Side is dimmed sending to the thread,
 * dropping the draft, or saying something other than Side's words (and Debug); a thread with no Side at all posting
 * `/side …` into the thread; the rows missing, drawn unlike the other built-ins, or listed where nothing can take them;
 * a skill of the person's own named `side` losing to the command; `$` listing a command that is not a skill.
 *
 * The real useInboxAsk, ThreadPane, composer field and ui picker, with fetch answering for the Inbox; no Inbox server.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeAll, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAuthor, InboxComposeLaunch, InboxMessageWire, InboxProject, InboxThread } from '@plannotator/core/inbox-types';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
const { ThreadPane } = (hasDom ? await import('../components/Thread') : {}) as typeof import('../components/Thread');
const { useInboxAsk } = (hasDom ? await import('./useInboxAsk') : {}) as typeof import('./useInboxAsk');
const { SideButtonContext } = (hasDom ? await import('./sideButton') : {}) as typeof import('./sideButton');
const { forgetSideDebug } = (hasDom ? await import('./useSideDebug') : {}) as typeof import('./useSideDebug');
const { readAskWords } = (hasDom ? await import('./askWords') : {}) as typeof import('./askWords');
const { NO_SIDE_HERE } =(hasDom ? await import('./sideCommand') : {}) as typeof import('./sideCommand');
const { resetSkillCatalogCache, setSkillCatalogTransport, resetSkillCatalogTransport } = (hasDom ? await import('@plannotator/ui/utils/skillCatalog') : {}) as typeof import('@plannotator/ui/utils/skillCatalog');
const { INBOX_REPLY_SKILL_AUDIENCE, inboxSkillFilter, inboxSkillsBlock } = (hasDom ? await import('../skills') : {}) as typeof import('../skills');

const PROJECT: InboxProject = { id: 'prj_1', key: 'retry-abcdef', name: 'retry', root: '/work/retry', created_at: '2026-11-08T09:00:00.000Z' };
const AGENT: InboxAuthor = { kind: 'agent', host: 'claude-code', session: 'ses_a', name: 'Claude Code' };
const ROOT = 'msg_01K7SIDECMDSIDECMDSIDECM01';

const MESSAGE = {
  id: ROOT,
  project_id: PROJECT.id,
  thread_id: ROOT,
  reply_to: null,
  author: AGENT,
  subject: 'Retry budget',
  subject_question: null,
  body: 'I moved the retry loop into the client.',
  created_at: '2026-11-08T10:00:00.000Z',
  resolved_at: null,
  idempotency_key: null,
  attachments: [],
  questions: [],
} as unknown as InboxMessageWire;

const THREAD: InboxThread = { thread_id: ROOT, project: PROJECT, subject: 'Retry budget', thread_name: null, resolved_at: null, messages: [MESSAGE] } as unknown as InboxThread;

const CURATE: SkillCatalogEntry = { name: 'review-curate', root: 'plannotator', description: 'A review of only the parts of the change that need you', humanOnly: true };
const SHAPE: SkillCatalogEntry = { name: 'shape', root: 'plannotator', description: 'Ask the agent to picture this thread.', humanOnly: true };
const READBACK: SkillCatalogEntry = { name: 'readback', root: 'claude', description: 'State the request back.', humanOnly: true };
const OWN_SIDE: SkillCatalogEntry = { name: 'side', root: 'claude', description: 'The B side of the record.', humanOnly: false };
/** New message's launch block: this computer can start Claude Code in the thread's folder (Debug's condition). */
const CLAUDE_STARTS = {
  agents: [{ agent: 'claude-code', name: 'Claude Code', choices: { last: { model: 'opus', effort: 'high' } } }],
  projects: [{ id: PROJECT.id, name: PROJECT.name, root: PROJECT.root, exists: true }],
} as unknown as InboxComposeLaunch;

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;

beforeAll(() => {
  if (hasDom) (window as unknown as { happyDOM: { setURL: (url: string) => void } }).happyDOM.setURL('http://localhost:4000/');
});

afterEach(async () => {
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  askPost = 'ok';
  skillsDelay = 0;
  heldDraft = null;
  if (hasDom) {
    resetSkillCatalogTransport();
    resetSkillCatalogCache();
    forgetSideDebug();
    document.body.replaceChildren();
    window.sessionStorage.clear();
  }
});

/** Everything the window sent that could reach the agent or the thread: every request that is not a read or a draft save. */
let wrote: { url: string; body: Record<string, unknown> }[] = [];
/** The reply draft as the window last saved it (null: deleted, or never saved). */
let draft: string | null = null;

/** Whether the thread can ask, and why not (`ask_reason`) where it can't. */
type AskState = { canAsk: true } | { canAsk: false; reason?: string };
const CAN: AskState = { canAsk: true };

/** How the Inbox answers a question: at once, refused, or when the test lets it (`release`). */
type AskPost = 'ok' | 'fails' | { held: Promise<'ok' | 'fails'> };
let askPost: AskPost = 'ok';
/** The skill list's answer waits this long (a cold list at Send). */
let skillsDelay = 0;
/** The reply draft the Inbox holds when the thread opens. */
let heldDraft: string | null = null;

/** The Inbox's answers: the thread's Ask model (its questions kept, as the Inbox keeps them), its reply draft, the skills the person has, and New message's launch block. */
function serve(ask: AskState, skills: SkillCatalogEntry[] = []) {
  wrote = [];
  draft = heldDraft;
  const turns: Record<string, unknown>[] = [];
  const conversation = () => (turns.length ? { v: 1, thread_id: ROOT, seen_at: null, turns } : null);
  resetSkillCatalogCache();
  setSkillCatalogTransport(async () => (skillsDelay ? new Promise((done) => setTimeout(() => done(skills), skillsDelay)) : skills));
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
    if (method === 'GET' && url.endsWith('/ask')) {
      const why = ask.canAsk ? {} : { ask_reason: ask.reason, ask_possible: true };
      return Response.json({ subject: 'Retry budget', project: PROJECT.name, conversation: conversation(), running: null, can_ask: ask.canAsk, ...why, agent: { host: 'claude-code', name: 'Claude Code' } });
    }
    if (method === 'GET' && url.includes('/api/inbox/sessions')) return Response.json({ serverSession: 's', home: '/home', projects: [], launch: CLAUDE_STARTS });
    if (url.includes('/draft')) {
      if (url.endsWith('/draft/delete')) draft = null;
      else if (method === 'POST' && typeof body.body === 'string') draft = body.body;
      const held = draft !== null ? { v: 1, thread_id: ROOT, body: draft, created_at: '2026-11-08T10:01:00.000Z', updated_at: '2026-11-08T10:01:00.000Z' } : null;
      return Response.json({ draft: held });
    }
    // Which thread the window shows (the work line): kept in the Inbox, it reaches no agent's words.
    if (url.endsWith('/machines/steps-watch')) return Response.json({});
    if (method !== 'GET') wrote.push({ url, body });
    if (method === 'POST' && url.endsWith(`/threads/${ROOT}/ask`)) {
      const outcome = typeof askPost === 'string' ? askPost : await askPost.held;
      if (outcome === 'fails') return Response.json({ error: 'The Inbox could not save that question.' }, { status: 500 });
      const turn = { id: body.turn_id, at: '2026-11-08T10:05:00.000Z', session: 'ses_a', host: 'claude-code', question: body.question };
      turns.push(turn);
      return Response.json({ conversation: conversation(), turn, provider_id: null });
    }
    if (url.includes('/attachments')) return Response.json({ serverSession: 's', attachments: [], annotations: [] });
    return Response.json({});
  }) as typeof fetch;
}

const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
};

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 3000) {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
  }
}

/** The thread and the window's Ask, wired as App wires them (Side's state through SideButtonContext). */
function ThreadWithAsk({ phone = false, askThread = ROOT }: { phone?: boolean; askThread?: string | null }) {
  const ask = useInboxAsk({ on: true, codeReview: false, threadId: askThread, phone, openThread: () => {}, replyInThread: () => {}, debug: { project: { id: PROJECT.id, root: PROJECT.root }, version: '0.0.0', showToast: () => {} } });
  return (
    <SideButtonContext.Provider value={ask.sideButton}>
      <div className="pn-inbox">
        <ThreadPane
          thread={THREAD}
          sent={null}
          onQuestions={() => {}}
          onChanged={async () => {}}
          onClose={() => {}}
          file={null}
          onOpenFile={() => {}}
          onOpenGuide={() => {}}
          phone={phone}
          onSide={ask.side}
          onSideWords={ask.sideWords}
        />
        {ask.layer}
      </div>
    </SideButtonContext.Provider>
  );
}

const replyBox = () => document.querySelector<HTMLTextAreaElement>('.ib-rbox:not(.ib-askbox) textarea.ib-rtext');
const askBox = () => document.querySelector<HTMLTextAreaElement>('[data-chat-window] textarea');
const chatShows = (words: string) => (document.querySelector('[data-chat-window]')?.textContent ?? '').includes(words);
const listed = () => [...document.querySelectorAll<HTMLElement>('[data-skill-menu] [data-skill-item]')].map((row) => row.dataset.skillItem);
const row = (name: string) => document.querySelector<HTMLElement>(`[data-skill-menu] [data-skill-item="${name}"]`);
const footLine = () => document.querySelector<HTMLElement>('.ib-error[role="alert"]');
const asked = () => wrote.filter((w) => w.url.endsWith(`/threads/${ROOT}/ask`)).map((w) => w.body.question);

/** The thread on screen with its reply box open. */
async function openReply(ask: AskState, skills: SkillCatalogEntry[] = [], phone = false, askThread: string | null = ROOT) {
  await showThread(ask, skills, phone, askThread);
  await until(() => document.querySelector('[data-reply-button]') !== null, 'the Reply button');
  await act(async () => document.querySelector<HTMLElement>('[data-reply-button]')!.click());
  await until(() => replyBox() !== null, 'the reply box');
  await act(async () => replyBox()!.focus());
  await settle();
}

/** The thread on screen, its reply box as the Inbox left it. `askThread`: the thread the window's side chat follows. */
async function showThread(ask: AskState, skills: SkillCatalogEntry[] = [], phone = false, askThread: string | null = ROOT, fresh = true) {
  if (fresh) serve(ask, skills);
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<ThreadWithAsk phone={phone} askThread={askThread} />);
  });
  await settle();
}

/** Type as a person does: the value, the caret at its end, then what React's select plugin reads. */
async function type(el: HTMLTextAreaElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, value);
    el.selectionStart = el.selectionEnd = value.length;
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle();
}

const key = async (el: HTMLElement, name: string) => {
  await act(async () => {
    el.dispatchEvent(new KeyboardEvent('keydown', { key: name, code: name, bubbles: true, cancelable: true }));
  });
  await settle();
};

const press = async (el: HTMLElement) => {
  await act(async () => {
    el.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, cancelable: true }));
  });
  await settle();
};

const send = async () => {
  await act(async () => document.querySelector<HTMLElement>('[data-reply-send]')!.click());
  await settle();
};

test.skipIf(!hasDom)('/side and /btw are listed after the other built-ins, drawn as /shape is; a pick puts the name at the head of the reply', async () => {
  await openReply(CAN, [CURATE, SHAPE, READBACK]);
  await type(replyBox()!, 'Why is the cap five attempts? /');
  await until(() => listed().length > 0, 'the "/" list');
  expect(listed()).toEqual(['review-curate', 'shape', 'ship', 'side', 'btw', 'readback']);
  // A built-in's row: its name, one line, and "Plannotator" at the right end, as /shape's.
  const parts = (name: string) => [...row(name)!.querySelectorAll<HTMLElement>('[data-skill-item-part]')].map((part) => part.dataset.skillItemPart);
  const rootOf = (name: string) => row(name)!.querySelector('[data-skill-item-part="root"]')!.textContent;
  for (const name of ['side', 'btw']) {
    expect(parts(name)).toEqual(parts('shape'));
    expect(rootOf(name)).toBe(rootOf('shape'));
    expect(row(name)!.querySelector('[data-skill-item-part="description"]')!.textContent!.trim()).not.toBe('');
    expect(row(name)!.getAttribute('role')).toBe('option');
  }

  await press(row('btw')!);
  await until(() => replyBox()!.value === '/btw Why is the cap five attempts?', 'the name at the head of the reply');
  expect(listed()).toEqual([]);
  expect(askBox()).toBeNull();
  expect(wrote).toEqual([]);
});

for (const name of ['side', 'btw']) {
  test.skipIf(!hasDom)(`a Send of /${name} asks its words in the side chat, which opens showing them; nothing goes to the thread`, async () => {
    await openReply(CAN);
    await type(replyBox()!, `/${name} why is the build slow?`);
    await until(() => draft === `/${name} why is the build slow?`, 'the draft to save', 5000);
    await send();
    await until(() => chatShows('why is the build slow?'), 'the question in the side chat');
    // One question, its words only; no reply, no skills block.
    expect(wrote.map((w) => w.url)).toEqual([`/api/inbox/threads/${ROOT}/ask`]);
    expect(asked()).toEqual(['why is the build slow?']);
    // The chat's box stays empty (the question went), and the reply let go of the words and its draft.
    expect(askBox()!.value).toBe('');
    await until(() => replyBox() === null || replyBox()!.value === '', 'the reply to clear');
    await until(() => draft === null || draft === '', 'the draft to clear', 5000);
  });
}

test.skipIf(!hasDom)('any case: /SIDE and /Btw ask in the side chat too', async () => {
  await openReply(CAN);
  await type(replyBox()!, '/SIDE why five?');
  await send();
  await until(() => chatShows('why five?'), 'the question in the side chat');
  await type(replyBox()!, '/Btw and why 16 seconds?');
  await send();
  await until(() => asked().length === 2, 'the second question');
  expect(asked()).toEqual(['why five?', 'and why 16 seconds?']);
  expect(wrote.every((w) => w.url.endsWith('/ask'))).toBe(true);
});

test.skipIf(!hasDom)('a refused question: its words wait in the side chat box, and the reply lets go of them only then', async () => {
  askPost = 'fails';
  await openReply(CAN);
  await type(replyBox()!, '/side why?');
  await send();
  await until(() => askBox()?.value === 'why?', 'the words in the chat box');
  expect(readAskWords(ROOT)).toBe('why?');
  await until(() => replyBox() === null || replyBox()!.value === '', 'the reply to clear');
  expect(asked()).toEqual(['why?']);
});

test.skipIf(!hasDom)('the chat closes while the question is on its way and it is refused: the words are kept for the chat, and the reply keeps them until then', async () => {
  let release: (outcome: 'ok' | 'fails') => void = () => {};
  askPost = { held: new Promise((done) => (release = done)) };
  await openReply(CAN);
  await type(replyBox()!, '/side why?');
  await until(() => draft === '/side why?', 'the draft to save', 5000);
  await send();
  await until(() => asked().length === 1, 'the question to leave');
  // Still on its way: the reply has not let go.
  expect(replyBox()!.value).toBe('/side why?');
  await act(async () => root?.unmount());
  root = null;
  await act(async () => release('fails'));
  await settle();
  expect(readAskWords(ROOT)).toBe('why?');
  // The thread comes back: its draft still has them too, so nothing was lost.
  expect(draft).toBe('/side why?');
});

test.skipIf(!hasDom)('Send with the reply box closed: the kept draft is asked, and let go of, so the next Send asks nothing again', async () => {
  await openReply(CAN);
  await type(replyBox()!, '/side why is the cap five?');
  await until(() => draft === '/side why is the cap five?', 'the draft to save', 5000);
  // Escape closes the box; the words stay in the draft, and the thread's Send still sends them.
  await key(replyBox()!, 'Escape');
  await until(() => replyBox() === null, 'the box to close');
  const sendButton = () => document.querySelector<HTMLElement>('[data-foot-buttons] button.ib-pri');
  await until(() => sendButton() !== null, 'the Send of the kept draft');
  await act(async () => sendButton()!.click());
  await settle();
  await until(() => chatShows('why is the cap five?'), 'the question in the side chat');
  await until(() => draft === null || draft === '', 'the draft to clear', 5000);
  expect(asked()).toEqual(['why is the cap five?']);
  expect(replyBox() === null || replyBox()!.value === '').toBe(true);
});

for (const [what, askThread] of [
  ['a pane showing another thread than the side chat (Decision mode, a second pane)', 'msg_01K7SIDECMDOTHERTHREAD0001'],
  ["a thread the side chat does not follow at all (a linked computer's: App gives Ask no thread)", null],
] as const) {
  test.skipIf(!hasDom)(`${what}: neither is listed, and /side is held, never asked in another thread's chat`, async () => {
    await openReply(CAN, [SHAPE], false, askThread);
    await type(replyBox()!, '/');
    await until(() => listed().length > 0, 'the "/" list');
    expect(listed()).toEqual(['shape', 'ship']);
    await type(replyBox()!, '/side why five?');
    await send();
    await until(() => footLine() !== null, 'the line under the box');
    expect(footLine()!.textContent).toBe(NO_SIDE_HERE);
    expect(replyBox()!.value).toBe('/side why five?');
    expect(wrote).toEqual([]);
  });
}

test.skipIf(!hasDom)("a skill of the person's own named side, its list not read yet at Send: the reply still goes to the thread", async () => {
  skillsDelay = 1500;
  await openReply(CAN, [OWN_SIDE]);
  await type(replyBox()!, '/side the B side please');
  await send();
  await until(() => wrote.length > 0, 'the reply to go');
  expect(asked()).toEqual([]);
  expect(JSON.stringify(wrote)).toContain('the B side please');
});

test.skipIf(!hasDom)('the keyboard picks /side; a Send of the name alone sends nothing and keeps it, focused', async () => {
  await openReply(CAN);
  await type(replyBox()!, '/si');
  await until(() => listed().length > 0, 'the "/" list');
  await key(replyBox()!, 'ArrowDown');
  expect(row('side')!.getAttribute('aria-selected')).toBe('true');
  await key(replyBox()!, 'Enter');
  await until(() => replyBox()!.value === '/side ', 'the name in the reply');
  await send();
  await settle();
  expect(replyBox()!.value).toBe('/side ');
  expectFocusOn(replyBox(), 'the reply box');
  expect(askBox()).toBeNull();
  expect(wrote).toEqual([]);
});

test.skipIf(!hasDom)("a thread whose Side is dimmed: both are listed, and a Send says Side's words with Debug, keeps the draft and sends nothing", async () => {
  await openReply({ canAsk: false, reason: 'agent_cannot_answer' }, [SHAPE]);
  await type(replyBox()!, '/');
  await until(() => listed().length > 0, 'the "/" list');
  expect(listed()).toEqual(['shape', 'ship', 'side', 'btw']);
  await type(replyBox()!, '/btw why five?');
  await send();
  await until(() => footLine() !== null, 'the line under the box');
  expect(footLine()!.textContent).toStartWith("This agent can't be asked from here");
  // Debug, once the launch block is read (the dimmed Side's one read), as in Side's card.
  await until(() => document.querySelector('[data-side-command-debug]') !== null, 'Debug');
  expect(document.querySelector('[data-side-command-debug]')!.textContent).toBe('Debug');
  expect(replyBox()!.value).toBe('/btw why five?');
  expect(askBox()).toBeNull();
  expect(wrote).toEqual([]);
});

for (const [what, ask, phone] of [
  ['a thread that cannot ask, with no reason (no Side)', { canAsk: false }, false],
  ['the phone layout, where Ask has no way in', CAN, true],
] as const) {
  test.skipIf(!hasDom)(`${what}: neither is listed, and a typed /side is held, not posted`, async () => {
    await openReply(ask, [SHAPE], phone);
    await type(replyBox()!, '/');
    await until(() => listed().length > 0, 'the "/" list');
    expect(listed()).toEqual(['shape', 'ship']);
    await type(replyBox()!, '/side why five?');
    await send();
    await until(() => footLine() !== null, 'the line under the box');
    expect(footLine()!.textContent).toBe(NO_SIDE_HERE);
    expect(replyBox()!.value).toBe('/side why five?');
    expect(wrote).toEqual([]);
  });
}

test.skipIf(!hasDom)('/side inside the words is plain words: not painted, no skill instructions, nothing for the agent; $ never lists it', async () => {
  await openReply(CAN, [SHAPE]);
  await type(replyBox()!, 'see /side and /shape');
  await settle();
  // The field paints /shape as a reference and says its instructions go along; /side gets neither.
  const painted = () => [...document.querySelectorAll<HTMLElement>('[data-composer-field] [data-skill-ref-token]')].map((el) => el.dataset.skillRefToken);
  await until(() => painted().length > 0, 'the painted reference');
  expect(painted()).toEqual(['shape']);
  expect(document.querySelector('[data-skill-human-only-notice] .font-mono')!.textContent).toBe('shape');
  // What a Send would add for the agent: /shape's block only.
  const block = await inboxSkillsBlock(['see /side and /shape'], INBOX_REPLY_SKILL_AUDIENCE, undefined, inboxSkillFilter(false));
  // The block's list of skills, before any pasted instructions.
  const named = block.split('--- BEGIN')[0]!.split('\n').filter((line) => line.startsWith('- `'));
  expect(named).toHaveLength(1);
  expect(named[0]).toContain('`shape`');
  expect(await inboxSkillsBlock(['take this /side'], INBOX_REPLY_SKILL_AUDIENCE, undefined, inboxSkillFilter(false))).toBe('');

  await type(replyBox()!, '$');
  await until(() => listed().length > 0, 'the "$" list');
  expect(listed()).toEqual(['shape']);
});

test.skipIf(!hasDom)("a skill of the person's own named side wins: listed as theirs, inserted as a skill, and a Send of /side goes to the thread", async () => {
  await openReply(CAN, [SHAPE, OWN_SIDE]);
  await type(replyBox()!, 'play /si');
  await until(() => listed().length > 0, 'the "/" list');
  expect(listed().filter((name) => name === 'side')).toHaveLength(1);
  expect(row('side')!.querySelector('[data-skill-item-part="root"]')!.textContent).toBe('Claude');
  await press(row('side')!);
  await until(() => replyBox()!.value === 'play /side ', 'the reference in the reply');
  expect(askBox()).toBeNull();

  await type(replyBox()!, '/side the B side please');
  await send();
  await until(() => wrote.length > 0, 'the reply to go');
  expect(asked()).toEqual([]);
  expect(JSON.stringify(wrote)).toContain('the B side please');
  expect(askBox()).toBeNull();
});

/** The list's children in order: an option's name, or "|" for the hairline between the groups. */
const listChildren = () =>
  [...document.querySelector('[data-skill-menu] [data-skill-menu-list]')!.children].map((el) => ((el as HTMLElement).dataset.skillMenuDivider ? '|' : (el as HTMLElement).dataset.skillItem));
/** The options as assistive tech meets them: role, id by position, and whether the row is drawn as a built-in. */
const options = () =>
  [...document.querySelectorAll<HTMLElement>('[data-skill-menu] [role="option"]')].map((el) => ({ name: el.dataset.skillItem, at: el.id.split('-option-')[1], builtin: el.dataset.skillItemHost === 'true' }));

test.skipIf(!hasDom)("the built-ins are one group above the person's skills: one hairline between two groups that both have rows, never otherwise, and the options are as before", async () => {
  const WALK: SkillCatalogEntry = { name: 'review-walkthrough', root: 'plannotator', description: 'A walkthrough of how something works', humanOnly: true };
  const WRITE: SkillCatalogEntry = { name: 'write-better', root: 'claude', description: 'Make the words clear.', humanOnly: false };
  await openReply(CAN, [WALK, SHAPE, READBACK, WRITE]);
  await type(replyBox()!, '/');
  await until(() => listed().length > 0, 'the "/" list');
  expect(listChildren()).toEqual(['review-walkthrough', 'shape', 'ship', 'side', 'btw', '|', 'readback', 'write-better']);
  // The hairline is no option and nothing a screen reader meets; the options keep their count and positions.
  const divider = document.querySelector<HTMLElement>('[data-skill-menu-divider]')!;
  expect(divider.getAttribute('aria-hidden')).toBe('true');
  expect(divider.getAttribute('role')).toBeNull();
  expect(divider.closest('[role="option"]')).toBeNull();
  expect(options()).toEqual([
    { name: 'review-walkthrough', at: '0', builtin: true },
    { name: 'shape', at: '1', builtin: true },
    { name: 'ship', at: '2', builtin: true },
    { name: 'side', at: '3', builtin: true },
    { name: 'btw', at: '4', builtin: true },
    { name: 'readback', at: '5', builtin: false },
    { name: 'write-better', at: '6', builtin: false },
  ]);

  // Every built-in wears Plannotator's mark, a skill the cube: both 16 px and decorative, so no row changes size.
  const icon = (name: string) => row(name)!.querySelector('svg')!;
  expect(['review-walkthrough', 'shape', 'side', 'btw', 'readback', 'write-better'].map((name) => icon(name).hasAttribute('data-plannotator-mark'))).toEqual([true, true, true, true, false, false]);
  const frame = (name: string) => `${icon(name).getAttribute('viewBox')} ${icon(name).getAttribute('aria-hidden')} ${['w-4', 'h-4', 'shrink-0'].filter((cls) => icon(name).classList.contains(cls)).join(' ')}`;
  for (const name of ['review-walkthrough', 'shape', 'side', 'btw', 'write-better']) expect(frame(name)).toBe(frame('readback'));
  expect(frame('readback')).toBe('0 0 24 24 true w-4 h-4 shrink-0');
  // The mark is the theme's primary colour by its token, never a colour of its own.
  expect(icon('side').classList.contains('text-primary')).toBe(true);
  expect(icon('side').outerHTML).not.toMatch(/#[0-9a-f]{3,8}\b|rgb\(/i);
  // The glyph adds nothing to what the option says.
  expect(row('side')!.textContent).toBe(`side${row('side')!.querySelector('[data-skill-item-part="description"]')!.textContent}Plannotator`);

  // Typing keeps the built-ins on top, whatever the match ("w" starts write-better, and is only inside review-walkthrough, ship's and side's lines and btw).
  await type(replyBox()!, '/w');
  await type(replyBox()!, '/w');
  await until(() => listed().length === 5, 'the filtered list');
  expect(listChildren()).toEqual(['review-walkthrough', 'btw', 'ship', 'side', '|', 'write-better']);
  // The arrows run through the hairline as if it were not there.
  await key(replyBox()!, 'ArrowDown');
  await key(replyBox()!, 'ArrowDown');
  await key(replyBox()!, 'ArrowDown');
  await key(replyBox()!, 'ArrowDown');
  expect(replyBox()!.getAttribute('aria-activedescendant')).toBe(row('side')!.id);
  await key(replyBox()!, 'ArrowDown');
  expect(replyBox()!.getAttribute('aria-activedescendant')).toBe(row('write-better')!.id);
  await key(replyBox()!, 'ArrowDown');
  expect(replyBox()!.getAttribute('aria-activedescendant')).toBe(row('review-walkthrough')!.id);

  // One group only: no hairline, above or below.
  await type(replyBox()!, '/btw');
  await until(() => listed().length === 1, 'only btw');
  expect(listChildren()).toEqual(['btw']);
  await type(replyBox()!, '/readb');
  await until(() => listed()[0] === 'readback', 'only a skill');
  expect(listChildren()).toEqual(['readback']);
});

test.skipIf(!hasDom)("only built-ins, or only the person's skills: no hairline", async () => {
  await openReply(CAN, [SHAPE]);
  await type(replyBox()!, '/');
  await until(() => listed().length > 0, 'the "/" list');
  expect(listChildren()).toEqual(['shape', 'ship', 'side', 'btw']);
  await act(async () => root?.unmount());
  host?.remove();
  root = null;
  await openReply({ canAsk: false }, [READBACK]);
  await type(replyBox()!, '/re');
  await until(() => listed().length > 0, 'the "/" list');
  expect(listChildren()).toEqual(['readback']);
  expect(options()).toEqual([{ name: 'readback', at: '0', builtin: false }]);
});
