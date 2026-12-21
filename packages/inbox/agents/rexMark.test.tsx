/**
 * The Rex status marks on agents' icons (agents/rexMark.tsx). What this catches: a state drawn as another, or its
 * words wrong or shown as visible text; a mark on an agent that has none (not started in Rex, a stale record): its
 * icon must be exactly today's; a mark that stays once its record is gone; motion under reduced motion (a change must
 * simply swap the mark); a mark that pops at page load; the sidebar's mark missing; a pile whose waiting marks do not
 * gather on its outer corner side by side, gather the done ones too, or cover its "+N" chip; a marked icon whose
 * tooltip does not open or does not name the agent and its state, a second tooltip beside a row tiles' or a control's
 * own, a press on the mark taken from its row (a linked machine's sidebar agent too), or tiles drawn again each time
 * keyboard focus shows and hides their tooltip.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. No server: the agents list is set.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxAgentsGroup, InboxMessageWire, InboxRexMark } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';
let reduce = false;
if (hasDom) {
  const query = (media: string) => ({ media, matches: media.includes('reduced-motion') ? reduce : false, addEventListener: () => {}, removeEventListener: () => {} });
  (window as unknown as { matchMedia: unknown }).matchMedia = query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = query;
  Element.prototype.animate = function () {
    const finished = Promise.resolve();
    return { currentTime: 0, playbackRate: 1, finished, playState: 'running', play() {}, pause() {}, cancel() {}, finish() {} } as unknown as Animation;
  } as typeof Element.prototype.animate;
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

const { HostMark } = (hasDom ? await import('../icons') : {}) as typeof import('../icons');
const { AgentMark } = (hasDom ? await import('./AgentMark') : {}) as typeof import('./AgentMark');
const motion = (hasDom ? await import('./motion') : {}) as typeof import('./motion');
const faces = (hasDom ? await import('./agentFaces') : {}) as typeof import('./agentFaces');
const { setInboxAgents } = (hasDom ? await import('../agentsList') : {}) as typeof import('../agentsList');
const { layoutRexPile, REX_MARK_WORDS } = (hasDom ? await import('./rexMark') : {}) as typeof import('./rexMark');
const { RowAgentTiles } = (hasDom ? await import('../components/RowAgents') : {}) as typeof import('../components/RowAgents');
const { ListRows } = (hasDom ? await import('../components/rowParts') : {}) as typeof import('../components/rowParts');
const { TooltipProvider } = (hasDom ? await import('@plannotator/ui/components/Tooltip') : {}) as typeof import('@plannotator/ui/components/Tooltip');
const { openAgentCards, openTooltips } = await import('../testing/tooltip');
const { CoordinatorMark } = (hasDom ? await import('../coordinator/CoordinatorMark') : {}) as typeof import('../coordinator/CoordinatorMark');
const { SwarmToButton } = (hasDom ? await import('../swarm/SwarmToButton') : {}) as typeof import('../swarm/SwarmToButton');
const { sideButtonFor } = (hasDom ? await import('../ask/sideButton') : {}) as typeof import('../ask/sideButton');
const { SentQuoteLine } = (hasDom ? await import('../components/ReplyQuote') : {}) as typeof import('../components/ReplyQuote');

let root: Root | null = null;
let realFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  reduce = false;
  realFetch = globalThis.fetch;
  globalThis.fetch = (async () => Response.json({ faces: {}, rev: 0 })) as unknown as typeof fetch;
  window.localStorage.clear();
  (motion as unknown as { agentMotionOptions: { simulatedDom: boolean } }).agentMotionOptions.simulatedDom = true;
  setInboxAgents(null);
  faces.resetAgentFaces();
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
  globalThis.fetch = realFetch;
  setInboxAgents(null);
  faces.resetAgentFaces();
});

const agent = (id: string, mark?: InboxRexMark): InboxAgent => ({ id, session: id, host: 'claude-code', project: { id: 'prj_bill', name: 'billing-svc' }, state: 'idle', waiting: 0, live: true, started_at: null, last_seen_at: null, ...(mark ? { rex_mark: mark } : {}) });
const list = (agents: InboxAgent[]): InboxAgentsGroup[] => [{ agents, total: agents.length, ended_today: 0 }];

function draw(node: React.ReactNode) {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
}
const settle = async () => {
  for (let i = 0; i < 4; i++) await act(async () => await new Promise((done) => setTimeout(done, 0)));
};

test.skipIf(!hasDom)('each status draws its own mark, named by the state words as its text alternative only (no words shown)', () => {
  const cases: [InboxRexMark, string, string][] = [
    [{ state: 'working' }, 'working', 'Working'],
    [{ state: 'blocked', kind: 'question' }, 'question', 'Asking a question'],
    [{ state: 'blocked', kind: 'permission' }, 'permission', 'Asking for permission'],
    [{ state: 'blocked', kind: 'auth' }, 'signin', 'Needs sign-in'],
    [{ state: 'done' }, 'done', 'Done'],
    [{ state: 'idle' }, 'idle', 'Idle'],
    [{ state: 'error' }, 'error', 'Stopped on an error'],
  ];
  setInboxAgents(list(cases.map(([mark], i) => agent(`ses_${i}`, mark))));
  const el = draw(
    <>
      {cases.map((_, i) => (
        <HostMark key={i} host="claude-code" agent={`ses_${i}`} />
      ))}
    </>,
  );
  const marks = [...el.querySelectorAll<HTMLElement>('.ib-rxm')];
  // Named by its words; never the browser's own `title` (the app's tooltip says them, below).
  expect(marks.map((m) => [m.dataset.rxState, m.getAttribute('aria-label'), m.hasAttribute('title'), m.getAttribute('role')])).toEqual(cases.map(([, state, words]) => [state, words, false, 'img']));
  // The mark sits inside the icon's own box (so every place that lays an icon out keeps its layout).
  expect(marks.every((m) => m.parentElement!.classList.contains('ib-mk'))).toBe(true);
  // Waiting kinds are the ones that wait (and gather in a pile).
  expect(marks.filter((m) => m.hasAttribute('data-rx-wait')).map((m) => m.dataset.rxState)).toEqual(['question', 'permission', 'signin']);
  expect(el.textContent).toBe('');
  expect(REX_MARK_WORDS.working).toBe('Working');
});

test.skipIf(!hasDom)('a mark that waits on the person always carries a sign: a pane waiting with no kind is no empty disc', () => {
  const kinds: InboxRexMark[] = [{ state: 'blocked' }, { state: 'blocked', kind: 'question' }, { state: 'blocked', kind: 'permission' }, { state: 'blocked', kind: 'auth' }];
  setInboxAgents(list(kinds.map((mark, i) => agent(`ses_${i}`, mark))));
  const el = draw(
    <>
      {kinds.map((_, i) => (
        <HostMark key={i} host="claude-code" agent={`ses_${i}`} />
      ))}
    </>,
  );
  const marks = [...el.querySelectorAll<HTMLElement>('.ib-rxm')];
  expect(marks.map((m) => [m.dataset.rxState, m.getAttribute('aria-label'), m.querySelectorAll('svg:not(.ib-rxm-shape) :is(path, circle)').length > 0])).toEqual([
    ['blocked', 'Waiting on you', true],
    ['question', 'Asking a question', true],
    ['permission', 'Asking for permission', true],
    ['signin', 'Needs sign-in', true],
  ]);
});

const wait = (ms: number) => act(async () => await new Promise((done) => setTimeout(done, ms)));
/** The pointer comes onto `target` and rests there (the mark's tooltip mounts in the task after, then opens). */
async function pointAt(target: Element) {
  await act(async () => {
    target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    target.dispatchEvent(new MouseEvent('mouseenter'));
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
  });
  await wait(300);
}
const hitOf = (el: Element) => el.querySelector<HTMLElement>('.ib-rxm-hit')!;

