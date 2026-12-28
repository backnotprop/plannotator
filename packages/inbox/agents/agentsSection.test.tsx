/**
 * The sidebar's Agents section (approval "inbox-agents-section") and its animated marks (approval
 * "inbox-agent-icon-motion"), on the window's own Sidebar and New message.
 *
 * What this catches: Agents missing where Machines was (or shown on an Inbox with nothing to show), an agent under
 * the wrong machine, a caption that loses its machine filter or its quiet grey, counts or an ended agent creeping back,
 * Add agent opening an empty New message or Add machine going nowhere, a click on an agent opening a thread instead
 * of filtering the list (or a second click not clearing it), a click on a mark opening the row (or its face
 * forgotten on the next draw), and the perf rules: reduced motion still moving, a mark off screen still playing or
 * fidgeting, a hidden face still animating, an unmounted mark leaving animations behind.
 *
 * Web Animations and IntersectionObserver are stood in for (happy-dom has neither to watch). DOM-gated: runs under
 * DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt. Fetch is mocked: no server.
 */
import { afterEach, beforeEach, expect, jest, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAgent, InboxAgentsGroup, InboxComposeLaunch, InboxListRow } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import type { SidebarProps } from '../components/Sidebar';
import { expectFocusOn } from '../../../tests/helpers/focus';

const hasDom = typeof document !== 'undefined';

/* ---------- stand-ins, before motion.ts reads them at load ---------- */
let reduce = false;
interface FakeAnimation {
  target: Element;
  options: KeyframeAnimationOptions;
  frames: Keyframe[];
  playState: 'running' | 'paused' | 'finished' | 'idle';
}
const made: FakeAnimation[] = [];
const watchers: { cb: IntersectionObserverCallback; seen: Set<Element> }[] = [];
if (hasDom) {
  const query = { media: '(prefers-reduced-motion: reduce)', get matches() { return reduce; }, addEventListener() {}, removeEventListener() {} };
  (window as unknown as { matchMedia: unknown }).matchMedia = () => query;
  (globalThis as unknown as { matchMedia: unknown }).matchMedia = window.matchMedia;
  Element.prototype.animate = function (this: Element, frames: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) {
    const opts = (typeof options === 'number' ? { duration: options } : (options ?? {})) as KeyframeAnimationOptions;
    let resolve!: () => void;
    let reject!: (e: unknown) => void;
    const finished = new Promise<void>((ok, no) => {
      resolve = ok;
      reject = no;
    });
    finished.catch(() => {});
    const record: FakeAnimation = { target: this, options: opts, frames: (frames ?? []) as Keyframe[], playState: 'running' };
    made.push(record);
    const an = {
      currentTime: 0 as number | null,
      playbackRate: 1,
      finished,
      get playState() {
        return record.playState;
      },
      play() {
        if (record.playState !== 'idle' && record.playState !== 'finished') record.playState = 'running';
      },
      pause() {
        if (record.playState !== 'idle' && record.playState !== 'finished') record.playState = 'paused';
      },
      cancel() {
        if (record.playState === 'idle') return;
        record.playState = 'idle';
        reject(new DOMException('cancelled', 'AbortError'));
      },
      finish() {
        record.playState = 'finished';
        resolve();
      },
    };
    // A finite animation ends on its own (soon, here); a loop runs until paused or cancelled.
    if (opts.iterations !== Infinity) setTimeout(() => record.playState === 'running' && an.finish(), 5);
    return an as unknown as Animation;
  } as typeof Element.prototype.animate;
  (globalThis as unknown as { IntersectionObserver: unknown }).IntersectionObserver = class {
    seen = new Set<Element>();
    constructor(cb: IntersectionObserverCallback) {
      watchers.push({ cb, seen: this.seen });
    }
    observe(el: Element) {
      this.seen.add(el);
    }
    unobserve(el: Element) {
      this.seen.delete(el);
    }
    disconnect() {
      this.seen.clear();
    }
  };
}

const { Sidebar } = (hasDom ? await import('../components/Sidebar') : {}) as typeof import('../components/Sidebar');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { ComposeDialog } = (hasDom ? await import('../compose/ComposeDialog') : {}) as typeof import('../compose/ComposeDialog');
const { setSelfMachine, resetMachineRoutes } = (hasDom ? await import('../inboxUrl') : {}) as typeof import('../inboxUrl');
const { resetMachineLaunchesForTests } = (hasDom ? await import('../compose/useMachineLaunches') : {}) as typeof import('../compose/useMachineLaunches');
const { setInboxAgents } = await import('../agentsList');
const { machinesModel } = await import('../machines');
const motion = (hasDom ? await import('./motion') : {}) as typeof import('./motion');
const faces = (hasDom ? await import('./agentFaces') : {}) as typeof import('./agentFaces');

const SELF = `ibx_01K${'0'.repeat(22)}S`;
const MAC = `ibx_01K${'0'.repeat(22)}M`;
const MINI = `ibx_01K${'0'.repeat(22)}N`;
const view = (id: string, name: string, over: Partial<MachineView> = {}): MachineView =>
  ({ id, name, self: id === SELF, state: 'online', since: '2026-11-09T08:00:00.000Z', reason: null, version: '0.29.0', address: null, both_ways: true, waiting: 0, list_cursor: 1, snoozes: true, launch: true, ...over }) as MachineView;
const agent = (id: string, over: Partial<InboxAgent> = {}): InboxAgent => ({
  id,
  session: id,
  host: 'claude-code',
  project: { id: 'prj_bill', name: 'billing-svc' },
  state: 'idle',
  waiting: 0,
  live: true,
  started_at: '2026-11-09T09:14:00.000Z',
  last_seen_at: '2026-11-09T09:46:00.000Z',
  ...over,
});
const group = (agents: InboxAgent[], machine?: string): InboxAgentsGroup => ({ ...(machine ? { machine } : {}), agents, total: agents.length, ended_today: 0 });
const threadRow = (id: string, session: string, subject: string, machine?: string): InboxListRow =>
  ({ thread_id: id, subject, thread_name: null, author: { kind: 'agent', host: 'claude-code', session, name: null }, last_at: '2026-11-09T09:00:00.000Z', waiting_on_person: false, ...(machine ? { machine } : {}) }) as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
let savedFetch: typeof fetch;

beforeEach(() => {
  if (!hasDom) return;
  reduce = false;
  made.length = 0;
  motion.agentMotionOptions.clock = 1;
  motion.agentMotionOptions.simulatedDom = true;
  window.localStorage.clear();
  faces.resetAgentFaces();
  setInboxAgents(null);
  savedFetch = globalThis.fetch;
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  document.body.innerHTML = '';
  globalThis.fetch = savedFetch;
  setInboxAgents(null);
});

function mount(node: React.ReactNode) {
  if (!host) {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.append(host);
    root = createRoot(host);
  }
  act(() => root!.render(<SidebarProvider>{node}</SidebarProvider>));
}
function unmountAll() {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
}

async function wait(ms: number) {
  await act(async () => {
    await new Promise((r) => setTimeout(r, ms));
  });
}

