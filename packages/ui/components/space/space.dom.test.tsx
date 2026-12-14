/**
 * The space panel's rules that a host relies on and could silently lose: steps give way to the kind's sections once
 * any section has an entry, dropped steps fold under "N dropped", every step's status can be read out, a host's
 * words replace the panel's own, and the people row puts you first, then people with an agent online, folding the
 * rest into "+N". What regresses: a panel that shows both or neither, a status only an icon carries, or an agent's
 * line that reads "Quiet for 180 min" or a negative time.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { SpacePerson, SpaceStateView } from './types';

const hasDom = typeof document !== 'undefined';
const space = (hasDom ? await import('./index') : {}) as typeof import('./index');

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = '';
});

const draw = (node: React.ReactNode) => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(node));
  return host;
};

const view = (over: Partial<SpaceStateView> = {}): SpaceStateView => ({
  title: 'Passkeys',
  summary: '',
  facts: [],
  decisions: [],
  sections: [],
  steps: [
    { id: 'a', title: 'Add the table', status: 'done' },
    { id: 'b', title: 'Build the routes', status: 'doing' },
    { id: 'c', title: 'Test on devices', status: 'needs_you', note: 'a Pixel' },
    { id: 'd', title: 'Old idea', status: 'dropped' },
  ],
  noSteps: 'No steps.',
  ...over,
});

test.skipIf(!hasDom)('steps read their status, dropped ones fold, and sections replace the steps', () => {
  const host = draw(<space.SpaceState space={view()} />);
  const rows = () => [...host.querySelectorAll('.pn-space-step')].map((row) => row.textContent);
  expect(rows()).toEqual(['Done: Add the table', 'Doing: Build the routes', 'Test on devicesNeeds you a Pixel']);

  const fold = host.querySelector<HTMLButtonElement>('.pn-space-dropped')!;
  expect(fold.textContent).toBe('1 dropped');
  act(() => fold.click());
  expect(rows().at(-1)).toBe('Dropped: Old idea');

  act(() =>
    root!.render(
      <space.SpaceState
        space={view({ sections: [{ key: 'ruled_out', label: 'Ruled out', entries: [{ text: 'The queue' }] }, { key: 'evidence', label: 'Evidence', entries: [] }] })}
      />,
    ),
  );
  expect(host.querySelectorAll('.pn-space-step').length).toBe(0);
  expect([...host.querySelectorAll('.pn-space-subhead')].map((h) => h.textContent)).toEqual(['Ruled out']);
});

test.skipIf(!hasDom)("a host's words replace the panel's own, and the stage line and goal show only before it starts", () => {
  const host = draw(
    <space.SpaceState
      space={view({ stage: 'waiting', stageWord: 'Waiting', goal: 'Fewer failures', steps: [{ id: 'c', title: 'Test', status: 'needs_you', note: 'x' }] })}
      labels={{ progress: 'Fortschritt', stepStatus: { needs_you: 'Waiting on you' } }}
      headingLevel={2}
    />,
  );
  expect(host.querySelector('.pn-space-stage')?.textContent).toBe('Waiting');
  expect(host.querySelector('.pn-space-goal')?.textContent).toBe('Goal: Fewer failures');
  expect(host.querySelector('h2.pn-space-title')?.textContent).toBe('Passkeys');
  expect(host.querySelector('h3.pn-space-head')?.textContent).toBe('Fortschritt');
  expect(host.querySelector('.pn-space-flag')?.textContent).toBe('Waiting on you');

  act(() => root!.render(<space.SpaceState space={view({ stageWord: 'Waiting', goal: 'Fewer failures' })} />));
  expect(host.querySelector('.pn-space-stage')).toBeNull();
  expect(host.querySelector('.pn-space-goal')).toBeNull();
});

const agent = (id: string, kind: 'online' | 'offline') => ({ id, name: id, presence: { kind } as const });
const person = (id: string, me: boolean, agents: SpacePerson['agents']): SpacePerson => ({ id, name: id, me, agents });

test.skipIf(!hasDom)('the people row puts you first, then people with an agent online, and folds the rest', () => {
  const people = [
    person('Ann Offline', false, [agent('a1', 'offline')]),
    person('Bo Online', false, [agent('b1', 'offline'), agent('b2', 'online')]),
    person('You', true, []),
    person('Cy Quiet', false, []),
  ];
  expect(space.peopleOrder(people).map((g) => g.person.name)).toEqual(['You', 'Bo Online', 'Ann Offline', 'Cy Quiet']);
  expect(space.peopleOrder(people)[1]!.agents.map((a) => a.id)).toEqual(['b2', 'b1']);

  const host = draw(<space.SpacePeople people={people} now={0} max={3} />);
  const faces = [...host.querySelectorAll('.pn-space-face-button')].map((b) => b.getAttribute('aria-label'));
  expect(faces).toEqual(['You', 'Bo Online', '2 more people']);

  act(() => root!.render(<space.SpacePeople people={people} now={0} max={0} />));
  expect(host.querySelectorAll('.pn-space-face-button').length).toBe(2);
});

test.skipIf(!hasDom)("an agent's line says what it does, in minutes then hours, never a negative time", () => {
  const minute = 60_000;
  const quiet = (since: number, step?: string) => ({ id: 'q', name: 'Claude', presence: { kind: 'quiet', since } as const, step });
  expect(space.agentLine({ id: 'o', name: 'Claude', presence: { kind: 'online' }, step: 'Build' }, 0)).toBe('Working on Build');
  expect(space.agentLine({ id: 'o', name: 'Claude', presence: { kind: 'online' } }, 0)).toBe('Online');
  expect(space.agentLine(quiet(0, 'Build'), 12 * minute)).toBe('Quiet for 12 min · Build');
  expect(space.agentLine(quiet(0), 180 * minute)).toBe('Quiet for 3 h');
  expect(space.agentLine(quiet(5 * minute), 0)).toBe('Quiet for 0 min');
  expect(space.agentLine({ id: 'x', name: 'Codex', presence: { kind: 'offline' }, step: 'Build' }, 0)).toBe('Offline · Build');
});

const overviewView = (over: Partial<import('./SpaceOverview').SpaceOverviewView> = {}): import('./SpaceOverview').SpaceOverviewView => ({
  thread: { questions: 0, forYou: false },
  decisions: { count: 0, today: 0 },
  files: [],
  artifacts: [],
  links: [],
  ...over,
});

const noLinks = { signedIn: true, canAdd: false, canRemove: false, onAdd: async () => ({ error: '' }), onRemove: async () => undefined };
const noop = () => {};

test.skipIf(!hasDom)('tabs open on click, and only closable tabs close, by their button or a middle click', () => {
  const opened: string[] = [];
  const closed: string[] = [];
  const host = draw(
    <space.SpaceTabs
      tabs={[
        { key: 'overview', label: 'Overview' },
        { key: 'thread', label: 'Thread', fresh: '3 new', closable: true },
        { key: 'plan', label: 'Plan' },
      ]}
      active="thread"
      onOpen={(key) => opened.push(key)}
      onClose={(key) => closed.push(key)}
    />,
  );
  const tabs = [...host.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
  expect(tabs.map((t) => t.getAttribute('aria-selected'))).toEqual(['false', 'true', 'false']);
  expect(tabs[1]!.textContent).toBe('Thread3 new');
  act(() => tabs[0]!.click());
  expect(opened).toEqual(['overview']);
  expect([...host.querySelectorAll('.pn-space-tab-close')].map((b) => b.getAttribute('aria-label'))).toEqual(['Close Thread']);
  act(() => host.querySelector<HTMLButtonElement>('.pn-space-tab-close')!.click());
  act(() => tabs[1]!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 })));
  act(() => tabs[2]!.dispatchEvent(new MouseEvent('auxclick', { bubbles: true, button: 1 })));
  expect(closed).toEqual(['thread', 'thread']);
});

test.skipIf(!hasDom)('past 60 artifacts the first 48 show until "Show all"; a host card replaces the default only where it draws one', () => {
  const artifacts = Array.from({ length: 61 }, (_, i) => ({ id: `a${i}`, path: `f${i}.md`, name: `f${i}`, comments: 0, face: { type: 'file', kind: 'markdown' } as const }));
  const host = draw(
    <space.SpaceOverview
      overview={overviewView({
        artifacts,
        files: [
          { path: 'a.md', subtitle: 'Notes', kind: 'markdown' },
          { path: 'b.md', subtitle: 'Notes', kind: 'markdown' },
        ],
      })}
      links={noLinks}
      onOpenThread={noop}
      onOpenFile={noop}
      onOpenArtifact={noop}
      renderFile={(file) => (file.path === 'b.md' ? <div className="live-card">live</div> : undefined)}
    />,
  );
  expect(host.querySelectorAll('.pn-space-art').length).toBe(48);
  const all = host.querySelector<HTMLButtonElement>('.pn-space-show-all')!;
  expect(all.textContent).toBe('Show all 61');
  act(() => all.click());
  expect(host.querySelectorAll('.pn-space-art').length).toBe(61);
  expect([...host.querySelectorAll('.pn-space-file-card, .live-card')].map((c) => c.textContent)).toEqual(['a.mdNotes', 'live']);
  expect([...host.querySelectorAll('.pn-space-ov-heading')].map((h) => h.textContent)).toEqual(['Key files2', 'Artifacts61']);
});

test.skipIf(!hasDom)('adding a link shows its error and keeps the words; a failed send puts them back', async () => {
  const results: import('./SpaceOverview').SpaceLinkAdd[] = [{ error: 'Already linked' }, { sent: Promise.resolve('Sign in first.') }, { sent: Promise.resolve(undefined) }];
  const host = draw(
    <space.SpaceOverview
      overview={overviewView()}
      links={{ ...noLinks, canAdd: true, onAdd: async () => results.shift()! }}
      onOpenThread={noop}
      onOpenFile={noop}
      onOpenArtifact={noop}
    />,
  );
  const input = host.querySelector<HTMLInputElement>('.pn-space-link-input')!;
  const type = (value: string) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => {
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  };
  const submit = async () => {
    await act(async () => {
      host.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  };
  type('https://github.com/a/b/pull/1');
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Already linked');
  expect(input.value).toBe('https://github.com/a/b/pull/1');
  await submit();
  expect(host.querySelector('[role="alert"]')?.textContent).toBe('Sign in first.');
  expect(input.value).toBe('https://github.com/a/b/pull/1');
  await submit();
  expect(host.querySelector('[role="alert"]')).toBeNull();
  expect(input.value).toBe('');

  act(() => root!.render(<space.SpaceOverview overview={overviewView()} links={noLinks} onOpenThread={noop} onOpenFile={noop} onOpenArtifact={noop} />));
  expect(host.querySelector('.pn-space-links')).toBeNull();
});

test.skipIf(!hasDom)('a kind mark fades when done, turns amber when it waits on you, accent while an agent writes', () => {
  expect(space.kindTone({ stage: 'done', needsYou: true, agents: 1 })).toBe('done');
  expect(space.kindTone({ stage: 'started', needsYou: true, agents: 1 })).toBe('risk');
  expect(space.kindTone({ stage: 'writing', needsYou: false, agents: 1 })).toBe('accent');
  expect(space.kindTone({ stage: 'sent_back', needsYou: false, agents: 0 })).toBe('accent');
  expect(space.kindTone({ stage: 'writing', needsYou: false, agents: 0 })).toBe('icon');
});