test.skipIf(!hasDom)('each kind of mark: pointing at its icon, the mark included, shows the agent and its state in one app tooltip, never the browser title', async () => {
  const cases: [InboxRexMark, string][] = [
    [{ state: 'working' }, 'Working'],
    [{ state: 'blocked', kind: 'question' }, 'Asking a question'],
    [{ state: 'blocked', kind: 'permission' }, 'Asking for permission'],
    [{ state: 'blocked', kind: 'auth' }, 'Needs sign-in'],
    [{ state: 'blocked' }, 'Waiting on you'],
    [{ state: 'done' }, 'Done'],
    [{ state: 'idle' }, 'Idle'],
    [{ state: 'error' }, 'Stopped on an error'],
  ];
  for (const [mark, words] of cases) {
    setInboxAgents(list([agent('ses_t', mark)]));
    const el = draw(
      <button type="button" data-row="">
        <HostMark host="claude-code" agent="ses_t" />
        Release notes
      </button>,
    );
    const shown = el.querySelector<HTMLElement>('.ib-rxm')!;
    expect([shown.getAttribute('aria-label'), shown.hasAttribute('title'), openTooltips()]).toEqual([words, false, []]);
    // One target over the icon and its mark (rexMark.css); the mark has none of its own.
    await pointAt(el.querySelector('.ib-mk-hit')!);
    expect([openTooltips(), el.querySelectorAll('[data-base-ui-tooltip-trigger]').length]).toEqual([[`Claude Code, ${words}`], 1]);
    act(() => root!.unmount());
    document.body.innerHTML = '';
  }
}, 30_000);