async function until(check: () => boolean, what: string) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await wait(10);
  }
  throw new Error(`timed out waiting for ${what}`);
}

const noop = () => {};
function sidebarProps(over: Partial<SidebarProps> = {}): SidebarProps {
  return {
    page: 'inbox',
    projectId: null,
    inboxCount: 2,
    projects: [] as never,
    projectCounts: new Map(),
    update: null,
    restarting: false,
    updated: null,
    pins: [],
    onInbox: noop,
    onProject: noop,
    onSettings: noop,
    onUpdate: noop,
    onWhatsNew: noop,
    onMachine: noop,
    ...over,
  } as SidebarProps;
}

const three = () => machinesModel([view(SELF, 'Studio'), view(MAC, 'MacBook', { state: 'offline' }), view(MINI, 'Mini')]);
const surface = () => document.querySelector<HTMLElement>('[data-agents-surface]');
const names = (scope: ParentNode) => [...scope.querySelectorAll('.ib-name')].map((el) => el.textContent);
const mark = (id: string) => document.querySelector<HTMLElement>(`[data-agent-mark="${id}"]`)!;

const pressMenu = async (el: Element) => {
  await act(async () => {
    el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, button: 0, pointerType: 'mouse' }));
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, button: 0 }));
    (el as HTMLElement).click();
  });
  await wait(20);
};

test.skipIf(!hasDom)('reordering Agents when Coordinators changes in another window keeps an unfinished agent rename', async () => {
  const { setCoordinatorsForTest, resetCoordinatorsForTest } = await import('../coordinator/coordinatorStore');
  setInboxAgents([group([agent('ses_s1', { label: 'Dock scheduler retries' })])]);
  mount(<Sidebar {...sidebarProps({ machines: machinesModel(null), onAgentRename: async () => true })} />);
  await pressMenu(surface()!.querySelector('[data-agent-more]')!);
  await pressMenu(document.querySelector('[data-agent-action="rename"]')!);
  const field = () => surface()!.querySelector<HTMLInputElement>('[data-renaming] input');
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field(), 'Unfinished edit');
    field()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
  try {
    for (const on of [true, false]) {
      act(() => setCoordinatorsForTest(on, []));
      expect(Boolean(document.querySelector('[data-coordinator-group]'))).toBe(on);
      expect(field()?.value).toBe('Unfinished edit');
    }
  } finally {
    act(() => resetCoordinatorsForTest());
  }
});

test.skipIf(!hasDom)('the sections read Starred, Agents, Tags, Projects, and the keyboard meets them in that order', () => {
  setInboxAgents([group([agent('ses_s1', { label: 'Dock scheduler retries' })], SELF)]);
  const pin = { ...threadRow('thr_pin', 'ses_s1', 'Month-end close totals'), project: { id: 'prj_ledger', name: 'ledger' } } as InboxListRow;
  const release = { id: 'ini_release', name: 'Release', created_at: '2026-11-09T09:00:00.000Z', created_by: 'person', updated_at: '2026-11-09T09:00:00.000Z', deleted_at: null } as never;
  const tags = { tags: [release], waiting: new Map(), shown: true, tagId: null, onOpen: noop, onCreate: async () => null, onRename: async () => true, onDelete: noop };
  mount(<Sidebar {...sidebarProps({ projects: [{ id: 'prj_bill', name: 'billing-svc', root: '/x/billing-svc' }] as never, machines: machinesModel(null), pins: [pin], tags })} />);
  const headers = [...document.querySelectorAll<HTMLElement>('[data-sidebar-section]')];
  expect(headers.map((h) => h.getAttribute('data-sidebar-section'))).toEqual(['pinned', 'agents', 'tags', 'projects']);
  // Tab follows the page's order: every control of Agents comes before Tags' heading, and every one of Tags' before Projects'.
  const tagsHeader = headers[2]!;
  const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
  const agentControls = [...document.querySelectorAll<HTMLElement>('[data-agents-section] button, [data-agents-head] button')];
  expect(agentControls.length).toBeGreaterThan(0);
  for (const control of agentControls) expect(before(control, tagsHeader)).toBe(true);
  for (const control of document.querySelectorAll<HTMLElement>('[data-tags-section] button')) expect(before(control, headers[3]!)).toBe(true);
});

test.skipIf(!hasDom)("Agents takes Machines' place above Projects: each machine a quiet caption with its agents under it, no counts, no ended agent", () => {
  setInboxAgents([group([agent('ses_s1', { label: 'Fix login redirect' }), agent('ses_s2', { host: 'codex', state: 'working' })], SELF), group([agent('ses_m1', { host: 'pi' }), agent('ses_m2', { state: 'ended', live: false })], MAC)]);
  const picked: string[] = [];
  mount(<Sidebar {...sidebarProps({ projects: [{ id: 'prj_bill', name: 'billing-svc', root: '/x/billing-svc' }] as never, machines: three(), machineCounts: new Map([[SELF, 3]]), onMachine: (id) => picked.push(id) })} />);
  const headers = [...document.querySelectorAll('[data-sidebar-section]')].map((h) => h.getAttribute('data-sidebar-section'));
  expect(headers).toContain('agents');
  expect(headers).not.toContain('machines');
  expect(headers.indexOf('agents')).toBeLessThan(headers.indexOf('projects'));
  expect(document.querySelector('[data-sidebar-section="agents"]')!.textContent).toBe('Agents');
  const groups = [...surface()!.querySelectorAll<HTMLElement>('[data-agents-machine]')];
  // Mini has no agent: it shows nothing, no caption and no empty line.
  expect(groups.map((g) => g.querySelector('[data-machine] .ib-name')!.textContent)).toEqual(['Studio', 'MacBook']);
  expect(groups.map((g) => [...g.querySelectorAll('[data-sidebar-agent]')].map((r) => r.getAttribute('data-sidebar-agent')))).toEqual([['ses_s1', 'ses_s2'], ['ses_m1']]);
  expect(names(groups[0]!.querySelector('[data-sidebar-agent]')!)).toEqual(['Fix login redirect']);
  // Each caption is quiet (the grey of a quiet row) and an asleep machine says so to a screen reader; none counts.
  for (const caption of surface()!.querySelectorAll('[data-machine]')) expect(caption.classList.contains('ib-proj-quiet')).toBe(true);
  expect(surface()!.querySelector(`[data-machine="${MAC}"]`)!.hasAttribute('data-away')).toBe(true);
  expect(surface()!.querySelector(`[data-machine="${MAC}"]`)!.textContent).toContain('MacBook asleep since');
  expect(surface()!.querySelector('.ib-n')).toBeNull();
  // A caption is still the machine's filter, marked while shown.
  act(() => surface()!.querySelector<HTMLButtonElement>(`[data-machine="${MAC}"]`)!.click());
  expect(picked).toEqual([MAC]);
  mount(<Sidebar {...sidebarProps({ machines: three(), machineId: MAC })} />);
  expect(surface()!.querySelector(`[data-machine="${MAC}"]`)!.getAttribute('aria-current')).toBe('page');
});

