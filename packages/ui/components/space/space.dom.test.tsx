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