test.skipIf(!hasDom)("the sidebar's mark: pointing at it shows its words and no face picker, which opens once the pointer moves onto the face; a press on it is the face button's; keyboard focus on the button shows its words until Escape, which still reaches the window", async () => {
  setInboxAgents(list([agent('ses_s', { state: 'blocked', kind: 'permission' })]));
  const el = draw(<AgentMark id="ses_s" host="claude-code" name="Release notes" agent={{ id: 'ses_s', session: 'ses_s' }} />);
  const button = el.querySelector<HTMLElement>('[data-agent-icon="ses_s"]')!;
  const mark = button.querySelector<HTMLElement>('.ib-rxm')!;
  // Past the face button's edge the mark takes no pointer: a press there is still the sidebar row's.
  expect([hitOf(button).style.bottom, hitOf(button).style.right]).toEqual([`${-parseFloat(mark.style.bottom)}px`, `${-parseFloat(mark.style.getPropertyValue('--rx-r'))}px`]);
  await pointAt(hitOf(button));
  await act(async () => hitOf(button).dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })));
  await wait(600);
  expect([openTooltips(), button.hasAttribute('data-fan-open')]).toEqual([['Asking for permission'], false]);
  // From the mark onto the face: the picker opens after its dwell.
  await act(async () => button.querySelector('.am')!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' })));
  await wait(600);
  expect(button.hasAttribute('data-fan-open')).toBe(true);
  act(() => root!.unmount());
  document.body.innerHTML = '';

  // A click on the mark is a click on the face button: the picker.
  const pressed = draw(<AgentMark id="ses_s" host="claude-code" name="Release notes" agent={{ id: 'ses_s', session: 'ses_s' }} />);
  await act(async () => hitOf(pressed).click());
  expect(pressed.querySelector('[data-agent-icon="ses_s"]')!.hasAttribute('data-fan-open')).toBe(true);
  act(() => root!.unmount());
  document.body.innerHTML = '';

  const again = draw(<AgentMark id="ses_s" host="claude-code" name="Release notes" agent={{ id: 'ses_s', session: 'ses_s' }} />);
  const own = again.querySelector<HTMLElement>('[data-agent-icon="ses_s"]')!;
  // happy-dom matches :focus-visible for every focus: a keyboard focus.
  await act(async () => own.focus());
  await wait(50);
  expectFocusOn(own, "the sidebar's mark");
  expect(openTooltips()).toEqual(['Asking for permission']);
  let reached = null as boolean | null;
  const onKey = (event: KeyboardEvent) => void (reached = !event.defaultPrevented);
  window.addEventListener('keydown', onKey);
  await act(async () => own.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  window.removeEventListener('keydown', onKey);
  await wait(300);
  expect(reached).toBe(true);
  expect(openTooltips()).toEqual([]);
  expectFocusOn(own, 'Escape keeps focus');
});

test.skipIf(!hasDom)("a row's and a thread header's agent tiles: their name says each tile's state, two sessions of one agent only when both show it, and a list row drops a working tile's spin and its word; the card says what each agent does in both", async () => {
  setInboxAgents(list([agent('ses_p', { state: 'blocked', kind: 'permission' }), { ...agent('ses_x', { state: 'working' }), host: 'codex' }, agent('ses_w', { state: 'working' }), agent('ses_v', { state: 'working' })]));
  const claude = (session: string) => ({ host: 'claude-code', session, name: 'Claude Code' });
  // A list row never says Working (the mark is per-agent, not per-thread, so a working agent would spin on every row it
  // owns); a thread header, drawn outside the list, still does. The card is about the agent, so it says it in both.
  const cases: [{ host: string; session: string; name: string }[], { header: string; list: string }, string[]][] = [
    [[claude('ses_p'), { host: 'codex', session: 'ses_x', name: 'Codex' }], { header: 'Claude Code, Asking for permission and Codex, Working', list: 'Claude Code, Asking for permission and Codex' }, ['Claude Code, Asking for permission', 'Codex, Working']],
    [[claude('ses_w'), claude('ses_v')], { header: '2 Claude Code sessions, Working', list: '2 Claude Code sessions' }, ['Claude Code, Working', 'Claude Code, Working']],
    [[claude('ses_w'), claude('ses_p')], { header: '2 Claude Code sessions', list: '2 Claude Code sessions' }, ['Claude Code, Working', 'Claude Code, Asking for permission']],
  ];
  for (const [participants, said, cards] of cases) {
    for (const inList of [true, false]) {
      const want = inList ? said.list : said.header;
      const tiles = <RowAgentTiles participants={participants} agent={{ kind: 'agent', host: 'claude-code', session: participants[0]!.session, name: 'Claude Code' }} />;
      const el = draw(inList ? <ListRows>{tiles}</ListRows> : tiles);
      const named = el.querySelector<HTMLElement>('[data-row-agents]')!;
      expect(named.getAttribute('aria-label')).toBe(want);
      // In a list, a working-only tile draws no mark at all; outside it, the working arc is drawn.
      if (inList && want === said.list && !said.list.includes('Working')) expect([...el.querySelectorAll('.ib-rxm')].some((m) => (m as HTMLElement).dataset.rxState === 'working')).toBe(false);
      await pointAt(named);
      expect([openTooltips().length, openAgentCards()]).toEqual([1, cards]);
      act(() => root!.unmount());
      document.body.innerHTML = '';
    }
  }
  // Outside the list the working arc is still drawn (the identity-as-agent icon keeps it).
  const header = draw(<RowAgentTiles participants={[{ host: 'claude-code', session: 'ses_w', name: 'Claude Code' }]} agent={{ kind: 'agent', host: 'claude-code', session: 'ses_w', name: 'Claude Code' }} />);
  expect(header.querySelector<HTMLElement>('.ib-rxm')?.dataset.rxState).toBe('working');
});

