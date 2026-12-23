/**
 * The switch between comment views. What these catch: a choice in the menu that does not reach the host, a count
 * shown while comments are hidden or when there are none, a host's label changed in case, a pending control that can still be pressed, and, on a
 * page that cannot draw comments beside the text, a control that offers the menu instead of opening the list.
 * Requires DOM (DOM_TESTS=1).
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { act, type ReactElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { CommentsView } from './commentsView';

const hasDom = typeof document !== 'undefined';
const controlModule = hasDom ? await import('./CommentsViewControl') : null;

let root: Root | null = null;

async function mount(node: ReactElement): Promise<void> {
  const host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    root.render(node);
  });
}

afterEach(async () => {
  const finished = root;
  root = null;
  if (finished !== null) await act(async () => finished.unmount());
  if (hasDom) document.body.innerHTML = '';
});

const button = () => document.querySelector<HTMLButtonElement>('[data-comments-view]')!;

describe.skipIf(!hasDom)('the comments view control', () => {
  test('opens a menu of the three views with the current one checked, and a choice reaches the host', async () => {
    const { CommentsViewControl } = controlModule!;
    const chosen: CommentsView[] = [];
    await mount(<CommentsViewControl view="beside" count={3} onChoose={(next) => chosen.push(next)} />);
    expect(button().getAttribute('data-comments-view')).toBe('beside');
    expect((button().textContent ?? '').endsWith('3')).toBe(true);
    await act(async () => button().click());
    const options = [...document.querySelectorAll<HTMLElement>('[data-comments-view-option]')];
    expect(options.map((option) => option.getAttribute('data-comments-view-option'))).toEqual(['beside', 'list', 'hidden']);
    expect(options.map((option) => option.getAttribute('aria-checked'))).toEqual(['true', 'false', 'false']);
    await act(async () => options[2]!.click());
    expect(chosen).toEqual(['hidden']);
  });

  test("a host's labels are used as given, in the case the host wrote them", async () => {
    const { CommentsViewControl } = controlModule!;
    await mount(
      <CommentsViewControl
        view="beside"
        count={3}
        onChoose={() => undefined}
        labels={{ comments: 'Fern API notes', beside: 'Beside the API text' }}
      />,
    );
    const name = button().getAttribute('aria-label') ?? '';
    expect(name.includes('Fern API notes')).toBe(true);
    expect(name.includes('Beside the API text')).toBe(true);
  });

  test('shows no count while comments are hidden or when there are none, and cannot be pressed while pending', async () => {
    const { CommentsViewControl } = controlModule!;
    await mount(
      <>
        <CommentsViewControl view="hidden" count={3} onChoose={() => undefined} />
        <CommentsViewControl view="list" count={0} onChoose={() => undefined} pending labels={{ pending: 'Comments come later' }} />
      </>,
    );
    const [hidden, pending] = [...document.querySelectorAll<HTMLButtonElement>('[data-comments-view]')];
    expect(/\d/.test(hidden!.textContent ?? '')).toBe(false);
    expect(/\d/.test(pending!.textContent ?? '')).toBe(false);
    expect(pending!.disabled).toBe(true);
    expect(pending!.getAttribute('aria-label')).toBe('Comments come later');
  });

  test('on a page that cannot draw comments beside the text it is one pressed-or-not button for the list, with no menu', async () => {
    const { CommentsViewControl } = controlModule!;
    let toggles = 0;
    const draw = (view: CommentsView) => (
      <CommentsViewControl
        view={view}
        count={2}
        besideAvailable={false}
        onChoose={() => undefined}
        onToggleList={() => {
          toggles += 1;
        }}
      />
    );
    await mount(draw('beside'));
    expect(button().getAttribute('data-comments-view')).toBe('closed');
    expect(button().getAttribute('aria-pressed')).toBe('false');
    await act(async () => button().click());
    expect(toggles).toBe(1);
    expect(document.querySelector('[data-comments-view-menu]') === null).toBe(true);
    await act(async () => root!.render(draw('list')));
    expect(button().getAttribute('data-comments-view')).toBe('list');
    expect(button().getAttribute('aria-pressed')).toBe('true');
  });
});
