/**
 * The host telling a page's guard that the person pressed Tab in the host (artifactPort.ts `watchFocusIn`). What
 * regresses: a keyboard-only person who tabs into an agent's page and presses Enter at once cannot act there, because
 * the host's word reaches the guard only after their Enter (it must go at the Tab's keydown, before focus moves); or
 * a key that is not the person's Tab tells the guard so.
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
    const stop = watchFocusIn(frame, channel.port1);
    undo.push(stop, () => channel.port1.close(), () => channel.port2.close());
    return { got, stop };
  }
  const key = (init: KeyboardEventInit, trusted = true) => {
    const event = new KeyboardEvent('keydown', { bubbles: true, ...init });
    if (trusted) Object.defineProperty(event, 'isTrusted', { value: true });
    document.dispatchEvent(event);
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  test("the person's Tab in the host tells every action frame's guard, at its keydown", async () => {
    const a = setup();
    const b = setup();
    key({ key: 'Tab', shiftKey: true });
    await settle();
    expect(a.got).toEqual([{ type: ARTIFACT_FOCUS_MESSAGE }]);
    expect(b.got).toEqual([{ type: ARTIFACT_FOCUS_MESSAGE }]);
  });

  test("another key, a script's Tab, or a frame that is gone says nothing", async () => {
    const { got, stop } = setup();
    key({ key: 'Enter' });
    key({ key: 'Tab' }, false);
    stop();
    key({ key: 'Tab' });
    await settle();
    expect(got).toEqual([]);
  });
});