test.skipIf(!hasDom)('a working mark is dropped on a thread-list row (per-agent, not per-thread) but the sidebar Agents list keeps its spin', async () => {
  setInboxAgents(list([agent('ses_w', { state: 'working' })]));
  // A list row (ListRows): the working agent draws no mark at all, its face alone stands for it.
  const row = draw(
    <ListRows>
      <HostMark host="claude-code" agent="ses_w" />
    </ListRows>,
  );
  expect(row.querySelector('.ib-rxm')).toBeNull();
  act(() => root!.unmount());
  document.body.innerHTML = '';
  // The sidebar's Agents list (statusMarks): the whole icon is the agent, so the working arc stays.
  const side = draw(<AgentMark id="ses_w" host="claude-code" name="Review" agent={{ id: 'ses_w', session: 'ses_w' }} statusMarks />);
  const mark = side.querySelector<HTMLElement>('.ib-rxm')!;
  expect([mark.dataset.rxState, !!mark.querySelector('.ib-rxm-arc')]).toEqual(['working', true]);
  // Its other marks (done, waiting) still show on a list row.
  act(() => root!.unmount());
  document.body.innerHTML = '';
  setInboxAgents(list([agent('ses_d', { state: 'done' }), agent('ses_q', { state: 'blocked', kind: 'question' })]));
  const kept = draw(
    <ListRows>
      <HostMark host="claude-code" agent="ses_d" />
      <HostMark host="claude-code" agent="ses_q" />
    </ListRows>,
  );
  expect([...kept.querySelectorAll<HTMLElement>('.ib-rxm')].map((m) => m.dataset.rxState)).toEqual(['done', 'question']);
});

test.skipIf(!hasDom)("a coordinator's held thread that needs you: its words say it once, and its mark opens no tooltip of its own", async () => {
  const el = draw(<CoordinatorMark mark="question" seed="thr_a" />);
  const mark = el.querySelector<HTMLElement>('.ib-rxm')!;
  expect([mark.getAttribute('aria-hidden'), el.querySelectorAll('[aria-label]').length, el.querySelector('.ib-sr')?.textContent]).toEqual(['true', 0, 'Needs you']);
  await pointAt(mark);
  expect(openTooltips()).toEqual([]);
});

test.skipIf(!hasDom)("in a list row, pointing straight at a tile's mark shows the tiles' one tooltip, the agent and its state; no tile has one of its own", async () => {
  setInboxAgents(list([agent('ses_p', { state: 'blocked', kind: 'permission' })]));
  const el = draw(
    <TooltipProvider>
      <ListRows>
        <RowAgentTiles participants={[{ host: 'claude-code', session: 'ses_p', name: 'Claude Code' }]} agent={{ kind: 'agent', host: 'claude-code', session: 'ses_p', name: 'Claude Code' }} />
      </ListRows>
    </TooltipProvider>,
  );
  expect(el.querySelector('.ib-mk-hit')).toBeNull();
  await pointAt(hitOf(el));
  expect([openTooltips().length, openAgentCards()]).toEqual([1, ['Claude Code, Asking for permission']]);
});

