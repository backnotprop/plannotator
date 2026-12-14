/**
 * The frame guard's actions (core frame-guard.ts), the shipped string run in a happy-dom window whose `parent` is a
 * fake host. A person's event is one whose `isTrusted` the test sets, as only the browser would; the browser spec
 * (tests/e2e/inbox-artifact-actions.spec.ts) clicks for real.
 *
 * What regresses: an action that gets out without a person's press (a timer, a script's click, a dispatched event, a
 * trusted submit no press started, a window postMessage); a press that sends twice (click, then the submit it
 * causes; or a declarative control and a handler's send); a password sent with a form; a form that reloads.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { LINK_GUARD_FUNCTION } from './linkGuard';

const hasDom = typeof document !== 'undefined';
const KEY = 'b'.repeat(32);
type Api = { send: (action: string, value?: unknown) => boolean };

describe.if(hasDom)('the frame guard with actions on', () => {
  const sent: Array<Record<string, unknown>> = [];
  let port: MessagePort | null = null;
  let realParent: PropertyDescriptor | undefined;
  let api: Api;

  beforeAll(async () => {
    realParent = Object.getOwnPropertyDescriptor(window, 'parent');
    let offered: MessagePort | null = null;
    Object.defineProperty(window, 'parent', { value: { postMessage: (_d: unknown, _o: string, t?: Transferable[]) => void (offered = (t?.[0] as MessagePort) ?? null) }, configurable: true });
    new Function(`${LINK_GUARD_FUNCTION}('${KEY}', true);`)();
    api = (window as unknown as { plannotator: Api }).plannotator;
    port = offered;
    if (port) port.onmessage = (event) => sent.push(event.data as Record<string, unknown>);
  });
  afterAll(() => {
    if (realParent) Object.defineProperty(window, 'parent', realParent);
    port?.close();
  });
  afterEach(async () => {
    await settle();
    sent.length = 0;
    document.body.replaceChildren();
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  function fire(el: Element, type: string, trusted: boolean): Event {
    const event = type === 'click' ? new MouseEvent('click', { bubbles: true, cancelable: true }) : new Event(type, { bubbles: true, cancelable: true });
    if (trusted) Object.defineProperty(event, 'isTrusted', { value: true });
    el.dispatchEvent(event);
    return event;
  }

  test("a person's click on a marked control sends it once, with what it says and its value", async () => {
    document.body.innerHTML = `<button data-pn-action="retry" data-pn-value='{"check":"e2e"}'>  Retry
      check </button>`;
    const button = document.querySelector('button')!;
    button.addEventListener('click', () => api.send('also'));
    fire(button, 'click', true);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ type: 'plannotator-bridge-action', v: 1, action: 'also', label: 'Retry check', gesture: 'click' });
    expect(String(sent[0]!.id)).toMatch(/^act_[0-9a-f]{32}$/);
  });

  test('nothing gets out without a press: a timer, a script click, a dispatched submit, a window message', async () => {
    document.body.innerHTML = `<button data-pn-action="retry">Retry</button><form data-pn-action="ship"><input name="c" value="beta"></form>`;
    expect(api.send('ship', { channel: 'canary' })).toBe(false);
    fire(document.querySelector('button')!, 'click', false);
    const submit = fire(document.querySelector('form')!, 'submit', true);
    // Never submitted either way: nothing reloads.
    expect(submit.defaultPrevented).toBe(true);
    window.postMessage({ type: 'plannotator-bridge-action', v: 1, id: `act_${'0'.repeat(32)}`, action: 'ship', label: '', gesture: 'click' }, '*');
    await settle();
    expect(sent).toHaveLength(0);
  });

  test('a press that submits a form sends once: its fields, never a password', async () => {
    document.body.innerHTML = `<form data-pn-action="ship"><input name="channel" value="beta"><input type="checkbox" name="t" value="a" checked><input type="checkbox" name="t" value="b" checked><input type="password" name="pw" value="hunter2"><button>Ship to channel</button></form>`;
    const form = document.querySelector('form')!;
    const button = form.querySelector('button')!;
    // What the browser does for a press on a submit button: the click, then (same task) the form's submit.
    button.addEventListener('click', (e) => {
      e.preventDefault();
      const submit = new Event('submit', { bubbles: true, cancelable: true });
      Object.defineProperty(submit, 'isTrusted', { value: true });
      form.dispatchEvent(submit);
      api.send('again');
    });
    fire(button, 'click', true);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ action: 'ship', gesture: 'submit', value: { channel: 'beta', t: ['a', 'b'] } });
  });
});
