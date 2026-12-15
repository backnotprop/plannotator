/**
 * The host telling a page's guard that the person's Tab moved focus into its frame (artifactPort.ts `watchFocusIn`).
 * What regresses: a Tab that stayed in the host (or one a handler cancelled) telling a frame, so focus the page takes
 * with its own focus() a moment later counts as the person's; a frame the Tab did not go into hearing of it; or the
 * frame the Tab went into not hearing of it, so a keyboard-only person cannot act there.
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
    return { frame, got, stop };
  }
  const trusted = <T extends Event>(event: T): T => {
    Object.defineProperty(event, 'isTrusted', { value: true });
    return event;
  };
  const tab = (cancel = false) => {
    const event = trusted(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    if (cancel) event.preventDefault();
    document.dispatchEvent(event);
  };
  // Focus leaving the host window, as a Tab into a frame (or a page's own focus()) does.
  const blur = () => window.dispatchEvent(trusted(new FocusEvent('blur')));
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

  test("the person's Tab into a frame tells that frame's guard only, with the Tab's time", async () => {
    const a = setup();
    const b = setup();
    tab();
    a.frame.focus();
    blur();
    await settle();
    expect(a.got).toEqual([{ type: ARTIFACT_FOCUS_MESSAGE, at: expect.any(Number) }]);
    expect(b.got).toEqual([]);
  });

  test('a Tab that stayed in the host, or was cancelled, tells no frame when a page takes focus after it', async () => {
    const a = setup();
    const send = document.createElement('button');
    document.body.append(send);
    tab();
    send.focus();
    a.frame.focus();
    blur();
    tab(true);
    blur();
    await settle();
    expect(a.got).toEqual([]);
  });

  test('a frame that took focus from the one the Tab went into gets nothing', async () => {
    const a = setup();
    const b = setup();
    tab();
    a.frame.focus();
    blur();
    b.frame.focus();
    await settle();
    expect(a.got).toEqual([]);
    expect(b.got).toEqual([]);
  });
});