test.skipIf(!hasDom)('a shared opening gives way to the differing words on local and linked agent rows', () => {
  const shared = 'Check keyboard access for ';
  const local = agent('ses_local', { label: shared + 'settings' });
  const linked = agent('ses_linked', { label: shared + 'reports' });
  setInboxAgents([group([local, agent('ses_other', { label: 'Fix login redirect' })], SELF), group([linked], MAC)]);
  const draw = () => mount(<Sidebar {...sidebarProps({ machines: three() })} />);
  draw();
  const name = (id: string) => surface()!.querySelector(`[data-sidebar-agent="${id}"] .ib-name`)!;
  expect(name('ses_local').textContent).toBe(shared + 'settings');
  expect(name('ses_linked').textContent).toBe(shared + 'reports');
  expect(name('ses_other').querySelector('[data-name-detail]')).toBeNull();
  expect(name('ses_local').querySelector('[data-name-detail]')?.textContent?.trim()).toBe('settings');
  expect(name('ses_linked').querySelector('[data-name-detail]')?.textContent?.trim()).toBe('reports');
  // A rename elsewhere removes the collision even though the local agent hasn't changed.
  act(() => setInboxAgents([group([local], SELF), group([{ ...linked, label: 'Reports' }], MAC)]));
  expect(name('ses_local').querySelector('[data-name-detail]')).toBeNull();
});

test.skipIf(!hasDom)('a list whose agent has a name that is not text (another machine, another version) still draws that row, by the next name', () => {
  const bad = { ...agent('ses_bad'), label: 7, title: { x: 1 }, first_thread: { id: 'thr_1', name: null } } as unknown as InboxAgent;
  setInboxAgents([group([bad, agent('ses_ok', { title: 'Ledger sync' })])]);
  mount(<Sidebar {...sidebarProps({ machines: machinesModel(null) })} />);
  const names = [...surface()!.querySelectorAll<HTMLElement>('[data-sidebar-agent]')].map((r) => [r.getAttribute('data-sidebar-agent'), r.querySelector('.ib-proj .ib-name')!.textContent]);
  expect(names).toEqual([
    ['ses_bad', 'billing-svc'],
    ['ses_ok', 'Ledger sync'],
  ]);
});

test.skipIf(!hasDom)('an agent waiting on the person keeps its place, and its row looks and reads like any other (no mark: the owner, 2026-11-15)', () => {
  const listed = (waits: boolean) => [group([agent('ses_a'), agent('ses_b', waits ? { state: 'waiting', waiting: 2 } : { state: 'working' }), agent('ses_c')])];
  const rows = () => [...surface()!.querySelectorAll<HTMLElement>('[data-sidebar-agent]')];
  const drawn = () => rows().map((r) => [r.getAttribute('data-sidebar-agent'), r.querySelector('.ib-proj')!.innerHTML.replace(/ses_[abc]/g, 'ID')]);
  setInboxAgents(listed(false));
  mount(<Sidebar {...sidebarProps({ machines: machinesModel(null) })} />);
  const before = drawn();
  act(() => setInboxAgents(listed(true)));
  expect(drawn()).toEqual(before);
  expect(rows()[1]!.querySelector('.ib-proj .ib-sr')!.textContent).toBe(', Claude Code');
});

test.skipIf(!hasDom)('Show agent status sorts waiting then working and puts the waiting count on the Agents heading, including linked machines', () => {
  const local = [
    agent('ses_idle_1'),
    agent('ses_working', { status_mark: { state: 'working' } }),
    agent('ses_waiting_1', { status_mark: { state: 'blocked', where: 'inbox' } }),
    agent('ses_idle_2'),
  ];
  const linked = [
    agent('ses_waiting_2', { status_mark: { state: 'blocked', kind: 'question', where: 'terminal' } }),
    agent('ses_linked_idle'),
  ];
  setInboxAgents([{ ...group(local, SELF), status_marks: true }, group(linked, MAC)]);
  mount(<Sidebar {...sidebarProps({ machines: machinesModel([view(SELF, 'Studio'), view(MAC, 'MacBook')]) })} />);
  const groups = [...surface()!.querySelectorAll<HTMLElement>('[data-agents-machine]')];
  expect([...groups[0]!.querySelectorAll<HTMLElement>('[data-sidebar-agent]')].map((row) => row.dataset.sidebarAgent)).toEqual([
    'ses_waiting_1',
    'ses_working',
    'ses_idle_1',
    'ses_idle_2',
  ]);
  expect([...groups[1]!.querySelectorAll<HTMLElement>('[data-sidebar-agent]')].map((row) => row.dataset.sidebarAgent)).toEqual(['ses_waiting_2', 'ses_linked_idle']);
  expect(document.querySelector('[data-sidebar-section="agents"]')!.textContent).toContain('2 waiting');
});

test.skipIf(!hasDom)('with the pointer on the list no row moves when an agent starts waiting; leaving it lets the waiting agent up', () => {
  const listed = (waits: boolean) => [{ ...group([agent('ses_a'), agent('ses_b'), agent('ses_c', waits ? { status_mark: { state: 'blocked', where: 'inbox' } } : {})]), status_marks: true }];
  const order = () => [...surface()!.querySelectorAll<HTMLElement>('[data-sidebar-agent]')].map((row) => row.dataset.sidebarAgent);
  setInboxAgents(listed(false));
  mount(<Sidebar {...sidebarProps({ machines: machinesModel(null) })} />);
  expect(order()).toEqual(['ses_a', 'ses_b', 'ses_c']);
  // React's pointer enter and leave come from pointerover / pointerout with the element left or entered.
  act(() => void surface()!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body })));
  act(() => setInboxAgents(listed(true)));
  expect(order()).toEqual(['ses_a', 'ses_b', 'ses_c']);
  expect(document.querySelector('[data-sidebar-section="agents"]')!.textContent).toContain('1 waiting');
  act(() => void surface()!.dispatchEvent(new PointerEvent('pointerout', { bubbles: true, relatedTarget: document.body })));
  expect(order()).toEqual(['ses_c', 'ses_a', 'ses_b']);
});

test.skipIf(!hasDom)('an agent moving to the top keeps every row in the page, and the focus in one it passed', () => {
  const listed = (waits: boolean) => [{ ...group([agent('ses_a'), agent('ses_b'), agent('ses_c', waits ? { status_mark: { state: 'blocked', where: 'inbox' } } : {})]), status_marks: true }];
  const row = (id: string) => surface()!.querySelector<HTMLElement>(`[data-sidebar-agent="${id}"]`)!;
  const ids = ['ses_a', 'ses_b', 'ses_c'];
  setInboxAgents(listed(false));
  mount(<Sidebar {...sidebarProps({ machines: machinesModel(null) })} />);
  const before = ids.map(row);
  act(() => row('ses_b').querySelector<HTMLElement>('.ib-proj')!.focus());
  act(() => setInboxAgents(listed(true)));
  expect([...surface()!.querySelectorAll<HTMLElement>('[data-sidebar-agent]')].map((el) => el.dataset.sidebarAgent)).toEqual(['ses_c', 'ses_a', 'ses_b']);
  expect(ids.filter((id, i) => row(id) === before[i])).toEqual(ids);
  expectFocusOn(row('ses_b').querySelector<HTMLElement>('.ib-proj'));
});