test.skipIf(!hasDom)("a row's agent tiles shown and hidden by keyboard focus on the row are not drawn again each time", async () => {
  setInboxAgents(list([agent('ses_p', { state: 'blocked', kind: 'permission' })]));
  const el = draw(
    <ListRows>
      <button type="button" data-row="">
        <RowAgentTiles participants={[{ host: 'claude-code', session: 'ses_p', name: 'Claude Code' }]} agent={{ kind: 'agent', host: 'claude-code', session: 'ses_p', name: 'Claude Code' }} />
      </button>
    </ListRows>,
  );
  const row = el.querySelector<HTMLElement>('[data-row]')!;
  await act(async () => row.focus());
  await wait(50);
  expect(openAgentCards()).toEqual(['Claude Code, Asking for permission']);
  const tiles = el.querySelector('[data-row-agents]');
  await act(async () => row.blur());
  await wait(300);
  expect(openTooltips()).toEqual([]);
  await act(async () => row.focus());
  await wait(50);
  expect([openAgentCards(), el.querySelector('[data-row-agents]') === tiles]).toEqual([['Claude Code, Asking for permission'], true]);
});

test.skipIf(!hasDom)("a linked machine's agent whose face cannot be picked here: its sidebar mark still shows its words, and a press on the mark is its row's", async () => {
  setInboxAgents(list([agent('ses_l', { state: 'working' })]));
  let opened = 0;
  const el = draw(
    <div className="ib-sbagent">
      <button type="button" className="ib-proj" onClick={() => opened++}>
        Release notes
      </button>
      <AgentMark id="ses_l" host="claude-code" name="Release notes" agent={{ id: 'ses_l', session: 'ses_l' }} picks="none" />
    </div>,
  );
  const icon = el.querySelector<HTMLElement>('[data-agent-icon="ses_l"]')!;
  expect(icon.dataset.picks).toBe('none');
  await pointAt(hitOf(icon));
  expect(openTooltips()).toEqual(['Working']);
  await act(async () => hitOf(icon).click());
  expect(opened).toBe(1);
});

test.skipIf(!hasDom)('a control whose own tooltip names its agents (the swarm To button, a sent quote) holds icons with no tooltip of their own', () => {
  setInboxAgents(list([agent('ses_p', { state: 'blocked', kind: 'permission' })]));
  const message = { id: 'msg_a', thread_id: 'thr_a', author: { kind: 'agent', host: 'claude-code', session: 'ses_p', name: 'Claude Code' }, body: 'Ready to ship.', created_at: '2026-12-14T10:00:00Z' } as unknown as InboxMessageWire;
  const el = draw(
    <>
      <SwarmToButton marks={[{ host: 'claude-code', agent: 'ses_p', key: 'ses_p' }]} on={false} open={false} onClick={() => {}} ariaLabel="To: Claude Code. Change" tip="Claude Code" />
      <SentQuoteLine message={message} phone={false} onJump={() => {}} />
    </>,
  );
  // The quote's icon is still (inside a thread no message mark moves): the To button's mark alone.
  expect([el.querySelectorAll('.ib-rxm').length, el.querySelectorAll('.ib-mk-hit').length]).toEqual([1, 0]);
});

test.skipIf(!hasDom)("an agent with no mark (not started in Rex, or its record stale) has exactly today's icon; a mark goes when its record does", () => {
  const plain = draw(<HostMark host="claude-code" agent="ses_a" />).innerHTML;
  act(() => root!.unmount());
  document.body.innerHTML = '';
  setInboxAgents(list([agent('ses_a'), agent('ses_b', { state: 'working' })]));
  const el = draw(
    <>
      <HostMark host="claude-code" agent="ses_a" />
      <HostMark host="claude-code" />
      <HostMark host="claude-code" agent="ses_b" />
    </>,
  );
  const [a, kind, b] = [...el.children] as HTMLElement[];
  expect(a!.outerHTML).toBe(plain);
  expect(kind!.querySelector('.ib-rxm')).toBeNull();
  expect(b!.querySelector('.ib-rxm')).not.toBeNull();
  // The next list has no record for it (stale, or not in Rex any more): today's icon again.
  act(() => setInboxAgents(list([agent('ses_a'), agent('ses_b')])));
  expect(el.querySelector('.ib-rxm')).toBeNull();
  expect((el.children[2] as HTMLElement).outerHTML).toBe(plain);
});

test.skipIf(!hasDom)('at rest when a page loads; a change arrives, and an answered wait pops with a check as the next one comes in', async () => {
  setInboxAgents(list([agent('ses_a', { state: 'blocked', kind: 'permission' })]));
  const el = draw(<HostMark host="claude-code" agent="ses_a" />);
  expect(el.querySelector('[data-rx-arrive]')).toBeNull();
  act(() => setInboxAgents(list([agent('ses_a', { state: 'working' })])));
  const out = el.querySelector<HTMLElement>('.ib-rxm-l[data-rx-out]')!;
  expect(out.dataset.rxOut).toBe('answered');
  // The going mark keeps its shape, with the check for a glyph.
  expect(out.dataset.rx).toBe('permission');
  expect(el.querySelector<HTMLElement>('.ib-rxm-l:not([data-rx-out])')!.dataset.rxArrive).toBe('late');
  act(() => setInboxAgents(list([agent('ses_a', { state: 'blocked', kind: 'question' })])));
  expect(el.querySelector<HTMLElement>('.ib-rxm-l:not([data-rx-out])')!.dataset.rxArrive).toBe('now');
});

