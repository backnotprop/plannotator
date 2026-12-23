/**
 * The people row draws plain face buttons first and mounts Base UI's popover once the page is idle or at the first
 * hover, focus or press, so a space's first draw doesn't pay for it. What regresses: a press, hover or focus made
 * before the popover mounts is lost (no card, focus dropped to the page), a late mount takes focus back from where
 * the person moved it, or an open card keeps showing stale presence. Hover before the mount is checked in a browser:
 * happy-dom has no :hover. A file of its own so every test starts before
 * the mount.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, spyOn, test } from 'bun:test';
import React, { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { expectFocusOn } from '../../../../tests/helpers/focus';
import type { SpaceAgent, SpacePerson } from './types';

const hasDom = typeof document !== 'undefined';
const people = (hasDom ? await import('./SpacePeople') : {}) as typeof import('./SpacePeople');
const overview = (hasDom ? await import('./SpaceOverview') : {}) as typeof import('./SpaceOverview');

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

const settle = () => act(async () => await new Promise((resolve) => setTimeout(resolve, 30)));

const agent = (id: string, kind: 'online' | 'offline', step?: string): SpaceAgent => ({ id, name: id, presence: { kind }, step });
const person = (id: string, me: boolean, agents: SpaceAgent[]): SpacePerson => ({ id, name: id, me, agents });
const crew = (step?: string) => [person('You', true, []), person('Bo', false, [agent('Claude', 'online', step)]), person('Cy', false, [])];

const face = (host: HTMLElement, name: string) =>
  [...host.querySelectorAll<HTMLButtonElement>('.pn-space-face-button')].find((b) => b.getAttribute('aria-label') === name)!;
const card = () => document.querySelector('[role="dialog"]');

test.skipIf(!hasDom)('faces are plain buttons until the popover mounts, then the same faces', async () => {
  const host = draw(<people.SpacePeople people={crew()} now={0} />);
  const before = face(host, 'Bo');
  expect(before.getAttribute('aria-expanded')).toBe('false');
  await settle();
  expect(face(host, 'Bo')).not.toBe(before);
  expect([...host.querySelectorAll('.pn-space-face-button')].map((b) => b.getAttribute('aria-label'))).toEqual(['You', 'Bo', 'Cy']);
});

test.skipIf(!hasDom)("a press before the popover mounts opens that person's card", async () => {
  const host = draw(<people.SpacePeople people={crew()} now={0} />);
  act(() => face(host, 'Bo').click());
  await settle();
  expect(card()?.querySelector('.pn-space-card-person span')?.textContent).toBe('Bo');
});

test.skipIf(!hasDom)('focus on a face before the popover mounts stays on that face', async () => {
  const host = draw(<people.SpacePeople people={crew()} now={0} />);
  act(() => face(host, 'Cy').focus());
  await settle();
  expectFocusOn(face(host, 'Cy'), 'the Cy face after the popover mounted');
});

test.skipIf(!hasDom)('a late mount does not take focus back from where the person moved it', async () => {
  const outside = document.createElement('button');
  outside.textContent = 'Elsewhere';
  document.body.appendChild(outside);
  const host = draw(<people.SpacePeople people={crew()} now={0} />);
  act(() => outside.focus());
  await settle();
  expectFocusOn(outside, 'the button focus moved to');
  expect(host.querySelector('.pn-space-face-button')).not.toBeNull();
});

test.skipIf(!hasDom)('an open card follows presence changes', async () => {
  const host = draw(<people.SpacePeople people={crew('Build')} now={0} />);
  await settle();
  act(() => face(host, 'Bo').click());
  await settle();
  expect(card()?.querySelector('.pn-space-card-line')?.textContent).toBe('Working on Build');
  act(() => root!.render(<people.SpacePeople people={crew('Ship')} now={0} />));
  await settle();
  expect(card()?.querySelector('.pn-space-card-line')?.textContent).toBe('Working on Ship');
});

test.skipIf(!hasDom)('a link row\'s "…" keeps focus while the page settles', async () => {
  const host = draw(
    <overview.SpaceOverview
      overview={{
        thread: { questions: 0, forYou: false },
        decisions: { count: 0, today: 0 },
        files: [],
        artifacts: [],
        links: [{ url: 'https://x.test/1', key: 'x#1', provider: 'github', meta: 'Open' }],
      }}
      links={{ signedIn: true, canAdd: false, canRemove: true, onAdd: async () => ({ error: '' }), onRemove: async () => undefined }}
      onOpenThread={() => {}}
      onOpenFile={() => {}}
      onOpenArtifact={() => {}}
    />,
  );
  const more = host.querySelector<HTMLButtonElement>('.pn-space-link-more-button')!;
  act(() => more.focus());
  await settle();
  expectFocusOn(host.querySelector('.pn-space-link-more-button'), 'the link row menu button');
});

test.skipIf(!hasDom)("a tap before the popover mounts opens the card on its own click", async () => {
  const host = draw(<people.SpacePeople people={crew()} now={0} />);
  const bo = face(host, 'Bo');
  act(() => {
    bo.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch' }));
  });
  act(() => bo.click());
  await settle();
  expect(card()?.querySelector('.pn-space-card-person span')?.textContent).toBe('Bo');
});

test.skipIf(!hasDom)("removing the open card's person closes the card, and it stays closed if they come back", async () => {
  const host = draw(<people.SpacePeople people={crew()} now={0} />);
  await settle();
  act(() => face(host, 'Bo').click());
  await settle();
  expect(card()).not.toBeNull();
  act(() => root!.render(<people.SpacePeople people={crew().filter((one) => one.id !== 'Bo')} now={0} />));
  await settle();
  expect(card()).toBeNull();
  act(() => root!.render(<people.SpacePeople people={crew()} now={0} />));
  await settle();
  expect(card()).toBeNull();
});

test.skipIf(!hasDom)('after a press before the mount opened the card, the next press on that face closes it', async () => {
  const host = draw(<people.SpacePeople people={crew()} now={0} />);
  act(() => face(host, 'Bo').click());
  await settle();
  expect(card()).not.toBeNull();
  act(() => face(host, 'Bo').click());
  await settle();
  expect(card()).toBeNull();
});

test.skipIf(!hasDom)('after a press before the mount opened one card, pressing another face then the first switches to it', async () => {
  const host = draw(<people.SpacePeople people={crew()} now={0} />);
  act(() => face(host, 'Bo').click());
  await settle();
  expect(card()?.querySelector('.pn-space-card-person span')?.textContent).toBe('Bo');
  act(() => face(host, 'Cy').click());
  await settle();
  expect(card()?.querySelector('.pn-space-card-person span')?.textContent).toBe('Cy');
  act(() => face(host, 'Bo').click());
  await settle();
  expect(card()?.querySelector('.pn-space-card-person span')?.textContent).toBe('Bo');
});

test.skipIf(!hasDom)('the card closes only when the person it shows leaves, after switching faces', async () => {
  const host = draw(<people.SpacePeople people={crew()} now={0} />);
  act(() => face(host, 'Bo').click());
  await settle();
  act(() => face(host, 'Cy').click());
  await settle();
  act(() => root!.render(<people.SpacePeople people={crew().filter((one) => one.id !== 'Bo')} now={0} />));
  await settle();
  expect(card()?.querySelector('.pn-space-card-person span')?.textContent).toBe('Cy');
  act(() => root!.render(<people.SpacePeople people={crew().filter((one) => one.id !== 'Bo' && one.id !== 'Cy')} now={0} />));
  await settle();
  expect(card()).toBeNull();
});

test.skipIf(!hasDom)('a card a hover opened before the mount closes when its person leaves, and stays closed', async () => {
  // happy-dom has no :hover; the face under the pointer is the one hovered.
  const matches = Element.prototype.matches;
  const hovered = function (this: Element, selector: string): boolean {
    return selector === ':hover' ? this.getAttribute('aria-label') === 'Bo' : matches.call(this, selector);
  };
  const hover = spyOn(Element.prototype, 'matches').mockImplementation(hovered as Element['matches']);
  try {
    const host = draw(<people.SpacePeople people={crew()} now={0} />);
    act(() => {
      face(host, 'Bo').dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'mouse' }));
    });
    await act(async () => await new Promise((resolve) => setTimeout(resolve, 260)));
    expect(card()?.querySelector('.pn-space-card-person span')?.textContent).toBe('Bo');
    act(() => root!.render(<people.SpacePeople people={crew().filter((one) => one.id !== 'Bo')} now={0} />));
    await settle();
    expect(card()).toBeNull();
    act(() => root!.render(<people.SpacePeople people={crew()} now={0} />));
    await settle();
    expect(card()).toBeNull();
  } finally {
    hover.mockRestore();
  }
});