/** The list held by a resting pointer, and an agent that has just started waiting (held below the others). */
function heldWithAWaitingAgent() {
  const listed = (waits: boolean) => [{ ...group([agent('ses_a'), agent('ses_b'), agent('ses_c', waits ? { status_mark: { state: 'blocked', where: 'inbox' } } : {})]), status_marks: true }];
  const order = () => [...surface()!.querySelectorAll<HTMLElement>('[data-sidebar-agent]')].map((row) => row.dataset.sidebarAgent);
  setInboxAgents(listed(false));
  mount(<Sidebar {...sidebarProps({ machines: machinesModel(null) })} />);
  act(() => void surface()!.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, relatedTarget: document.body })));
  act(() => setInboxAgents(listed(true)));
  expect(order()).toEqual(['ses_a', 'ses_b', 'ses_c']);
  return order;
}

test.skipIf(!hasDom)('the window losing focus lets go of a held order (an app switch with the mouse resting on the list)', () => {
  const order = heldWithAWaitingAgent();
  act(() => void window.dispatchEvent(new Event('blur')));
  expect(order()).toEqual(['ses_c', 'ses_a', 'ses_b']);
});

test.skipIf(!hasDom)('the tab going hidden lets go of a held order', () => {
  const order = heldWithAWaitingAgent();
  const own = Object.getOwnPropertyDescriptor(document, 'visibilityState');
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
  try {
    act(() => void document.dispatchEvent(new Event('visibilitychange')));
  } finally {
    if (own) Object.defineProperty(document, 'visibilityState', own);
    else delete (document as unknown as { visibilityState?: unknown }).visibilityState;
  }
  expect(order()).toEqual(['ses_c', 'ses_a', 'ses_b']);
});

test.skipIf(!hasDom)('a pointer resting still holds the order at most 4 seconds; moving on the list holds it again', () => {
  jest.useFakeTimers();
  try {
    const order = heldWithAWaitingAgent();
    act(() => void jest.advanceTimersByTime(3_000));
    act(() => void surface()!.dispatchEvent(new PointerEvent('pointermove', { bubbles: true })));
    act(() => void jest.advanceTimersByTime(3_999));
    expect(order()).toEqual(['ses_a', 'ses_b', 'ses_c']);
    act(() => void jest.advanceTimersByTime(1));
    expect(order()).toEqual(['ses_c', 'ses_a', 'ses_b']);
  } finally {
    jest.useRealTimers();
  }
});

test.skipIf(!hasDom)('unmounting the list leaves no hold timer and no blur or visibility listener behind', () => {
  const added: Array<[EventTarget, string, unknown]> = [];
  const removed: Array<[EventTarget, string, unknown]> = [];
  const undo: Array<() => void> = [];
  for (const target of [window, document] as EventTarget[]) {
    const add = target.addEventListener;
    const remove = target.removeEventListener;
    target.addEventListener = function (this: EventTarget, type: string, fn: unknown, opts?: unknown) {
      added.push([target, type, fn]);
      return add.call(this, type, fn as EventListener, opts as AddEventListenerOptions);
    } as typeof add;
    target.removeEventListener = function (this: EventTarget, type: string, fn: unknown, opts?: unknown) {
      removed.push([target, type, fn]);
      return remove.call(this, type, fn as EventListener, opts as EventListenerOptions);
    } as typeof remove;
    undo.push(() => {
      target.addEventListener = add;
      target.removeEventListener = remove;
    });
  }
  jest.useFakeTimers();
  try {
    heldWithAWaitingAgent();
    const watched = added.filter(([target, type]) => (target === window && type === 'blur') || (target === document && type === 'visibilitychange'));
    expect(watched.length).toBeGreaterThan(0);
    unmountAll();
    for (const [target, type, fn] of watched) expect(removed.some(([t, ty, f]) => t === target && ty === type && f === fn)).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    jest.useRealTimers();
    for (const step of undo) step();
  }
});

test.skipIf(!hasDom)('with no machine linked the agents are one flat list; an Inbox with no agents field and no link has no section', () => {
  const alone = machinesModel([view(SELF, 'Studio')]);
  mount(<Sidebar {...sidebarProps({ machines: alone })} />);
  expect(surface()).toBeNull();
  act(() => setInboxAgents([group([agent('ses_a'), agent('ses_b', { host: 'opencode' })])]));
  expect(surface()).not.toBeNull();
  expect(surface()!.querySelector('[data-agents-section]')!.hasAttribute('data-flat')).toBe(true);
  expect(surface()!.querySelector('[data-machine]')).toBeNull();
  expect(surface()!.querySelectorAll('[data-sidebar-agent]')).toHaveLength(2);
  act(() => setInboxAgents([group([])]));
  expect(surface()!.textContent).toContain('Connected agents show here.');
});

test.skipIf(!hasDom)('Add machine and Add agent are the heading\'s buttons, each with its own route; an agent row filters the list, or messages a live agent with no thread', () => {
  setInboxAgents([group([agent('ses_s1', { first_thread: { id: 'thr_1', name: 'Invoice retries' } }), agent('ses_s2')], SELF)]);
  const calls: string[] = [];
  let opener: HTMLElement | null = null;
  const rows = [threadRow('thr_1', 'ses_s1', 'Invoice retries')];
  mount(
    <Sidebar
      {...sidebarProps({
        machines: three(),
        agentRows: rows,
        onAddAgent: (el) => {
          opener = el;
          calls.push('add-agent');
        },
        onAddMachine: () => calls.push('add-machine'),
        onAgentFilter: (id) => calls.push(`filter:${id}`),
        onMessageAgent: (session) => calls.push(`message:${session}`),
      })}
    />,
  );
  const add = surface()!.querySelector<HTMLButtonElement>('[data-agents-add="agent"]')!;
  const machine = surface()!.querySelector<HTMLButtonElement>('[data-agents-add="machine"]')!;
  expect([add.getAttribute('aria-label'), machine.getAttribute('aria-label')]).toEqual(['Add agent', 'Add machine']);
  // Never inside the header's own button.
  expect(add.closest('[data-sidebar-section]')).toBeNull();
  act(() => add.click());
  expect(opener === add).toBe(true);
  act(() => machine.click());
  act(() => surface()!.querySelector<HTMLButtonElement>('[data-sidebar-agent="ses_s1"] .ib-proj')!.click());
  act(() => surface()!.querySelector<HTMLButtonElement>('[data-sidebar-agent="ses_s2"] .ib-proj')!.click());
  expect(calls).toEqual(['add-agent', 'add-machine', 'filter:ses_s1', 'message:ses_s2']);
  expect(names(surface()!.querySelector('[data-sidebar-agent="ses_s1"]')!)).toEqual(['Invoice retries']);
  // An Inbox that cannot link here: Add agent alone.
  mount(<Sidebar {...sidebarProps({ machines: three(), onAddAgent: noop })} />);
  expect(surface()!.querySelectorAll('[data-agents-add]')).toHaveLength(1);
});