test.skipIf(!hasDom)('reduced motion: a change simply swaps the mark (nothing arrives, nothing goes), and a pile never spreads', () => {
  reduce = true;
  setInboxAgents(list([agent('ses_a', { state: 'blocked', kind: 'question' })]));
  const el = draw(<HostMark host="claude-code" agent="ses_a" />);
  act(() => setInboxAgents(list([agent('ses_a', { state: 'done' })])));
  expect(el.querySelectorAll('.ib-rxm-l')).toHaveLength(1);
  expect(el.querySelector('[data-rx-arrive], [data-rx-out]')).toBeNull();
  expect(el.querySelector<HTMLElement>('.ib-rxm')!.dataset.rxState).toBe('done');
});

test.skipIf(!hasDom)("the sidebar's mark: on its animated icon's corner, in the sidebar's place; none for an agent not in Rex", async () => {
  setInboxAgents(list([agent('ses_a', { state: 'blocked', kind: 'auth' }), agent('ses_b')]));
  const el = draw(
    <div className="ib-sbagent">
      <AgentMark id="ses_a" host="claude-code" name="a" agent={{ id: 'ses_a', session: 'ses_a' }} />
      <AgentMark id="ses_b" host="claude-code" name="b" agent={{ id: 'ses_b', session: 'ses_b' }} />
    </div>,
  );
  await settle();
  const [a, b] = [...el.querySelectorAll<HTMLElement>('.am-btn')];
  const mark = a!.querySelector<HTMLElement>(':scope > .ib-rxm')!;
  expect(mark.dataset.rxState).toBe('signin');
  expect(mark.hasAttribute('data-rx-side')).toBe(true);
  expect(mark.dataset.rxSize).toBe('24');
  expect(b!.querySelector('.ib-rxm')).toBeNull();
});

/** Lay a pile's tiles out as a browser would: each tile `width` wide, overlapping by `overlap`. */
function layOut(pile: HTMLElement, width: number, overlap: number) {
  const tiles = [...pile.children] as HTMLElement[];
  tiles.forEach((tile, i) => {
    Object.defineProperty(tile, 'offsetLeft', { configurable: true, get: () => i * (width - overlap) });
    Object.defineProperty(tile, 'offsetWidth', { configurable: true, get: () => width });
  });
}

test.skipIf(!hasDom)("a pile: while one waits, its tiles spread 2 px each and the waiting marks gather on its outer corner side by side; the others stay on their tiles", () => {
  setInboxAgents(list([agent('s1', { state: 'blocked', kind: 'question' }), agent('s2', { state: 'done' }), agent('s3', { state: 'blocked', kind: 'permission' }), agent('s4')]));
  const el = draw(
    <span className="ib-ss-pile">
      {['s1', 's2', 's3', 's4'].map((s) => (
        <HostMark key={s} host="claude-code" agent={s} />
      ))}
    </span>,
  );
  const pile = el.querySelector<HTMLElement>('.ib-ss-pile')!;
  layOut(pile, 16, 4);
  layoutRexPile(pile);
  const tiles = [...pile.children] as HTMLElement[];
  expect(tiles.map((t) => t.style.left)).toEqual(['0px', '2px', '4px', '6px']);
  const dx = (s: number) => tiles[s]!.querySelector<HTMLElement>('.ib-rxm')?.style.getPropertyValue('--rx-dx') ?? null;
  // The last tile's corner is 3 tiles of 12 px and 3 spreads of 2 px past the first's: the first waiting mark there,
  // the next one 12 px (a 16 px pile's step) to its left.
  expect(dx(0)).toBe(`${3 * 12 + 3 * 2}px`);
  expect(dx(2)).toBe(`${12 + 2 - 12}px`);
  // Done stays on its own tile; the fourth agent has no mark at all.
  expect(dx(1)).toBe('');
  expect(dx(3)).toBeNull();

  // Nobody waits any more: no spread, every mark on its own tile.
  act(() => setInboxAgents(list([agent('s1', { state: 'working' }), agent('s2', { state: 'done' }), agent('s3', { state: 'idle' }), agent('s4')])));
  layoutRexPile(pile);
  expect(tiles.map((t) => t.style.left)).toEqual(['', '', '', '']);
  expect([dx(0), dx(2)]).toEqual(['', '']);

  // Reduced motion: the marks still gather, the tiles never spread.
  reduce = true;
  act(() => setInboxAgents(list([agent('s1', { state: 'blocked', kind: 'question' }), agent('s2'), agent('s3'), agent('s4', { state: 'blocked', kind: 'auth' })])));
  layoutRexPile(pile);
  expect(tiles.map((t) => t.style.left)).toEqual(['', '', '', '']);
  expect([dx(0), dx(3)]).toEqual([`${3 * 12}px`, '-12px']);
});

