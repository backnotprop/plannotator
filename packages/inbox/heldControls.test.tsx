/**
 * Controls a person presses on a thread of a linked computer, when their write is held for it (`202`, "Sending to
 * Laptop: this applies once Laptop confirms."): the permission card's answers, a run line's Stop, Send to another
 * session, the saved line's Resume, and a thread's PRs card. heldWriteStatus.test.tsx and threadFootHeld.test.tsx cover the other places.
 *
 * Failures to catch, per control: the held sentence drawn as the control's red error (or `role="alert"`); its
 * follow-up (the permission reply with the revision the pick answered, the run read again, the reply moved, the
 * list) missing or done twice once Laptop took it; a refusal there not said in red, or the control left busy after
 * it; a real error said other than as before; a second press while it is on its way sending it again; a held write
 * landing after the control went acting on it. The permission card: its Full permissions confirm stuck while held,
 * its own Stop said red while held. The PRs card: an Add that lands late posting for a card since open for another
 * thing. The window's outbox kept after its publisher went.
 *
 * Each control is drawn as the thread pane draws it, inside the scope a ThreadPane gives (HeldScopeContext); fetch
 * is stubbed, no Inbox server. DOM-gated (DOM_TESTS=1), listed in tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { inboxPermissionQuestion, inboxPermissionSession } from '@plannotator/core/inbox-permission';
import type { InboxMessageWire, InboxQuestion, InboxRun } from '@plannotator/core/inbox-types';
import { inboxThreadPullGroups, inboxThreadPullWire, parseInboxThreadPullRef } from '@plannotator/core/inbox-types';
import type { LiveSessionsModel, MachineView, OutboxView } from './api';
import { rememberMachine, resetMachineRoutes } from './inboxUrl';
import { outboxRead } from './machines';

const hasDom = typeof document !== 'undefined';
const { PermissionCard, ARM_MS } = (hasDom ? await import('./components/PermissionCard') : {}) as typeof import('./components/PermissionCard');
const { RunStopPlace, RunStopSlot } = (hasDom ? await import('./components/RunStop') : {}) as typeof import('./components/RunStop');
const { RunLine } = (hasDom ? await import('./components/RunLine') : {}) as typeof import('./components/RunLine');
const { SendToAnotherSession } = (hasDom ? await import('./compose/SendToAnotherSession') : {}) as typeof import('./compose/SendToAnotherSession');
const { SavedLine } = (hasDom ? await import('./compose/ResumeSession') : {}) as typeof import('./compose/ResumeSession');
const { PullsCard } = (hasDom ? await import('./threadPulls/ThreadPulls') : {}) as typeof import('./threadPulls/ThreadPulls');
const { HeldScopeContext } = (hasDom ? await import('./components/heldWrite') : {}) as typeof import('./components/heldWrite');

const LAPTOP_ID = `ibx_01K${'0'.repeat(22)}Q`;
const THREAD = 'msg_01KHELDCTRLSTATUS00000001';
const CARD = 'msg_01KHELDCTRLSTATUS00000002';
const REPLY = 'msg_01KHELDCTRLSTATUS00000003';
const SENDING = 'Sending to Laptop: this applies once Laptop confirms.';
const REFUSED = 'Not delivered: That is gone on Laptop.';
const LAPTOP: MachineView = { id: LAPTOP_ID, name: 'Laptop', self: false, state: 'online', since: '2026-11-20T10:00:00.000Z', reason: null, version: '0.29.7', address: null, both_ways: true, waiting: 0, message_deletions: true };
const SHOWN: readonly OutboxView[] = [];

const entry = (key: string, state: OutboxView['state'], route: string, answer: unknown = {}): OutboxView => ({
  key,
  machine: LAPTOP_ID,
  route,
  thread: THREAD,
  state,
  queued_at: '2026-11-20T10:50:00.000Z',
  settled_at: state === 'queued' ? null : '2026-11-20T11:00:00.000Z',
  status: state === 'refused' ? 409 : state === 'delivered' ? 200 : null,
  answer: state === 'refused' ? { error: 'That is gone on Laptop.' } : state === 'delivered' ? answer : null,
  notice: state === 'refused' ? { kind: 'refused', at: '2026-11-20T11:00:00.000Z' } : null,
  dismissed: false,
});

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;
let posts: { path: string; body: Record<string, unknown> }[] = [];
/** Routes (a path's end) answered 202 held for Laptop, by the outbox key each gets. */
let heldRoutes = new Map<string, string>();
/** Routes answered with a real error. */
let failRoutes = new Map<string, { status: number; error: string }>();
/** The reads (GET) asked, and what a read of the thread's PRs answers. */
let reads: string[] = [];
let pullsRead: unknown = {};