test.skipIf(!hasDom)("a starred thread that is also an agent's thread shows under Starred and under Agents: the star opens it, the agent filters to it", () => {
  // The phone sheet's mock listed such a thread under Starred only; the owner did not approve that (approval
  // "inbox-phone-sidebar-sheet", NOT approved): Agents stays a list of every agent.
  setInboxAgents([group([agent('ses_s1', { first_thread: { id: 'thr_star', name: 'Starred and running' } }), agent('ses_s2', { first_thread: { id: 'thr_other', name: 'Only running' } })])]);
  const starred = { ...threadRow('thr_star', 'ses_s1', 'Starred and running'), project: { id: 'prj_bill', name: 'billing-svc' }, section: 'waiting', unread: false, unseen: 0, read_at: null, resolved_at: null, questions: { open: 2, holds_up: [] } } as unknown as InboxListRow;
  const opened: string[] = [];
  mount(<Sidebar {...sidebarProps({ pins: [starred], agentRows: [starred, threadRow('thr_other', 'ses_s2', 'Only running')], onOpenPin: (row) => opened.push(`pin:${row.thread_id}`), onAgentFilter: (id) => opened.push(`agent:${id}`) })} />);
  expect(document.querySelectorAll('[data-pinned-row="thr_star"]')).toHaveLength(1);
  expect(names(surface()!)).toEqual(['Starred and running', 'Only running']);
  act(() => document.querySelector<HTMLElement>('[data-pinned-row="thr_star"]')!.click());
  act(() => surface()!.querySelector<HTMLElement>('[data-sidebar-agent="ses_s1"] .ib-proj')!.click());
  expect(opened).toEqual(['pin:thr_star', 'agent:ses_s1']);
});

test.skipIf(!hasDom)('a click on an agent filters the list to it and opens no thread, even its only one; a second click clears; a caption still filters by machine', async () => {
  const { useState } = await import('react');
  setInboxAgents([group([agent('ses_many'), agent('ses_one'), agent('ses_none')], SELF), group([agent('ses_m1')], MAC)]);
  const rows = [threadRow('thr_a', 'ses_many', 'Invoice retries'), threadRow('thr_b', 'ses_many', 'Refund flow'), threadRow('thr_c', 'ses_many', 'Docs pass'), threadRow('thr_d', 'ses_one', 'Only one'), threadRow('thr_m', 'ses_m1', 'On the MacBook', MAC)];
  const calls: string[] = [];
  // The window's part: the filter is the route's, and the Sidebar is drawn again with it (App.tsx).
  function Window() {
    const [on, setOn] = useState<string | null>(null);
    return (
      <Sidebar
        {...sidebarProps({
          machines: three(),
          agentRows: rows,
          agentFilter: on ? { id: on, name: on } : null,
          onAgentFilter: (id) => {
            calls.push(`filter:${id}`);
            setOn(id);
          },
          onMessageAgent: (session) => calls.push(`message:${session}`),
          onOpenPin: (row) => calls.push(`open:${row.thread_id}`),
          onMachine: (id) => calls.push(`machine:${id}`),
        })}
      />
    );
  }
  mount(<Window />);
  const button = (id: string) => surface()!.querySelector<HTMLButtonElement>(`[data-sidebar-agent="${id}"] .ib-proj`)!;
  const pressed = () => [...surface()!.querySelectorAll<HTMLElement>('[data-sidebar-agent] .ib-proj[aria-pressed="true"]')].map((b) => b.closest('[data-sidebar-agent]')!.getAttribute('data-sidebar-agent'));
  expect(button('ses_many').getAttribute('aria-pressed')).toBe('false');
  act(() => button('ses_many').click());
  expect([calls, pressed(), button('ses_many').classList.contains('ib-on')]).toEqual([['filter:ses_many'], ['ses_many'], true]);
  // Another agent replaces it; one with a single thread filters too, it does not open that thread.
  act(() => button('ses_one').click());
  expect(pressed()).toEqual(['ses_one']);
  // The same agent again: everything again.
  act(() => button('ses_one').click());
  expect(pressed()).toEqual([]);
  // No thread in the window: nothing to filter, so New message to it, as before.
  act(() => button('ses_none').click());
  expect(pressed()).toEqual([]);
  // A machine's caption is still its machine's filter.
  act(() => surface()!.querySelector<HTMLButtonElement>(`[data-machine="${MAC}"]`)!.click());
  expect(calls).toEqual(['filter:ses_many', 'filter:ses_one', 'filter:null', 'message:ses_none', `machine:${MAC}`]);
  expect(calls.some((c) => c.startsWith('open:'))).toBe(false);
});

test.skipIf(!hasDom)('closed, Agents is its heading alone, whatever is open: no row for the open thread, no machine name, its Add buttons kept for the heading\'s hover; only a press on the heading opens it', async () => {
  // Which sections are closed is kept through Plannotator's storage (cookies in the app); a map stands in for them.
  const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');
  const stored = new Map<string, string>();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  try {
    await closedAgents();
  } finally {
    resetStorageBackend();
  }
});

async function closedAgents() {
  const both = (state: InboxAgent['state'] = 'idle') => [group([agent('ses_s1', { state }), agent('ses_s2')], SELF), group([agent('ses_m1')], MAC)];
  setInboxAgents(both());
  const rowsOf = [threadRow('thr_1', 'ses_s1', 'Invoice retries')];
  const props = (over: Partial<SidebarProps> = {}) => sidebarProps({ machines: three(), agentRows: rowsOf, onAddAgent: noop, onAddMachine: noop, ...over });
  mount(<Sidebar {...props()} />);
  const header = () => document.querySelector<HTMLButtonElement>('[data-sidebar-section="agents"]')!;
  const state = () => ({
    open: header().getAttribute('aria-expanded'),
    buttons: [...surface()!.querySelectorAll('[data-agents-add]')].map((b) => b.getAttribute('data-agents-add')),
    rows: [...surface()!.querySelectorAll('[data-sidebar-agent]')].map((r) => r.getAttribute('data-sidebar-agent')),
    captions: surface()!.querySelectorAll('[data-machine]').length,
    under: surface()!.querySelector('[data-agents-section]')!.childElementCount,
  });
  const shut = { open: 'false', buttons: ['machine', 'agent'], rows: [], captions: 0, under: 0 };
  expect(state()).toEqual({ open: 'true', buttons: ['machine', 'agent'], rows: ['ses_s1', 'ses_s2', 'ses_m1'], captions: 2, under: 2 });
  act(() => header().click());
  expect(state()).toEqual(shut);
  expect(surface()!.querySelector('[data-sidebar-section="agents"] .ib-agents-mk')).not.toBeNull();
  // The thread of a listed agent opens (the person is replying in it): still the heading alone.
  mount(<Sidebar {...props({ openThreadId: 'thr_1' })} />);
  expect(state()).toEqual(shut);
  // That machine's list is shown: no machine name either.
  mount(<Sidebar {...props({ openThreadId: 'thr_1', machineId: MAC })} />);
  expect(state()).toEqual(shut);
  // An agent starts, and an agent's state changes (it now waits on the person): closed stays closed.
  act(() => setInboxAgents([...both('waiting'), group([agent('ses_n1')], MINI)]));
  expect(state()).toEqual(shut);
  // Every agent gone: no empty line under a closed heading.
  act(() => setInboxAgents([group([], SELF)]));
  expect(state()).toEqual(shut);
  // A new draw (a reload's) is still closed.
  act(() => setInboxAgents(both()));
  unmountAll();
  mount(<Sidebar {...props({ openThreadId: 'thr_1' })} />);
  expect(state()).toEqual(shut);
  // The person presses the heading: everything is back; an open thread marks no agent, the agent filtered to does.
  act(() => header().click());
  expect(state()).toEqual({ open: 'true', buttons: ['machine', 'agent'], rows: ['ses_s1', 'ses_s2', 'ses_m1'], captions: 2, under: 2 });
  expect(surface()!.querySelector('[data-sidebar-agent="ses_s1"] .ib-proj')!.getAttribute('aria-pressed')).toBe('false');
  mount(<Sidebar {...props({ openThreadId: 'thr_1', agentFilter: { id: 'ses_s1', name: 'Invoice retries' } })} />);
  expect(surface()!.querySelector('[data-sidebar-agent="ses_s1"] .ib-proj')!.getAttribute('aria-pressed')).toBe('true');
}