test.skipIf(!hasDom)('a row\'s pile with a "+N" chip: the gathered marks move left until they clear it', () => {
  setInboxAgents(list([agent('s1', { state: 'blocked', kind: 'question' }), agent('s2', { state: 'blocked', kind: 'permission' })]));
  const el = draw(
    <span className="ib-atiles">
      {['s1', 's2'].map((s) => (
        <span className="ib-atile" key={s}>
          <HostMark host="claude-code" agent={s} />
        </span>
      ))}
      <span className="ib-atile ib-atmore">+3</span>
    </span>,
  );
  const pile = el.querySelector<HTMLElement>('.ib-atiles')!;
  layOut(pile, 20, 5);
  const chip = pile.querySelector<HTMLElement>('.ib-atmore')!;
  chip.getBoundingClientRect = () => ({ left: 40, right: 60, top: 0, bottom: 20, width: 20, height: 20, x: 40, y: 0, toJSON() {} }) as DOMRect;
  // As drawn before the move: the first gathered mark's right edge 4 px into the chip.
  const marks = [...pile.querySelectorAll<HTMLElement>('.ib-rxm')];
  marks[0]!.getBoundingClientRect = () => ({ left: 29, right: 44, top: 0, bottom: 20, width: 15, height: 15, x: 29, y: 0, toJSON() {} }) as DOMRect;
  marks[1]!.getBoundingClientRect = () => ({ left: 14, right: 29, top: 0, bottom: 20, width: 15, height: 15, x: 14, y: 0, toJSON() {} }) as DOMRect;
  layoutRexPile(pile);
  // Before the chip: 17 px (15 + one 2 px spread) for the first, -15 for the second; then both 5 px left (4 + 1 of air).
  expect(marks.map((m) => m.style.getPropertyValue('--rx-dx'))).toEqual(['12px', '-20px']);
  // The chip is in the pile: it spreads with the tiles (2 px for each of the two before it).
  expect(chip.style.left).toBe('4px');
});

test.skipIf(!hasDom)("a row's pile with a '+N' chip: a mark that stays on its tile moves left only if it reaches the chip", () => {
  setInboxAgents(list([agent('s1', { state: 'working' }), agent('s2', { state: 'done' })]));
  const el = draw(
    <span className="ib-atiles">
      {['s1', 's2'].map((s) => (
        <span className="ib-atile" key={s}>
          <HostMark host="claude-code" agent={s} />
        </span>
      ))}
      <span className="ib-atile ib-atmore">+3</span>
    </span>,
  );
  const pile = el.querySelector<HTMLElement>('.ib-atiles')!;
  layOut(pile, 20, 5);
  const chip = pile.querySelector<HTMLElement>('.ib-atmore')!;
  chip.getBoundingClientRect = () => ({ left: 30, right: 50, top: 0, bottom: 20, width: 20, height: 20, x: 30, y: 0, toJSON() {} }) as DOMRect;
  const marks = [...pile.querySelectorAll<HTMLElement>('.ib-rxm')];
  marks[0]!.getBoundingClientRect = () => ({ left: 11, right: 23, top: 0, bottom: 20, width: 12, height: 12, x: 11, y: 0, toJSON() {} }) as DOMRect;
  marks[1]!.getBoundingClientRect = () => ({ left: 26, right: 38, top: 0, bottom: 20, width: 12, height: 12, x: 26, y: 0, toJSON() {} }) as DOMRect;
  layoutRexPile(pile);
  // Nobody waits: no spread; the first stays put, the second clears the chip by 1 px.
  expect(chip.style.left).toBe('');
  expect(marks.map((m) => m.style.getPropertyValue('--rx-dx'))).toEqual(['', '-9px']);
});

test.skipIf(!hasDom)("the selection bar's Ask icon never shows its agent's state", () => {
  act(() => setInboxAgents(list([agent('ses_busy', { state: 'working' } as InboxRexMark)])));
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<><i id="row"><HostMark host="claude-code" agent="ses_busy" /></i><i id="bar">{sideButtonFor('claude-code', 'ses_busy').icon}</i></>));
  expect(host.querySelector('#row .ib-rxm')).not.toBeNull();
  expect(host.querySelector('#bar .ib-mk')).not.toBeNull();
  expect(host.querySelector('#bar .ib-rxm')).toBeNull();
});