beforeEach(() => {
  if (!hasDom) return;
  resetMachineRoutes();
  rememberMachine([THREAD, CARD, REPLY], LAPTOP_ID);
  posts = [];
  heldRoutes = new Map();
  failRoutes = new Map();
  reads = [];
  pullsRead = {};
  fullOffered = false;
  savedFetch = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input);
    if (init?.method === 'POST') {
      posts.push({ path, body: JSON.parse(String(init.body ?? '{}')) as Record<string, unknown> });
      for (const [end, key] of heldRoutes) if (path.endsWith(end)) return Response.json({ outbox: entry(key, 'queued', end.replace(/^\//, '')), machine: LAPTOP }, { status: 202 });
      for (const [end, fail] of failRoutes) if (path.endsWith(end)) return Response.json({ error: fail.error }, { status: fail.status });
      if (path.endsWith('/picks')) return Response.json({ questions: [question(2)] });
      if (path.endsWith('/reply')) return Response.json({ reply: {}, questions: [], replayed: false });
      if (path.endsWith('/pulls')) return Response.json({ pulls: [], groups: [], removed: [] });
      return Response.json({});
    }
    reads.push(path);
    if (new URL(path, 'http://inbox.test').pathname.endsWith('/pulls')) return Response.json(pullsRead);
    return Response.json({});
  }) as typeof fetch;
});

afterEach(async () => {
  if (!hasDom) return;
  if (root) await act(async () => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.replaceChildren();
  globalThis.fetch = savedFetch;
  resetMachineRoutes();
});

const settle = (ms = 20) =>
  act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });

let draw: () => ReactNode = () => null;
/** The control inside the scope its thread pane gives, with the window's outbox `outbox`. */
const scoped = (outbox: ReadonlyMap<string, OutboxView>, node: ReactNode) => <HeldScopeContext.Provider value={{ entries: outbox, shown: SHOWN, machine: LAPTOP, thread: THREAD }}>{node}</HeldScopeContext.Provider>;
async function mount(next: () => ReactNode) {
  draw = next;
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(draw());
  });
  await settle();
}
const redraw = async () => {
  await act(async () => root!.render(draw()));
  await settle();
};
const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
  await settle();
};

const having = (selector: string, words: string) => [...document.querySelectorAll<HTMLElement>(selector)].filter((el) => el.textContent?.includes(words));
/** Red: an error line, or any alert. */
const errorWith = (words: string) => having('.ib-error, .ib-prpop-err, [role="alert"]', words).length;
/** The thread's own held-write look, nowhere inside an error. */
const statusWith = (words: string) => having('.ib-delivered[data-outbox-line]', words).filter((el) => !el.closest('.ib-error, .ib-prpop-err, [role="alert"]')).length;
const postsTo = (end: string) => posts.filter((p) => p.path.endsWith(end));
const disabled = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!.disabled;

// ---- The permission card -------------------------------------------------------------------------------------------

/** The session started with Full permissions allowed, so the card offers them (one test). */
let fullOffered = false;
function question(revision: number): InboxQuestion {
  const asked = inboxPermissionQuestion({ session_id: 'ses_a', tool_name: 'Bash', tool_input: { command: 'bun run build' }, cwd: '/work/fern-api', permission_suggestions: [], permission_mode: 'default' }, { agent: 'Claude Code', folder: '/work/fern-api', fullPermissions: fullOffered });
  return {
    key: 'q1', position: 0, kind: 'question', prompt: asked.prompt, context: null,
    choices: asked.choices.map((label) => ({ label, description: null, recommended: false, settled: false })),
    recommendation: null, suggested_text: null, stopped: null, holds_up: [], asked_by_agent_id: null, orphaned: false,
    state: 'open', answer: null, revision, sent_revision: 0, picked_by: null, picked_at: null, sent_reply_id: null, message_id: CARD, superseded_by: null,
  } as unknown as InboxQuestion;
}
const cardMessage = (): InboxMessageWire => {
  const asked = inboxPermissionQuestion({ session_id: 'ses_a', tool_name: 'Bash', tool_input: { command: 'bun run build' }, cwd: '/work/fern-api', permission_suggestions: [], permission_mode: 'default' }, { agent: 'Claude Code', folder: '/work/fern-api' });
  return { id: CARD, project_id: 'prj_far', thread_id: THREAD, reply_to: THREAD, author: { kind: 'agent', host: 'claude-code', session: inboxPermissionSession('ses_a'), name: null }, subject: null, body: asked.body, created_at: '2026-11-20T10:15:00.000Z', resolved_at: null, idempotency_key: null, questions: [question(1)] } as unknown as InboxMessageWire;
};
const RUN = { state: 'waiting_answer', launch_id: 'lch_1', agent: 'claude-code', project: 'fern-api', folder: '/work/fern-api', since: '2026-11-20T10:01:00.000Z', again: false, stopped_by_person: false, cause: null } as unknown as InboxRun;

let changed = 0;
let outbox: ReadonlyMap<string, OutboxView> = new Map();
const card = () => scoped(outbox, <PermissionCard message={cardMessage()} time="10:15 AM" run={RUN} phone={false} newest arrived={false} followUp={null} terminal={null} fullUsed={false} machine={{ id: LAPTOP_ID, name: 'Laptop' }} onChanged={async () => void (changed += 1)} />);
async function mountCard() {
  changed = 0;
  outbox = new Map();
  await mount(card);
  await settle(ARM_MS + 50);
}