test.skipIf(!hasDom)("a machine's name shows only while agents show from more than one machine, and a machine with no agent shows nothing", () => {
  const captions = () => [...surface()!.querySelectorAll('[data-machine] .ib-name')].map((el) => el.textContent);
  const rows = () => [...surface()!.querySelectorAll('[data-sidebar-agent]')].map((r) => r.getAttribute('data-sidebar-agent'));
  const flush = () => surface()!.querySelector('[data-agents-section]')!.hasAttribute('data-flat');
  const draw = (groups: InboxAgentsGroup[], machineId: string | null = null) => {
    act(() => setInboxAgents(groups));
    mount(<Sidebar {...sidebarProps({ machines: three(), machineId })} />);
  };
  // One machine has agents, the two others none: no caption at all, the agents alone and flush.
  draw([group([agent('ses_s1'), agent('ses_s2')], SELF), group([], MAC), group([], MINI)]);
  expect([captions(), rows(), flush()]).toEqual([[], ['ses_s1', 'ses_s2'], true]);
  expect(surface()!.querySelectorAll('[data-agents-machine]')).toHaveLength(1);
  // The agents all on another machine than this one: still one machine, still no caption.
  draw([group([], SELF), group([agent('ses_m1')], MAC)]);
  expect([captions(), rows(), flush()]).toEqual([[], ['ses_m1'], true]);
  // Not even for the machine the list is filtered to.
  draw([group([], SELF), group([agent('ses_m1')], MAC)], MAC);
  expect(captions()).toEqual([]);
  // Two machines with agents: both named, their agents a step in; the third, empty, is not there.
  draw([group([agent('ses_s1')], SELF), group([agent('ses_m1')], MAC), group([], MINI)]);
  expect([captions(), rows(), flush()]).toEqual([['Studio', 'MacBook'], ['ses_s1', 'ses_m1'], false]);
  // An ended agent is not an agent on show: its machine counts as empty.
  draw([group([agent('ses_s1')], SELF), group([agent('ses_m2', { state: 'ended', live: false })], MAC)]);
  expect([captions(), rows()]).toEqual([[], ['ses_s1']]);
  // Every machine empty: the one empty line, once, and no caption.
  draw([group([], SELF), group([], MAC), group([], MINI)]);
  expect(captions()).toEqual([]);
  expect(surface()!.querySelectorAll('.ib-agents-empty')).toHaveLength(1);
  expect(surface()!.textContent).toContain('Connected agents show here.');
});

const HERE: InboxComposeLaunch = {
  agents: [
    { agent: 'claude-code', name: 'Claude Code' },
    { agent: 'pi', name: 'Pi' },
  ],
  projects: [
    { id: 'prj_web', name: 'web-app', root: '/Users/me/code/web-app', exists: true },
    { id: 'prj_bill', name: 'billing-svc', root: '/Users/me/code/billing-svc', exists: true },
  ],
};

test.skipIf(!hasDom)('Add agent opens New message with "New … session" chosen: the agent started last in the project looked at, else the first; the cursor in the message', async () => {
  resetMachineRoutes();
  resetMachineLaunchesForTests();
  setSelfMachine(SELF);
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = String(input);
    if (path.startsWith('/api/inbox/machines')) return Response.json({ self: SELF, machines: [view(SELF, 'Studio', { launch: null })] });
    if (path.startsWith('/api/inbox/sessions')) return Response.json({ serverSession: 's', home: '/Users/me', projects: [], launch: HERE });
    return Response.json({});
  }) as typeof fetch;
  const open = (agentId: string | null, current: { id: string; root: string; name: string } | null) =>
    mount(<ComposeDialog request={{ launch: { agent: agentId } }} phone={false} current={current} lastSent={null} home="/Users/me" onSent={noop} onHeld={noop} onSaved={noop} onDeleted={noop} onClose={noop} />);
  const inDialog = (selector: string) => document.querySelector('dialog[data-compose]')?.querySelector<HTMLElement>(selector) ?? null;
  open('pi', { id: 'prj_bill', root: '/Users/me/code/billing-svc', name: 'billing-svc' });
  await until(() => inDialog('[data-compose-folder="prj_bill"]') !== null, 'the project looked at in To');
  expect(inDialog('[data-compose-start-name]')!.getAttribute('placeholder')).toBe('New Pi session');
  expectFocusOn(inDialog('textarea'), 'the message box');
  unmountAll();
  // Nothing started yet, no project looked at: the first agent in the most recently active project.
  open(null, null);
  await until(() => inDialog('[data-compose-folder="prj_web"]') !== null, 'the first project in To');
  expect(inDialog('[data-compose-start-name]')!.getAttribute('placeholder')).toBe('New Claude Code session');
});

const ART = Object.fromEntries((motion.AGENT_FACES ?? []).filter((face) => face !== 'agent').map((face) => [face, `<i data-art="${face}"></i>`])) as Parameters<typeof motion.setAgentFaceArt>[0];

// A pointer's click (detail 1).
const press = (el: Element) => act(() => void el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 })));
const fanChoice = (face: string) => document.querySelector<HTMLButtonElement>(`[data-face-choice="${face}"]`);

