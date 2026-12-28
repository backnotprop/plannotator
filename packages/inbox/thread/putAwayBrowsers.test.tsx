/** Which browsers put messages away (putAway.ts): the others are left as if it were not there. DOM-gated: DOM_TESTS=1. */
import { expect, test } from 'bun:test';
import { AWAY_FROM, awayFromHere, createPutAway } from './putAway';
import { browser, layOutByHand, patch } from './putAway.fixtures';

layOutByHand();
const dom = test.skipIf(typeof document === 'undefined');

const ENGINES: [string, string, boolean][] = [
  ['Safari', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Safari/605.1.15', false],
  ['Chrome on an iPhone', 'Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0.0.0 Mobile/15E148 Safari/604.1', false],
  ['Firefox', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:146.0) Gecko/20100101 Firefox/146.0', false],
  ['Chrome', 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36', true],
];
for (const [name, userAgent, on] of ENGINES) {
  dom(`${name}: ${on ? 'listens, observes and waits' : 'no listener, observer or timer is left behind'}`, async () => {
    browser(userAgent);
    expect(awayFromHere()).toBe(on ? AWAY_FROM : Infinity);
    const made = { listeners: 0, observers: 0, timers: 0 };
    const scroller = document.createElement('div');
    const message = scroller.appendChild(document.createElement('article'));
    for (const target of [scroller, document, window]) patch(target, 'addEventListener', () => void made.listeners++);
    patch(globalThis, 'ResizeObserver', class {
      constructor() {
        made.observers++;
      }
      observe() {}
      disconnect() {}
    });
    for (const wait of ['setTimeout', 'requestAnimationFrame', 'requestIdleCallback']) patch(globalThis, wait, () => ++made.timers);
    const put = createPutAway({ elements: new Map([['m1', message]]), idOf: () => 'm1', notify: () => {}, awayFrom: awayFromHere() });
    put.start(scroller);
    put.far('m1', true);
    put.far('m1', false);
    put.far('m1', true);
    put.refit();
    put.drawn();
    put.back('m1');
    if (on) for (const count of Object.values(made)) expect(count).toBeGreaterThan(0);
    else expect(made).toEqual({ listeners: 0, observers: 0, timers: 0 });
    put.stop();
  });
}
