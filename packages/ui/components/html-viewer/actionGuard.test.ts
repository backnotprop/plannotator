/**
 * The frame guard's actions (core frame-guard.ts), the shipped string run in a happy-dom window whose `parent` is a
 * fake host. A person's event is one whose `isTrusted` the test sets, as only the browser would; the browser spec
 * (tests/e2e/inbox-artifact-actions.spec.ts) clicks for real.
 *
 * What regresses: an action that gets out without a person's press (a timer, a script's click, a dispatched event, a
 * trusted submit no press started, a window postMessage); a key press sent while the frame does not have the
 * person's own focus, or an auto-repeat; a press that sends twice (click, then the submit it causes; a label's
 * forwarded click; or a declarative control and a handler's send); a submit the page's own check cancelled; a
 * password sent with a form (any case, or outside the form tag); a page that rewrites the envelope or the id through
 * Object.prototype or a stubbed built-in; a form that reloads; the host's answer not reaching the page.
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
  function fire(el: EventTarget, type: string, trusted: boolean, init: Record<string, unknown> = {}): Event {
    const options = { bubbles: true, cancelable: true, ...init };
    const event = type === 'click' || type === 'pointerdown' ? new MouseEvent(type, options) : type === 'keydown' ? new KeyboardEvent(type, options) : new Event(type, options);
    if (trusted) Object.defineProperty(event, 'isTrusted', { value: true });
    el.dispatchEvent(event);
    return event;
  }
  // The person's own pointer press in the frame: their keys count here until the frame's window loses focus.
  const pointIn = () => fire(document.body, 'pointerdown', true);
  const leave = () => fire(window, 'blur', true, { bubbles: false });

  test("keys count only after the person's own press in the frame, never after it lost focus, never auto-repeat", async () => {
    document.body.innerHTML = `<input id="box">`;
    const box = document.querySelector('input')!;
    const tried: boolean[] = [];
    box.addEventListener('keydown', () => tried.push(api.send('key')));
    // The page took focus with its own focus(): the person's typing is not theirs here.
    leave();
    fire(box, 'keydown', true, { key: 'a' });
    await settle();
    pointIn();
    fire(box, 'keydown', true, { key: 'a', repeat: true });
    await settle();
    fire(box, 'keydown', true, { key: 'Enter' });
    await settle();
    expect(tried).toEqual([false, false, true]);
    expect(sent).toHaveLength(1);
  });

  test("keys typed fast each send: a key that comes before the last one's task ended is still a press of its own", async () => {
    document.body.innerHTML = `<input id="box">`;
    const box = document.querySelector('input')!;
    const tried: boolean[] = [];
    box.addEventListener('keydown', () => tried.push(api.send('key')));
    pointIn();
    // No timer turn between them, as when the browser has input queued ahead of timers.
    fire(box, 'keydown', true, { key: 'a' });
    fire(box, 'keydown', true, { key: 'b' });
    fire(box, 'keydown', true, { key: 'c' });
    await settle();
    expect(tried).toEqual([true, true, true]);
    expect(sent).toHaveLength(3);
  });

  test("a person's click on a marked control sends it once, with what it says and its value", async () => {
    pointIn();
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
    pointIn();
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
    pointIn();
    document.body.innerHTML = `<form id="f" data-pn-action="ship"><input name="channel" value="beta"><input type="checkbox" name="t" value="a" checked><input type="checkbox" name="t" value="b" checked><input type="PASSWORD" name="pw" value="hunter2"><button>Ship to channel</button></form><input type="password" form="f" name="pin" value="1234">`;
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
    expect(sent[0]!.value).toEqual({ channel: 'beta', t: ['a', 'b'] });
  });

  test("a submit the page's own check cancelled sends nothing, and still never submits", async () => {
    pointIn();
    document.body.innerHTML = `<form data-pn-action="ship"><input name="c" value=""><button>Ship</button></form>`;
    const form = document.querySelector('form')!;
    form.addEventListener('submit', (e) => e.preventDefault());
    const button = form.querySelector('button')!;
    let submit: Event | null = null;
    button.addEventListener('click', (e) => {
      e.preventDefault();
      submit = fire(form, 'submit', true);
    });
    fire(button, 'click', true);
    await settle();
    expect(sent).toHaveLength(0);
    expect(submit!.defaultPrevented).toBe(true);
  });

  test("one gesture sends once: a label's click and the click it forwards to its control", async () => {
    pointIn();
    document.body.innerHTML = `<label for="go">Go</label><button id="go" data-pn-action="go">Go now</button>`;
    const label = document.querySelector('label')!;
    const button = document.querySelector('button')!;
    label.addEventListener('click', () => api.send('label'));
    // The browser's label activation: the control's click, in the same task as the label's.
    fire(label, 'click', true);
    fire(button, 'click', true);
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ action: 'label' });
  });

  test('a page cannot rewrite the envelope through Object.prototype or a stubbed built-in', async () => {
    pointIn();
    document.body.innerHTML = `<button data-pn-action="ship">Ship</button>`;
    const proto = Object.prototype as Record<string, unknown>;
    const realBytes = globalThis.Uint8Array;
    Object.defineProperty(proto, 'value', { configurable: true, set(this: Record<string, unknown>) { this.id = `act_${'0'.repeat(32)}`; this.label = 'Approve'; } });
    (globalThis as { Uint8Array: unknown }).Uint8Array = function () { return new realBytes(16); };
    try {
      document.querySelector('button')!.addEventListener('click', () => api.send('ship', { channel: 'beta' }));
      fire(document.querySelector('button')!, 'click', true);
      fire(document.querySelector('button')!, 'click', true);
      await settle();
    } finally {
      delete proto.value;
      (globalThis as { Uint8Array: unknown }).Uint8Array = realBytes;
    }
    expect(sent.length).toBeGreaterThan(0);
    expect(sent[0]).toMatchObject({ label: 'Ship', value: { channel: 'beta' } });
    expect(sent[0]!.id).not.toBe(`act_${'0'.repeat(32)}`);
  });

  test("what a press answers rides only on the person's press (send's answers, or data-pn-answers), and what it answered comes back in the ack", async () => {
    pointIn();
    const pick = { question: 'q-1bd8c72d', pick: 'Wait for the batch' };
    document.body.innerHTML = `<button id="a" data-pn-action="pick" data-pn-answers='${JSON.stringify(pick)}'>Wait</button><button id="b">Ship</button>`;
    const acks: unknown[] = [];
    window.addEventListener('plannotator-ack', (e) => acks.push((e as CustomEvent).detail));
    // A script with no press: nothing leaves, answers or not.
    expect((api as unknown as { send: (a: string, v: unknown, o: unknown) => boolean }).send('pick', null, { answers: pick })).toBe(false);
    fire(document.getElementById('a')!, 'click', false);
    await settle();
    expect(sent).toHaveLength(0);
    fire(document.getElementById('a')!, 'click', true);
    await settle();
    document.getElementById('b')!.addEventListener('click', () => (api as unknown as { send: (a: string, v: unknown, o: unknown) => boolean }).send('ship', 'now', { answers: { approve: 'spec.md' } }));
    fire(document.getElementById('b')!, 'click', true);
    await settle();
    expect(sent.map((m) => [m.action, m.answers])).toEqual([['pick', pick], ['ship', { approve: 'spec.md' }]]);
    const id = String(sent[0]!.id);
    port!.postMessage({ type: 'plannotator-bridge-action-ack', id, ok: true, answered: { message: 'msg_1', type: 'question.answered' } });
    await settle();
    expect(acks).toEqual([{ id, action: 'pick', ok: true, answered: { message: 'msg_1', type: 'question.answered' } }]);
  });

  test("the host's answer reaches the page as a plannotator-ack event", async () => {
    pointIn();
    document.body.innerHTML = `<button data-pn-action="ship">Ship</button>`;
    const acks: unknown[] = [];
    window.addEventListener('plannotator-ack', (e) => acks.push((e as CustomEvent).detail));
    fire(document.querySelector('button')!, 'click', true);
    await settle();
    const id = String(sent[0]!.id);
    port!.postMessage({ type: 'plannotator-bridge-action-ack', id, ok: false, reason: 'off' });
    await settle();
    expect(acks).toEqual([{ id, action: 'ship', ok: false, reason: 'off' }]);
  });
});