test.skipIf(!hasDom)('permission card, held: a status (not red), answers kept busy, a second press sends nothing; once Laptop took it, its reply goes once with the revision the pick answered', async () => {
  heldRoutes.set('/picks', 'kp');
  await mountCard();
  await click('[data-perm="once"]');
  expect(postsTo('/picks').length).toBe(1);
  expect(postsTo('/reply').length).toBe(0);
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(disabled('[data-perm="once"]')).toBe(true);
  expect(disabled('[data-perm="deny"]')).toBe(true);
  // A second press (a click on a disabled button does nothing; Deny too).
  await click('[data-perm="deny"]');
  expect(postsTo('/picks').length).toBe(1);

  outbox = new Map([['kp', entry('kp', 'delivered', `messages/${CARD}/picks`, { questions: [question(7)] })]]);
  await redraw();
  await settle();
  const replies = postsTo('/reply');
  expect(replies.length).toBe(1);
  expect(replies[0]!.body.questions).toEqual([{ key: 'q1', revision: 7 }]);
  expect(changed).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  // The window's next outbox read with the same entry: nothing again.
  outbox = new Map(outbox);
  await redraw();
  expect(postsTo('/reply').length).toBe(1);
  expect(changed).toBe(1);
});

test.skipIf(!hasDom)('permission card, refused on Laptop: said once in red, no reply, and the answers can be pressed again', async () => {
  heldRoutes.set('/picks', 'kp');
  await mountCard();
  await click('[data-perm="once"]');
  outbox = new Map([['kp', entry('kp', 'refused', `messages/${CARD}/picks`)]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(errorWith(REFUSED)).toBe(1);
  expect(postsTo('/reply').length).toBe(0);
  expect(disabled('[data-perm="once"]')).toBe(false);
});

test.skipIf(!hasDom)("permission card, a real error: the server's words in red, as before, and the answers usable again", async () => {
  failRoutes.set('/picks', { status: 409, error: 'This question was already answered.' });
  await mountCard();
  await click('[data-perm="once"]');
  expect(having('p.ib-error[role="alert"]', 'This question was already answered.').length).toBe(1);
  expect(statusWith('This question')).toBe(0);
  expect(disabled('[data-perm="once"]')).toBe(false);
});

test.skipIf(!hasDom)('permission card, Laptop never answers: the status stays and Stop still works; the card going away before the answer acts on nothing', async () => {
  heldRoutes.set('/picks', 'kp');
  await mountCard();
  await click('[data-perm="once"]');
  outbox = new Map([['kp', entry('kp', 'queued', `messages/${CARD}/picks`)]]);
  await redraw();
  await settle(100);
  expect(statusWith(SENDING)).toBe(1);
  expect(errorWith(SENDING)).toBe(0);
  expect(disabled('[data-run-stop]')).toBe(false);
  // The thread moved on (the card is gone), then Laptop took it: no reply from a card no one sees.
  await act(async () => root!.render(scoped(outbox, null)));
  outbox = new Map([['kp', entry('kp', 'delivered', `messages/${CARD}/picks`, { questions: [question(7)] })]]);
  await act(async () => root!.render(scoped(outbox, null)));
  await settle();
  expect(postsTo('/reply').length).toBe(0);
  expect(changed).toBe(0);
});

test.skipIf(!hasDom)("permission card, Full permissions held: the confirm's Cancel still goes back (the card is never stuck there), the answers stay busy, the reply goes once Laptop took it", async () => {
  heldRoutes.set('/picks', 'kp');
  fullOffered = true;
  await mountCard();
  await click('[data-perm-mode="full"]');
  expect(!!document.querySelector('[data-perm-confirm-full]')).toBe(true);
  await click('[data-perm-full-confirm]');
  expect(postsTo('/picks').length).toBe(1);
  expect(statusWith(SENDING)).toBe(1);
  expect(disabled('[data-perm-full-confirm]')).toBe(true);
  expect(disabled('[data-perm-confirm-full] .ib-ghost')).toBe(false);
  await click('[data-perm-confirm-full] .ib-ghost');
  expect(!!document.querySelector('[data-perm-confirm-full]')).toBe(false);
  expect(disabled('[data-perm="once"]')).toBe(true);
  expect(statusWith(SENDING)).toBe(1);
  outbox = new Map([['kp', entry('kp', 'delivered', `messages/${CARD}/picks`, { questions: [question(4)] })]]);
  await redraw();
  await settle();
  expect(postsTo('/reply').length).toBe(1);
  expect(postsTo('/picks').length).toBe(1);
});

test.skipIf(!hasDom)('permission card, a Deny with words held: Enter in its words again sends nothing more', async () => {
  heldRoutes.set('/picks', 'kp');
  await mountCard();
  await click('[data-perm="reason"]');
  const words = document.querySelector<HTMLTextAreaElement>('[data-perm-reason] textarea')!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(words, 'Build in the harbor folder.');
    words.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await click('[data-perm-deny-send]');
  expect(postsTo('/picks').length).toBe(1);
  expect(statusWith(SENDING)).toBe(1);
  await act(async () => void document.querySelector('[data-perm-reason] textarea')?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle();
  expect(postsTo('/picks').length).toBe(1);
});

test.skipIf(!hasDom)("permission card's own Stop, held: a status (not \"Stop did not work\"), Stop busy so a second press sends nothing, the answers still usable; once Laptop took it, read again once", async () => {
  heldRoutes.set('/stop', 'ks');
  await mountCard();
  await click('[data-run-stop]');
  expect(postsTo('/stop').length).toBe(1);
  expect(errorWith('Stop did not work')).toBe(0);
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(disabled('[data-run-stop]')).toBe(true);
  await click('[data-run-stop]');
  expect(postsTo('/stop').length).toBe(1);
  expect(disabled('[data-perm="once"]')).toBe(false);
  expect(changed).toBe(0);
  outbox = new Map([['ks', entry('ks', 'delivered', 'launch/lch_1/stop')]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(changed).toBe(1);
  expect(disabled('[data-run-stop]')).toBe(false);
  outbox = new Map(outbox);
  await redraw();
  expect(changed).toBe(1);
});

test.skipIf(!hasDom)("a coordinator chat's Stop sits in the reply box's slot, not on the run line; held for Laptop it stays there, busy, and the line says so", async () => {
  heldRoutes.set('/stop', 'ks');
  function Chat() {
    const [slot, setSlot] = useState<HTMLElement | null>(null);
    return (
      <>
        <RunStopPlace value={slot}>
          <div data-line="">
            <RunLine coordinatorChat run={WORKING} canOpen={false} machine={LAPTOP_ID} machineName="Laptop" onChanged={() => void changed++} />
          </div>
        </RunStopPlace>
        <RunStopSlot slot={setSlot} />
      </>
    );
  }
  changed = 0;
  await mount(() => scoped(new Map(), <Chat />));
  expect(document.querySelector('[data-line] [data-run-stop]')).toBeNull();
  expect(document.querySelector('[data-run-stop-slot] [data-run-stop]')?.getAttribute('aria-label')).toBe('Stop');
  await click('[data-run-stop]');
  expect(postsTo('/stop').length).toBe(1);
  expect(disabled('[data-run-stop-slot] [data-run-stop]')).toBe(true);
  expect(statusWith(SENDING)).toBe(1);
  expect(document.querySelector('[data-line]')?.textContent).toContain(SENDING);
});

test.skipIf(!hasDom)("permission card's own Stop refused on Laptop: said once in red, Stop usable again", async () => {
  heldRoutes.set('/stop', 'ks');
  await mountCard();
  await click('[data-run-stop]');
  outbox = new Map([['ks', entry('ks', 'refused', 'launch/lch_1/stop')]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(errorWith(REFUSED)).toBe(1);
  expect(changed).toBe(0);
  expect(disabled('[data-run-stop]')).toBe(false);
});

test.skipIf(!hasDom)("permission card's own Stop, a real error: \"Stop did not work; try again.\" in red, as before, and Stop usable again", async () => {
  failRoutes.set('/stop', { status: 500, error: 'The session did not stop.' });
  await mountCard();
  await click('[data-run-stop]');
  expect(having('p.ib-error[role="alert"]', 'Stop did not work; try again.').length).toBe(1);
  expect(statusWith('Stop did not work')).toBe(0);
  expect(disabled('[data-run-stop]')).toBe(false);
});

test.skipIf(!hasDom)("permission card's own Stop fails for real while an answer is held: Stop's words in red and the answer's status both stay, until Laptop took the answer", async () => {
  heldRoutes.set('/picks', 'kp');
  failRoutes.set('/stop', { status: 500, error: 'The session did not stop.' });
  await mountCard();
  await click('[data-perm="once"]');
  expect(statusWith(SENDING)).toBe(1);
  await click('[data-run-stop]');
  expect(having('p.ib-error[role="alert"]', 'Stop did not work; try again.').length).toBe(1);
  expect(statusWith(SENDING)).toBe(1);
  expect(disabled('[data-perm="once"]')).toBe(true);
  outbox = new Map([['kp', entry('kp', 'delivered', `messages/${CARD}/picks`, { questions: [question(7)] })]]);
  await redraw();
  await settle();
  expect(statusWith(SENDING)).toBe(0);
  expect(postsTo('/reply').length).toBe(1);
  expect(having('p.ib-error[role="alert"]', 'Stop did not work; try again.').length).toBe(1);
});

// ---- A run line's Stop ---------------------------------------------------------------------------------------------

const WORKING = { ...RUN, state: 'working' } as InboxRun;
const runLine = () => scoped(outbox, <RunLine run={WORKING} canOpen={false} machine={LAPTOP_ID} machineName="Laptop" onChanged={() => void (changed += 1)} />);

test.skipIf(!hasDom)('Stop, held: a status where its error goes, Stop kept busy (a second press sends nothing); once Laptop took it, the run is read again once', async () => {
  heldRoutes.set('/stop', 'ks');
  changed = 0;
  outbox = new Map();
  await mount(runLine);
  await click('[data-run-stop]');
  expect(postsTo('/stop').length).toBe(1);
  expect(!!document.querySelector('[data-run-error]')).toBe(false);
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(changed).toBe(0);
  expect(disabled('[data-run-stop]')).toBe(true);
  await click('[data-run-stop]');
  expect(postsTo('/stop').length).toBe(1);

  outbox = new Map([['ks', entry('ks', 'delivered', 'launch/lch_1/stop')]]);
  await redraw();
  expect(statusWith(SENDING)).toBe(0);
  expect(changed).toBe(1);
  expect(disabled('[data-run-stop]')).toBe(false);
  outbox = new Map(outbox);
  await redraw();
  expect(changed).toBe(1);
});

test.skipIf(!hasDom)('Stop refused on Laptop: said once in red on the run line, and Stop usable again', async () => {
  heldRoutes.set('/stop', 'ks');
  changed = 0;
  outbox = new Map();
  await mount(runLine);
  await click('[data-run-stop]');
  outbox = new Map([['ks', entry('ks', 'refused', 'launch/lch_1/stop')]]);
  await redraw();
  expect(document.querySelector('[data-run-error]')?.textContent).toBe(REFUSED);
  expect(errorWith(REFUSED)).toBe(1);
  expect(changed).toBe(0);
  expect(disabled('[data-run-stop]')).toBe(false);
});

test.skipIf(!hasDom)("Stop, a real error: the run line's red error, as before, and Stop usable again", async () => {
  failRoutes.set('/stop', { status: 500, error: 'The session did not stop.' });
  changed = 0;
  outbox = new Map();
  await mount(runLine);
  await click('[data-run-stop]');
  expect(document.querySelector('p.ib-error[role="alert"][data-run-error]')?.textContent).toBe('The session did not stop.');
  expect(disabled('[data-run-stop]')).toBe(false);
});

test.skipIf(!hasDom)('Stop held, then the run line gone: Laptop taking it later acts on nothing', async () => {
  heldRoutes.set('/stop', 'ks');
  changed = 0;
  outbox = new Map();
  await mount(runLine);
  await click('[data-run-stop]');
  await act(async () => root!.render(scoped(outbox, null)));
  outbox = new Map([['ks', entry('ks', 'delivered', 'launch/lch_1/stop')]]);
  await act(async () => root!.render(scoped(outbox, null)));
  await settle();
  expect(changed).toBe(0);
  expect(postsTo('/stop').length).toBe(1);
});

// ---- Send to another session ---------------------------------------------------------------------------------------

const LIVE = { serverSession: 's', home: '/home/me', project: { id: 'prj_far', key: 'fern-api-abcdef', name: 'fern-api', root: '/work/fern-api', created_at: '2026-11-20T09:00:00.000Z' }, sessions: [{ host: 'claude-code', session: 'ses_b', label: 'Harbor', started_at: '2026-11-20T09:30:00.000Z' }] } as unknown as LiveSessionsModel;
let moved = 0;
let reloads = 0;
const sendTo = () => scoped(outbox, <SendToAnotherSession messageId={REPLY} ended={{ host: 'claude-code', session: 'ses_a' }} project="fern-api" live={LIVE} onReload={async () => void (reloads += 1)} onMoved={async () => void (moved += 1)} />);
async function openSendTo() {
  moved = 0;
  reloads = 0;
  outbox = new Map();
  await mount(sendTo);
  await click('[data-readdress-open]');
}
const pressEnterOnRadio = async () => {
  await act(async () => document.querySelector<HTMLInputElement>('[data-readdress-session] input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
  await settle();
};

test.skipIf(!hasDom)('Send to another session, held: a status (not red), Send busy, Enter on the session sends nothing again; Cancel and open again keep the status; once Laptop took it, moved once', async () => {
  heldRoutes.set('/to', 'km');
  await openSendTo();
  await click('[data-readdress-send]');
  expect(postsTo('/to').length).toBe(1);
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(disabled('[data-readdress-send]')).toBe(true);
  await pressEnterOnRadio();
  expect(postsTo('/to').length).toBe(1);
  // Cancel, then open again: Send is still busy, and the status still says why.
  await click('.ib-route-acts .ib-ghost');
  await click('[data-readdress-open]');
  expect(disabled('[data-readdress-send]')).toBe(true);
  expect(statusWith(SENDING)).toBe(1);

  outbox = new Map([['km', entry('km', 'delivered', `messages/${REPLY}/to`)]]);
  await redraw();
  expect(moved).toBe(1);
  expect(!!document.querySelector('[data-readdress-choice]')).toBe(false);
  outbox = new Map(outbox);
  await redraw();
  expect(moved).toBe(1);
});

test.skipIf(!hasDom)('Send to another session refused on Laptop: said once in red in the form, nothing moved, Send usable again', async () => {
  heldRoutes.set('/to', 'km');
  await openSendTo();
  await click('[data-readdress-send]');
  outbox = new Map([['km', entry('km', 'refused', `messages/${REPLY}/to`)]]);
  await redraw();
  expect(having('.ib-route-error[role="alert"]', REFUSED).length).toBe(1);
  expect(errorWith(REFUSED)).toBe(1);
  expect(moved).toBe(0);
  expect(disabled('[data-readdress-send]')).toBe(false);
});

test.skipIf(!hasDom)('Send to another session, a real error: its red line as before, the sessions read again, Send usable again', async () => {
  failRoutes.set('/to', { status: 409, error: 'That session ended.' });
  await openSendTo();
  const before = reloads;
  await click('[data-readdress-send]');
  expect(having('.ib-route-error[role="alert"]', 'That session ended.').length).toBe(1);
  expect(reloads).toBe(before + 1);
  expect(disabled('[data-readdress-send]')).toBe(false);
});

test.skipIf(!hasDom)('Send to another session held, then the form gone: Laptop taking it later moves nothing here', async () => {
  heldRoutes.set('/to', 'km');
  await openSendTo();
  await click('[data-readdress-send]');
  await act(async () => root!.render(scoped(outbox, null)));
  outbox = new Map([['km', entry('km', 'delivered', `messages/${REPLY}/to`)]]);
  await act(async () => root!.render(scoped(outbox, null)));
  await settle();
  expect(moved).toBe(0);
  expect(postsTo('/to').length).toBe(1);
});

// ---- A thread's PRs ------------------------------------------------------------------------------------------------

let answers: unknown[] = [];
const pullsCard = () => scoped(outbox, <PullsCard threadId={THREAD} answer={{ pulls: [], groups: [], removed: [] }} onAnswer={(next) => void answers.push(next)} sheet={false} onClose={() => {}} />);
const typeRef = async (value: string) => {
  const field = document.querySelector<HTMLInputElement>('[data-pr-add-input]')!;
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  await act(async () => {
    setter.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const fieldText = () => document.querySelector<HTMLInputElement>('[data-pr-add-input]')!.value;

test.skipIf(!hasDom)("a thread's PRs, held: a status (not red, the field not marked invalid), Add busy; typing keeps the status; once Laptop took it, its answer is the list once and the field clears", async () => {
  heldRoutes.set('/pulls', 'kr');
  answers = [];
  outbox = new Map();
  await mount(pullsCard);
  await typeRef('harbor/fern-api#12');
  await click('[data-pr-add]');
  expect(postsTo('/pulls').length).toBe(1);
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(document.querySelector('[data-pr-add-input]')!.getAttribute('aria-invalid')).toBeNull();
  expect(disabled('[data-pr-add]')).toBe(true);
  await act(async () => document.querySelector<HTMLFormElement>('.ib-prpop-add')!.requestSubmit());
  await settle();
  expect(postsTo('/pulls').length).toBe(1);
  await typeRef('harbor/fern-api#12 ');
  expect(statusWith(SENDING)).toBe(1);
  await typeRef('harbor/fern-api#12');
  expect(answers.length).toBe(0);

  outbox = new Map([['kr', entry('kr', 'delivered', `threads/${THREAD}/pulls`, { pulls: [], groups: [], removed: [] })]]);
  await redraw();
  expect(answers.length).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  expect(fieldText()).toBe('');
  outbox = new Map(outbox);
  await redraw();
  expect(answers.length).toBe(1);
});

test.skipIf(!hasDom)("a thread's PRs refused on Laptop: said once in red, the words kept in the field, Add usable again", async () => {
  heldRoutes.set('/pulls', 'kr');
  answers = [];
  outbox = new Map();
  await mount(pullsCard);
  await typeRef('harbor/fern-api#12');
  await click('[data-pr-add]');
  outbox = new Map([['kr', entry('kr', 'refused', `threads/${THREAD}/pulls`)]]);
  await redraw();
  expect(having('[data-pr-error][role="alert"]', REFUSED).length).toBe(1);
  expect(errorWith(REFUSED)).toBe(1);
  expect(answers.length).toBe(0);
  expect(fieldText()).toBe('harbor/fern-api#12');
  expect(disabled('[data-pr-add]')).toBe(false);
});

test.skipIf(!hasDom)("a thread's PRs, a real error: the server's words in red, as before", async () => {
  failRoutes.set('/pulls', { status: 400, error: 'validation_error: Not a pull request link.' });
  answers = [];
  outbox = new Map();
  await mount(pullsCard);
  await typeRef('fern');
  await click('[data-pr-add]');
  expect(having('[data-pr-error][role="alert"]', 'Not a pull request link.').length).toBe(1);
  expect(fieldText()).toBe('fern');
  expect(disabled('[data-pr-add]')).toBe(false);
});

test.skipIf(!hasDom)("a list row's PRs card (no thread pane around it, so no scope), held: the window's outbox settles it once Laptop took it, as in the thread", async () => {
  const { publishWindowOutbox } = await import('./windowOutbox');
  heldRoutes.set('/pulls', 'kr');
  answers = [];
  outbox = new Map();
  const rowCard = () => <PullsCard threadId={THREAD} answer={{ pulls: [], groups: [], removed: [] }} onAnswer={(next) => void answers.push(next)} sheet={false} onClose={() => {}} />;
  try {
    act(() => publishWindowOutbox(new Map()));
    await mount(rowCard);
    await typeRef('harbor/fern-api#12');
    await click('[data-pr-add]');
    expect(statusWith(SENDING)).toBe(1);
    expect(disabled('[data-pr-add]')).toBe(true);
    await act(async () => publishWindowOutbox(new Map([['kr', entry('kr', 'delivered', `threads/${THREAD}/pulls`, { pulls: [], groups: [], removed: [] })]])));
    await settle();
    expect(answers.length).toBe(1);
    expect(statusWith(SENDING)).toBe(0);
    expect(fieldText()).toBe('');
    expect(postsTo('/pulls').length).toBe(1);
  } finally {
    act(() => publishWindowOutbox(undefined));
  }
});

test.skipIf(!hasDom)("a thread's PRs held, then the card closed: Laptop taking it later acts on nothing in the card", async () => {
  heldRoutes.set('/pulls', 'kr');
  answers = [];
  outbox = new Map();
  await mount(pullsCard);
  await typeRef('harbor/fern-api#12');
  await click('[data-pr-add]');
  await act(async () => root!.render(scoped(outbox, null)));
  outbox = new Map([['kr', entry('kr', 'delivered', `threads/${THREAD}/pulls`, { pulls: [], groups: [], removed: [] })]]);
  await act(async () => root!.render(scoped(outbox, null)));
  await settle();
  expect(answers.length).toBe(0);
  expect(postsTo('/pulls').length).toBe(1);
});

/** The PRs card opened to add a PR and post the decisions on it (the ⋯ menu's "add, then post"). */
let posted: string[] = [];
let closed = 0;
let postNow = true;
const postCard = () => scoped(outbox, <PullsCard threadId={THREAD} answer={{ pulls: [], groups: [], removed: [] }} onAnswer={(next) => void answers.push(next)} sheet={false} onClose={() => void (closed += 1)} adding postOnAdd={postNow} onPost={(ref) => void posted.push(ref)} />);
const addedPull = () => {
  const parsed = parseInboxThreadPullRef('harbor/fern-api#12');
  if (!('key' in parsed)) throw new Error('ref');
  const pull = inboxThreadPullWire({ id: `${THREAD}:${parsed.key}`, project_id: 'prj_far', thread_id: THREAD, pull: parsed.key, url: parsed.url, added_by: { kind: 'person' }, added_at: '2026-11-20T10:55:00.000Z', state: 'open', title: 'Retry in the harbor client', base: 'main', head: 'retry', read_at: null } as Parameters<typeof inboxThreadPullWire>[0]);
  return { pulls: [pull], groups: inboxThreadPullGroups([pull]), removed: [] };
};

test.skipIf(!hasDom)("a thread's PRs held, its landing seen only through a whole outbox read (no answer): the list shown is not emptied, it is read again once", async () => {
  heldRoutes.set('/pulls', 'kr');
  answers = [];
  outbox = new Map();
  pullsRead = addedPull();
  const listed = () => scoped(outbox, <PullsCard threadId={THREAD} answer={addedPull()} onAnswer={(next) => void answers.push(next)} sheet={false} onClose={() => {}} />);
  await mount(listed);
  // With a PR listed, the field is the row's ⋯ › Add a PR.
  await click('[data-pr-more]');
  await click('[data-pr-menu-add]');
  await typeRef('harbor/fern-api#13');
  await click('[data-pr-add]');
  expect(statusWith(SENDING)).toBe(1);
  const pullReads = () => reads.filter((p) => new URL(p, 'http://inbox.test').pathname.endsWith('/pulls')).length;
  expect(pullReads()).toBe(0);
  // The window read the whole outbox after the Add, and it is gone from it: Laptop took it (no answer kept).
  outbox = outboxRead(new Map(), performance.now() + 1000);
  await redraw();
  await settle();
  expect(statusWith(SENDING)).toBe(0);
  expect(pullReads()).toBe(1);
  expect(answers.map((next) => (next as { pulls: unknown[] }).pulls.length)).toEqual([1]);
  outbox = outboxRead(new Map(), performance.now() + 2000);
  await redraw();
  expect(pullReads()).toBe(1);
  expect(answers.length).toBe(1);
});

async function addToPost() {
  heldRoutes.set('/pulls', 'kr');
  answers = [];
  posted = [];
  closed = 0;
  postNow = true;
  outbox = new Map();
  await mount(postCard);
  await typeRef('harbor/fern-api#12');
  await click('[data-pr-add]');
  expect(statusWith(SENDING)).toBe(1);
  expect(posted.length).toBe(0);
}

test.skipIf(!hasDom)('a PR added to post on it, held, the card still open for that: once Laptop took it, the post goes once', async () => {
  await addToPost();
  outbox = new Map([['kr', entry('kr', 'delivered', `threads/${THREAD}/pulls`, addedPull())]]);
  await redraw();
  expect(posted).toEqual(['harbor/fern-api#12']);
  expect(closed).toBe(1);
  outbox = new Map(outbox);
  await redraw();
  expect(posted.length).toBe(1);
});

test.skipIf(!hasDom)('a PR added to post on it, held, the card since open for something else: once Laptop took it, the list updates but no post opens and the card stays', async () => {
  await addToPost();
  postNow = false;
  await redraw();
  outbox = new Map([['kr', entry('kr', 'delivered', `threads/${THREAD}/pulls`, addedPull())]]);
  await redraw();
  expect(answers.length).toBe(1);
  expect(posted.length).toBe(0);
  expect(closed).toBe(0);
});

test.skipIf(!hasDom)("the window's outbox once its publisher (the thread panes) is gone: none, not the last one", async () => {
  const { usePublishWindowOutbox, useWindowOutbox } = await import('./windowOutbox');
  const Publisher = ({ map }: { map: ReadonlyMap<string, OutboxView> }) => (usePublishWindowOutbox(map), null);
  const Reader = () => {
    const value = useWindowOutbox();
    return <i data-window-outbox={value ? String(value.size) : 'none'} />;
  };
  const read = () => document.querySelector('[data-window-outbox]')!.getAttribute('data-window-outbox');
  const map = new Map([['kr', entry('kr', 'queued', `threads/${THREAD}/pulls`)]]);
  await mount(() => (
    <>
      <Publisher map={map} />
      <Reader />
    </>
  ));
  expect(read()).toBe('1');
  await act(async () => root!.render(<Reader />));
  await settle();
  expect(read()).toBe('none');
});

// ---- The saved line's Resume (compose/ResumeSession.tsx) -----------------------------------------------------------

const SAVED_THREAD = { thread_id: THREAD, project: LIVE.project, subject: 'Rate limit headers', thread_name: null, resolved_at: null, messages: [] } as unknown as Parameters<typeof SavedLine>[0]['thread'];
const SAVED_MESSAGE = { id: REPLY, thread_id: THREAD, project_id: 'prj_far', reply_to: THREAD, author: { kind: 'person' }, body: 'Yes.', created_at: '2026-11-20T10:40:00.000Z' } as unknown as InboxMessageWire;
let resumedReads = 0;
/** The reply's Take back, and whether one (or Send now) is on its way. */
let takeBackNow = { busy: false, press: () => {} };
const savedLine = () =>
  scoped(
    outbox,
    <SavedLine
      card
      message={SAVED_MESSAGE}
      delivered={{ state: 'saved', text: "Saved for OpenCode. That session has ended; it gets this only if it's resumed.", ended: true } as Parameters<typeof SavedLine>[0]['delivered']}
      name="OpenCode"
      ended={{ host: 'opencode', session: 'ses_a' }}
      taken={[]}
      thread={SAVED_THREAD}
      live={LIVE}
      resumable
      takeBack={takeBackNow}
      onReload={async () => {}}
      onMoved={async () => void (resumedReads += 1)}
    />,
  );

test.skipIf(!hasDom)("the saved line's Resume, held for Laptop: a status (not red), Resume busy so a second press sends nothing; once Laptop took it, the thread read again once", async () => {
  heldRoutes.set('/resume', 'kr');
  outbox = new Map();
  resumedReads = 0;
  takeBackNow = { busy: false, press: () => {} };
  await mount(savedLine);
  expect(disabled('[data-readdress-open]')).toBe(false);
  expect(disabled('[data-take-back]')).toBe(false);
  await click('[data-resume-saved]');
  expect(postsTo(`/messages/${REPLY}/resume`).length).toBe(1);
  expect(errorWith(SENDING)).toBe(0);
  expect(statusWith(SENDING)).toBe(1);
  expect(disabled('[data-resume-saved]')).toBe(true);
  await click('[data-resume-saved]');
  expect(postsTo(`/messages/${REPLY}/resume`).length).toBe(1);
  // One thing at a time: Send to another session and Take back are busy meanwhile.
  expect(disabled('[data-readdress-open]')).toBe(true);
  expect(disabled('[data-take-back]')).toBe(true);
  outbox = new Map([['kr', entry('kr', 'delivered', `messages/${REPLY}/resume`)]]);
  await redraw();
  expect(resumedReads).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  outbox = new Map(outbox);
  await redraw();
  expect(resumedReads).toBe(1);
});

test.skipIf(!hasDom)("the saved line's Resume refused on Laptop: said once in red, and Resume can be pressed again", async () => {
  heldRoutes.set('/resume', 'kr');
  outbox = new Map();
  await mount(savedLine);
  await click('[data-resume-saved]');
  outbox = new Map([['kr', entry('kr', 'refused', `messages/${REPLY}/resume`)]]);
  await redraw();
  expect(having('[data-resume-error][role="alert"]', REFUSED).length).toBe(1);
  expect(statusWith(SENDING)).toBe(0);
  expect(disabled('[data-resume-saved]')).toBe(false);
  expect(disabled('[data-readdress-open]')).toBe(false);
  expect(disabled('[data-take-back]')).toBe(false);
});

test.skipIf(!hasDom)("the saved line, a move held for Laptop: Resume is busy and sends nothing", async () => {
  heldRoutes.set('/to', 'km');
  outbox = new Map();
  takeBackNow = { busy: false, press: () => {} };
  await mount(savedLine);
  await click('[data-readdress-open]');
  await click('[data-readdress-send]');
  expect(postsTo('/to').length).toBe(1);
  await click('.ib-route-acts .ib-ghost');
  expect(disabled('[data-resume-saved]')).toBe(true);
  await click('[data-resume-saved]');
  expect(postsTo(`/messages/${REPLY}/resume`).length).toBe(0);
});

test.skipIf(!hasDom)("the saved line, a take-back on its way: Resume is busy", async () => {
  outbox = new Map();
  takeBackNow = { busy: true, press: () => {} };
  await mount(savedLine);
  expect(disabled('[data-resume-saved]')).toBe(true);
  takeBackNow = { busy: false, press: () => {} };
});
