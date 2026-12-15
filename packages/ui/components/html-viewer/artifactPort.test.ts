/**
 * The host telling a page's guard that the person's own Tab brought focus in (artifactPort.ts `watchFocusIn`). What
 * regresses: a keyboard-only person who tabs into an agent's page in Chromium cannot act there, because Chromium fires
 * no focus event on the frame element, only the host window's blur, a task after the Tab; or a blur that is not the
 * person's Tab tells the guard so.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { ARTIFACT_FOCUS_MESSAGE } from '@plannotator/core/artifact-action';
import { watchFocusIn } from './artifactPort';

const hasDom = typeof document !== 'undefined';

describe.if(hasDom)('watchFocusIn', () => {
  const undo: (() => void)[] = [];
  afterEach(() => {
    for (const u of undo.splice(0)) u();
    document.body.replaceChildren();
  });

  function setup() {
    const frame = document.createElement('iframe');
    document.body.append(frame);
    const channel = new MessageChannel();
    const got: unknown[] = [];
    channel.port2.onmessage = (event) => got.push(event.data);
    undo.push(watchFocusIn(frame, channel.port1), () => channel.port1.close(), () => channel.port2.close());
    // Where focus is after the Tab: the frame element, as the browser reports it.
    const focusOnFrame = () => Object.defineProperty(document, 'activeElement', { value: frame, configurable: true });
    undo.push(() => delete (document as unknown as Record<string, unknown>).activeElement);
    return { got, focusOnFrame };
  }
  const trusted = <T extends Event>(event: T) => (Object.defineProperty(event, 'isTrusted', { value: true }), event);
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  const tab = () => document.dispatchEvent(trusted(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })));

  test("Tab into the frame, seen only as the host window's blur a task later (Chromium), tells the guard", async () => {
    const { got, focusOnFrame } = setup();
    tab();
    await new Promise((resolve) => setTimeout(resolve, 5));
    focusOnFrame();
    window.dispatchEvent(trusted(new Event('blur')));
    await settle();
    expect(got).toEqual([{ type: ARTIFACT_FOCUS_MESSAGE }]);
  });

  test('a blur after the person clicked instead says nothing', async () => {
    const { got, focusOnFrame } = setup();
    tab();
    document.dispatchEvent(trusted(new PointerEvent('pointerdown', { bubbles: true })));
    focusOnFrame();
    window.dispatchEvent(trusted(new Event('blur')));
    await settle();
    expect(got).toEqual([]);
  });
});
