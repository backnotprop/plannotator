/**
 * Decision mode's keys act from wherever focus is in the dialog (the card's title too), and never from a field.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */

import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { setSingleKeys } from '../shortcuts/prefs';
import { useDecisionKeys } from './decisionKeys';

const hasDom = typeof document !== 'undefined';
const clicks: string[] = [];

function Dialog({ accept, layered = false }: { accept: boolean; layered?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useDecisionKeys(ref, layered);
  return (
    <dialog ref={ref} open>
      <article data-decision-card="">
        <div data-decision-question="">
          <fieldset>
            <p tabIndex={-1} data-question-part="prompt">Ship it?</p>
            {['a', 'b', 'c'].map((c) => <input key={c} type="radio" name="q" data-question-control="" data-c={c} onClick={() => clicks.push(c)} readOnly />)}
            <textarea data-note="" />
            {accept && <button type="button" data-question-accept="" onClick={() => clicks.push('accept')}>Accept recommended</button>}
          </fieldset>
        </div>
      </article>
      <button type="button" data-decision-send="" onClick={() => clicks.push('send')}>Send</button>
    </dialog>
  );
}

describe.skipIf(!hasDom)('decision keys', () => {
  let root: Root;
  let host: HTMLElement;
  const mount = async (props: { accept: boolean; layered?: boolean }) => act(async () => root.render(<Dialog {...props} />));
  const press = (from: Element, key: string, init: KeyboardEventInit = {}) => {
    const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init });
    from.dispatchEvent(event);
    return event.defaultPrevented;
  };
  const q = (sel: string) => host.querySelector(sel)!;

  beforeEach(() => {
    clicks.length = 0;
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  test('from the focused title, from nothing focused and from a choice: one press picks, Enter accepts then sends', async () => {
    await mount({ accept: true });
    const title = q('[data-question-part="prompt"]') as HTMLElement;
    title.focus();
    expect(press(title, '2')).toBe(true);
    expect(press(document.body, '3')).toBe(true);
    expect(press(q('[data-c="a"]'), '1')).toBe(true);
    expect(press(title, 'Enter')).toBe(true);
    expect(clicks).toEqual(['b', 'c', 'a', 'accept']);
    await mount({ accept: false });
    expect(press(q('[data-c="a"]'), 'Enter')).toBe(true);
    expect(clicks.at(-1)).toBe('send');
  });

  test('a field keeps its digits and its Enter; a button keeps its own Enter; a layer over the card keeps every key', async () => {
    await mount({ accept: true });
    const note = q('textarea');
    for (const key of ['1', '9', 'Enter']) expect(press(note, key)).toBe(false);
    expect(press(q('[data-decision-send]'), 'Enter')).toBe(false);
    expect(press(q('[data-c="a"]'), '1', { metaKey: true })).toBe(false);
    expect(press(q('[data-c="a"]'), '4')).toBe(false);
    await mount({ accept: true, layered: true });
    expect(press(document.body, '1')).toBe(false);
    expect(clicks).toEqual([]);
  });

  test('a picture viewer open anywhere, or Single-key shortcuts off: no key acts', async () => {
    await mount({ accept: true });
    const title = q('[data-question-part="prompt"]');
    const viewer = document.body.appendChild(document.createElement('div'));
    viewer.setAttribute('data-image-lightbox', '');
    for (const key of ['1', 'Enter']) expect(press(title, key)).toBe(false);
    viewer.remove();
    setSingleKeys(false);
    try {
      for (const key of ['1', 'Enter']) expect(press(title, key)).toBe(false);
    } finally {
      setSingleKeys(true);
    }
    expect(clicks).toEqual([]);
    expect(press(title, '1')).toBe(true);
  });
});