test.skipIf(!hasDom)('a click on a mark opens its picker and changes no face, never opens the row; a face chosen there is kept for a new draw', async () => {
  motion.setAgentFaceArt(ART);
  setInboxAgents([group([agent('ses_s1')], SELF)]);
  const opened: string[] = [];
  const props = sidebarProps({ machines: three(), agentRows: [threadRow('thr_1', 'ses_s1', 'Invoice retries')], onAgentFilter: (id) => opened.push(String(id)) });
  mount(<Sidebar {...props} />);
  expect(mark('ses_s1').dataset.face).toBe('agent');
  press(mark('ses_s1'));
  await wait(20);
  expect(mark('ses_s1').closest('button')!.getAttribute('aria-expanded')).toBe('true');
  expect(fanChoice('yellow')).not.toBeNull();
  expect(mark('ses_s1').dataset.face).toBe('agent');
  expect(opened).toEqual([]);
  act(() => fanChoice('yellow')!.click());
  await wait(20);
  expect(mark('ses_s1').dataset.face).toBe('yellow');
  expect(opened).toEqual([]);
  // Kept: a new draw (a reload's) shows the same face, with no click.
  unmountAll();
  faces.resetAgentFaces();
  mount(<Sidebar {...props} />);
  await wait(20);
  expect(mark('ses_s1').dataset.face).toBe('yellow');
});

test.skipIf(!hasDom)('reduced motion: every mark holds still (no loop, no spin, no fidget), and a face swap is a plain fade', async () => {
  reduce = true;
  motion.setAgentFaceArt(ART);
  motion.agentMotionOptions.clock = 200;
  setInboxAgents([group([agent('ses_c', { state: 'working' }), agent('ses_x', { host: 'codex', state: 'waiting', waiting: 1 }), agent('ses_p', { host: 'pi' }), agent('ses_o', { host: 'opencode' })], SELF)]);
  mount(<Sidebar {...sidebarProps({ machines: three() })} />);
  await wait(60);
  expect(document.querySelectorAll('[data-agent-mark]')).toHaveLength(4);
  // Held poses are set once as styles: nothing animates at all.
  expect(made).toEqual([]);
  expect(mark('ses_c').querySelector<HTMLElement>('.am-p')!.style.transform).not.toBe('');
  // Many fidget gaps at this clock, and no fidget drew anything.
  const before = made.length;
  await wait(120);
  expect(made.length).toBe(before);
  press(mark('ses_c'));
  await wait(20);
  act(() => fanChoice('glass')!.click());
  await wait(20);
  expect(mark('ses_c').dataset.face).toBe('glass');
  const swap = made.slice(before);
  expect(swap.length).toBeGreaterThan(0);
  expect(swap.every((an) => an.frames.every((f) => !('transform' in f)))).toBe(true);
});

test.skipIf(!hasDom)('perf: off screen a mark pauses everything and starts no fidget; back on screen it plays; a hidden face stops; unmount cancels all', async () => {
  motion.setAgentFaceArt(ART);
  motion.agentMotionOptions.clock = 200;
  // Codex: a mark with loops of its own (Claude is still between its rare gestures).
  setInboxAgents([group([agent('ses_c', { host: 'codex', state: 'working' })], SELF)]);
  mount(<Sidebar {...sidebarProps({ machines: three() })} />);
  await wait(20);
  const el = mark('ses_c');
  const own = () => made.filter((an) => el.contains(an.target));
  expect(motion.agentMarkActivity(el)!.playing).toBeGreaterThan(0);
  // One observer for the page, watching every mark.
  const marks = watchers.filter((w) => [...w.seen].some((seen) => seen instanceof HTMLElement && seen.hasAttribute('data-agent-mark')));
  expect(marks).toHaveLength(1);
  const watcher = marks[0]!;
  const observe = (on: boolean) => act(() => watcher.cb([{ target: el, isIntersecting: on } as unknown as IntersectionObserverEntry], {} as IntersectionObserver));
  observe(false);
  expect(motion.agentMarkActivity(el)).toMatchObject({ playing: 0, off: true });
  const offAt = own().length;
  await wait(150);
  expect(own().length).toBe(offAt);
  expect(own().filter((an) => an.playState === 'running')).toEqual([]);
  observe(true);
  expect(motion.agentMarkActivity(el)!.playing).toBeGreaterThan(0);
  // To Glass: once the swap is done, the agent's face runs nothing.
  motion.agentMotionOptions.clock = 1;
  act(() => faces.keepAgentFace('ses_c', 'glass'));
  await wait(60);
  const agentFace = el.querySelector('.am-f-agent')!;
  expect((agentFace as HTMLElement).hidden).toBe(true);
  expect(made.filter((an) => agentFace.contains(an.target) && an.playState !== 'idle' && an.playState !== 'finished')).toEqual([]);
  unmountAll();
  expect(made.filter((an) => an.playState === 'running' || an.playState === 'paused')).toEqual([]);
  expect([...watcher.seen].filter((seen) => (seen as HTMLElement).hasAttribute?.('data-agent-mark'))).toEqual([]);
});

// The owner, 2026-11-30: "Shouldn't cloud agents appear in their own section under agents".
test.skipIf(!hasDom)('cloud agents sit last under a plain "Cloud agents" caption: with one computer too, where its own agents keep no caption', () => {
  const grok = (id: string) => agent(id, { host: 'cloud-grok', project: null });
  const groupOf = (el: Element) => el.closest<HTMLElement>('.ib-agents-group')!;
  const rowsOf = (g: Element) => [...g.querySelectorAll('[data-sidebar-agent]')].map((r) => r.getAttribute('data-sidebar-agent'));
  const cloudCap = () => surface()!.querySelector('[data-agents-cloud] .ib-agents-cap');
  // One computer: its agents flat as before, no machine caption; the cloud agent after them under its caption.
  setInboxAgents([group([agent('ses_a'), grok('cloud.0123456789ab'), agent('ses_b')])]);
  mount(<Sidebar {...sidebarProps({ machines: machinesModel(null) })} />);
  const groups = [...surface()!.querySelectorAll<HTMLElement>('.ib-agents-group')];
  expect(groups.map(rowsOf)).toEqual([['ses_a', 'ses_b'], ['cloud.0123456789ab']]);
  expect(surface()!.querySelector('[data-machine]')).toBeNull();
  expect(cloudCap()!.textContent).toBe('Cloud agents');
  expect(groupOf(cloudCap()!)).toBe(groups[1]!);
  // Plain words, as quiet as a machine's caption, and no filter to press (there is no machine to filter by): its one
  // button is its fold (machineFolds.test.tsx).
  expect([...cloudCap()!.querySelectorAll('button')].map((b) => b.getAttribute('data-agents-fold'))).toEqual(['cloud']);
  expect(cloudCap()!.querySelector('.ib-proj')!.classList.contains('ib-proj-quiet')).toBe(true);
  // Only cloud agents: the caption still says what they are.
  act(() => setInboxAgents([group([grok('cloud.0123456789ab')])]));
  expect([...surface()!.querySelectorAll('.ib-agents-group')].map(rowsOf)).toEqual([['cloud.0123456789ab']]);
  expect(cloudCap()!.textContent).toBe('Cloud agents');
  // Two computers: each its caption and its own agents, then every cloud agent in one group, last.
  act(() => setInboxAgents([group([agent('ses_s'), grok('cloud.aaaaaaaaaaaa')], SELF), group([grok('cloud.bbbbbbbbbbbb'), agent('ses_l')], MAC)]));
  mount(<Sidebar {...sidebarProps({ machines: machinesModel([view(SELF, 'Studio'), view(MAC, 'Laptop')]) })} />);
  const linked = [...surface()!.querySelectorAll<HTMLElement>('.ib-agents-group')];
  expect(linked.map((g) => g.querySelector('.ib-agents-cap .ib-name')?.textContent)).toEqual(['Studio', 'Laptop', 'Cloud agents']);
  expect(linked.map(rowsOf)).toEqual([['ses_s'], ['ses_l'], ['cloud.aaaaaaaaaaaa', 'cloud.bbbbbbbbbbbb']]);
  // No cloud agent left (one local agent): no "Cloud agents" caption.
  act(() => setInboxAgents([group([agent('ses_s')], SELF)]));
  expect(cloudCap()).toBeNull();
});