test.skipIf(!hasDom)('a hidden tab and a covered list independently hold waiting marks and working rings, including focus pops', () => {
  const original = Object.getOwnPropertyDescriptor(document, 'hidden');
  function hidden(value: boolean) {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }
  try {
    hidden(true);
    const host = draw(<><CoordinatorMark mark="question" seed="one" /><CoordinatorMark mark="working" seed="two" /></>);
    const mark = host.querySelector<HTMLElement>('.ib-rxm')!;
    const layer = mark.querySelector('[data-rx]')!;
    const ring = host.querySelector<HTMLElement>('.ib-co-ring')!;
    expect(mark.hasAttribute('data-rx-off')).toBe(true);
    expect(ring.style.animationPlayState).toBe('paused');
    motion.coverAgentMarks(host, true);
    hidden(false);
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(layer.hasAttribute('data-rx-pop')).toBe(false);
    expect(ring.style.animationPlayState).toBe('paused');
    motion.coverAgentMarks(host, false);
    expect(mark.hasAttribute('data-rx-off')).toBe(false);
    expect(ring.style.animationPlayState).toBe('');
    act(() => { window.dispatchEvent(new Event('focus')); });
    expect(layer.hasAttribute('data-rx-pop')).toBe(true);
    expect(mark.querySelector('[data-rx]')).toBe(layer);
  } finally {
    if (original) Object.defineProperty(document, 'hidden', original);
    else Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  }
});

test.skipIf(!hasDom)('a fresh poll leaves the sidebar face alone while its own status still changes', () => {
  const session = 'ses_poll';
  const show = (state: 'working' | 'done', seen: string) => {
    const current = { ...agent(session, { state }), last_seen_at: seen };
    setInboxAgents(list([current]));
    return <AgentMark id={session} host="claude-code" name="Review" agent={current} statusMarks />;
  };
  const host = draw(show('working', '2026-12-15T08:00:00Z'));
  const mark = host.querySelector<HTMLElement>('.ib-rxm')!;
  const arc = mark.querySelector('.ib-rxm-arc');
  expect(arc).not.toBeNull();
  act(() => root!.render(show('working', '2026-12-15T08:00:01Z')));
  expect(mark.querySelector('.ib-rxm-arc')).toBe(arc);
  act(() => root!.render(show('done', '2026-12-15T08:00:02Z')));
  expect(mark.dataset.rxState).toBe('done');
});

test.skipIf(!hasDom)('status loops only move the art, hold their phase under a cover and release their clocks on exit', () => {
  const original = Element.prototype.animate;
  const states = new Map<Animation, string>();
  const tracks: { target: Element; frames: Keyframe[]; options: KeyframeAnimationOptions }[] = [];
  Element.prototype.animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) {
    const a = original.call(this, frames, options);
    if (options.iterations === Infinity && this.closest('.ib-rxm')) {
      tracks.push({ target: this, frames, options });
      states.set(a, 'live');
      a.pause = () => { states.set(a, 'paused'); };
      a.play = () => { states.set(a, 'live'); };
      a.cancel = () => { states.set(a, 'released'); };
    }
    return a;
  } as typeof original;
  try {
    const marks: InboxRexMark[] = [{ state: 'working' }, { state: 'blocked' }, { state: 'blocked', kind: 'question' },
      { state: 'blocked', kind: 'auth' }, { state: 'blocked', kind: 'permission' }];
    setInboxAgents(list(marks.map((mark, i) => agent('loop_' + i, mark))));
    const host = draw(<>{marks.map((_, i) => <HostMark key={i} host="claude-code" agent={'loop_' + i} />)}</>);
    const arc = tracks.find(t => t.target.matches('.ib-rxm-arc'))!;
    expect(arc.frames.map(f => f.transform)).toEqual(['rotate(0deg)', 'rotate(180deg)', 'rotate(360deg)']);
    expect(arc.options.delay).toBeLessThan(0);
    for (const mark of host.querySelectorAll('.ib-rxm')) expect(tracks.some(t => mark.contains(t.target))).toBe(true);
    const props = new Set(tracks.flatMap(t => t.frames.flatMap(f => Object.keys(f))));
    expect([...props].filter(p => !['offset', 'easing', 'transform', 'rotate', 'translate', 'scale', 'opacity'].includes(p))).toEqual([]);
    motion.coverAgentMarks(host, true);
    expect(new Set(states.values())).toEqual(new Set(['paused']));
    motion.coverAgentMarks(host, false);
    expect(new Set(states.values())).toEqual(new Set(['live']));
    act(() => root!.render(null));
    expect(new Set(states.values())).toEqual(new Set(['released']));
    const count = tracks.length;
    reduce = true;
    act(() => root!.render(<HostMark host="claude-code" agent="loop_0" />));
    expect(host.querySelector('.ib-rxm-arc')).not.toBeNull();
    expect(tracks.length).toBe(count);
  } finally {
    Element.prototype.animate = original;
  }
});