// A cloud agent paired on a linked machine that is away is still that machine's agent in everything but its group:
// drawn as away, offered nothing that machine would not take now, and stopped through that machine.
test.skipIf(!hasDom)('a cloud agent paired on an away linked machine: under "Cloud agents", drawn away, no face picker, Rename… or New message…, and Stop goes to that machine', async () => {
  const id = 'cloud.bbbbbbbbbbbb';
  const grok = agent(id, { host: 'cloud-grok', launch: { id, thread_id: 'msg_grok', started: true, run: 'working' } });
  setInboxAgents([group([agent('ses_s')], SELF), group([grok], MAC)]);
  const stopped: [string, string | null][] = [];
  const machines = machinesModel([view(SELF, 'Studio'), view(MAC, 'Laptop', { state: 'offline' })]);
  mount(
    <Sidebar
      {...sidebarProps({
        machines,
        onMessageAgent: noop,
        agentNewMessage: true,
        onAgentRename: async () => true,
        onAgentStop: (a, machine) => stopped.push([a.id, machine]),
      })}
    />,
  );
  const row = surface()!.querySelector<HTMLElement>(`[data-sidebar-agent="${id}"]`)!;
  expect(row.closest('[data-agents-cloud]')).not.toBeNull();
  // Away: the quiet row of an away machine's agent; its face is not set from here (the machine takes no faces).
  expect(row.querySelector('.ib-proj')!.classList.contains('ib-proj-quiet')).toBe(true);
  expect(row.querySelector('[data-picks="none"]')).not.toBeNull();
  // Its menu: Stop only (no Rename…, which that machine does not take, and no New message… to an away machine).
  await pressMenu(row.querySelector('[data-agent-more]')!);
  const actions = [...document.querySelectorAll('[data-agent-action]')].map((el) => el.getAttribute('data-agent-action'));
  expect(actions).toEqual(['stop']);
  await pressMenu(document.querySelector('[data-agent-action="stop"]')!);
  expect(stopped).toEqual([[id, MAC]]);
});

test.skipIf(!hasDom)('cloud sessions sit under their environment by repository, named by thread, on either machine; a fold is kept', async () => {
  const { setStorageBackend, resetStorageBackend } = await import('@plannotator/ui/utils/storage');
  const stored = new Map<string, string>();
  setStorageBackend({ getItem: (key) => stored.get(key) ?? null, setItem: (key, value) => void stored.set(key, value), removeItem: (key) => void stored.delete(key) });
  try {
    const env = (id: string, name: string) => ({ id, name });
    const ENV_A = env('cloud.aaaaaaaaaaaa', 'Claude Code (Cloud)');
    const ENV_B = env('cloud.bbbbbbbbbbbb', 'Claude Code (Cloud) 2');
    const session = (id: string, label: string, cloud: InboxAgent['cloud_session']) => agent(id, { host: 'cloud-claude-session', label, cloud_session: cloud });
    setInboxAgents([
      group([
        { ...session('cloud.000000000001', 'acme/api · fix-login', { environment: ENV_A, repo: 'acme/api', branch: 'fix-login' }), first_thread: { id: 't1', name: 'Slow login test' } },
        session('cloud.000000000002', 'Trip planning notes', { environment: ENV_A }),
        session('cloud.000000000003', 'acme/api · rate-limit-headers', { environment: ENV_A, repo: 'acme/api', branch: 'rate-limit-headers' }),
        agent('cloud.000000000009', { host: 'cloud-claude', label: 'Nightly fixer' }),
      ], SELF),
      group([session('cloud.000000000004', 'acme/mobile · fix-onboarding', { environment: ENV_B, repo: 'acme/mobile', branch: 'fix-onboarding' })], MAC),
    ]);
    const draw = () => mount(<Sidebar {...sidebarProps({ machines: machinesModel([view(SELF, 'Studio'), view(MAC, 'Laptop')]) })} />);
    draw();
    const envs = () => [...surface()!.querySelectorAll<HTMLElement>('[data-cloud-env]')];
    const shown = (el: HTMLElement) => [...el.querySelectorAll('.ib-cloudrepo')].map((repo) => [repo.querySelector('.ib-cloudrepo-cap')?.textContent ?? null, ...[...repo.querySelectorAll('[data-sidebar-agent] .ib-proj .ib-name')].map((n) => n.textContent)]);
    expect(envs().map((el) => el.querySelector('.ib-cloudenv-cap .ib-name')!.textContent)).toEqual(['Claude Code (Cloud)', 'Claude Code (Cloud) 2']);
    expect(shown(envs()[0]!)).toEqual([[null, 'Trip planning notes'], ['acme/api', 'Slow login test', 'rate-limit-headers']]);
    expect(shown(envs()[1]!)).toEqual([['acme/mobile', 'fix-onboarding']]);
    const routine = surface()!.querySelector('[data-sidebar-agent="cloud.000000000009"]')!;
    expect(routine.closest('[data-cloud-env]')).toBeNull();
    const head = () => envs()[0]!.querySelector<HTMLButtonElement>('[data-agents-fold]')!;
    act(() => head().click());
    expect(head().getAttribute('aria-expanded')).toBe('false');
    expect(head().textContent).toBe('3');
    expect(envs()[0]!.querySelector('[data-sidebar-agent]')).toBeNull();
    unmountAll();
    draw();
    expect(head().getAttribute('aria-expanded')).toBe('false');
    expect(envs()[1]!.querySelectorAll('[data-sidebar-agent]').length).toBe(1);
    act(() => head().click());
    expect(envs()[0]!.querySelectorAll('[data-sidebar-agent]').length).toBe(3);
    act(() => setInboxAgents([
      group([session('cloud.000000000001', 'acme/api · fix-login', { environment: ENV_A, repo: 'acme/api', branch: 'fix-login' })], SELF),
      group([session('cloud.000000000005', 'acme/infra · rotate-keys', { environment: env('cloud.cccccccccccc', 'Claude Code (Cloud)'), repo: 'acme/infra', branch: 'rotate-keys' })], MAC),
    ]));
    expect(envs().map((el) => [el.querySelector('.ib-cloudenv-cap .ib-name')!.textContent, el.querySelector('.ib-cloudenv-m')?.textContent ?? null])).toEqual([['Claude Code (Cloud)', null], ['Claude Code (Cloud) · Laptop', ' · Laptop']]);
  } finally {
    resetStorageBackend();
  }
});
