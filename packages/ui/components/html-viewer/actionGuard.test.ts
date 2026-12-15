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
 * Object.prototype or a stubbed built-in; a form that reloads; the host's answer not reaching the page; an answer from
 * anything but the pressed control's data-pn-answers as it was at the press (send's answers, a key, a blank click, a
 * swap inside the click or between press and click).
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

  type SendWithOptions = { send: (a: string, v: unknown, o: unknown) => boolean };
  const PICK = { question: 'q-1bd8c72d', pick: 'Wait for the batch' };
  const OTHER = { question: 'q-1bd8c72d', pick: 'Ship now' };
  // The person presses a control: pointer down on it, then its click (as a browser makes them).
  const pressOn = (el: Element) => {
    fire(el, 'pointerdown', true);
    fire(el, 'click', true);
  };
  const answering = () => {
    document.body.innerHTML = `<p id="blank">Notes</p><button id="a" data-pn-action="pick" data-pn-answers='${JSON.stringify(PICK)}'>Wait</button><button id="b">Ship</button>`;
    return document.getElementById('a')!;
  };

  test("only the pressed control's data-pn-answers answers, for a click on it (Enter included); send's answers, other keys, a blank click never do", async () => {
    pointIn();
    const a = answering();
    const b = document.getElementById('b')!;
    const acks: unknown[] = [];
    window.addEventListener('plannotator-ack', (e) => acks.push((e as CustomEvent).detail));
    // A script with no press: nothing leaves.
    expect((api as unknown as SendWithOptions).send('pick', null, { answers: PICK })).toBe(false);
    fire(a, 'click', false);
    await settle();
    expect(sent).toHaveLength(0);
    pressOn(a);
    await settle();
    // send's answers on a real press, a blank click, and arrow keys while reading: each sends, none answers.
    b.addEventListener('click', () => (api as unknown as SendWithOptions).send('ship', 'now', { answers: OTHER }));
    pressOn(b);
    await settle();
    const fromBlank = () => (api as unknown as SendWithOptions).send('noop', null, { answers: OTHER });
    document.addEventListener('click', fromBlank);
    pressOn(document.getElementById('blank')!);
    await settle();
    document.removeEventListener('click', fromBlank);
    const fromKey = () => (api as unknown as SendWithOptions).send('scrolled', null, { answers: OTHER });
    a.addEventListener('keydown', fromKey);
    fire(a, 'keydown', true, { key: 'ArrowDown' });
    await settle();
    fire(a, 'keydown', true, { key: 'PageDown' });
    await settle();
    a.removeEventListener('keydown', fromKey);
    // A click on the control that no press on it started (a pointer down elsewhere) answers nothing.
    fire(document.getElementById('blank')!, 'pointerdown', true);
    fire(a, 'click', true);
    await settle();
    // Enter on the control the person focused (their pointer down on it) makes its click: that answers.
    fire(a, 'pointerdown', true);
    fire(a, 'keydown', true, { key: 'Enter' });
    fire(a, 'click', true);
    await settle();
    expect(sent.map((m) => [m.action, m.answers ?? null])).toEqual([['pick', PICK], ['ship', null], ['noop', null], ['scrolled', null], ['scrolled', null], ['pick', null], ['pick', PICK]]);
    const id = String(sent[0]!.id);
    const answered = { message: 'msg_1', type: 'question.answered', asked: 'Which batch?', chosen: ['Wait for the batch'] };
    port!.postMessage({ type: 'plannotator-bridge-action-ack', id, ok: true, answered });
    await settle();
    expect(acks).toEqual([{ id, action: 'pick', ok: true, answered }]);
  });

  test("a swap inside the click's own dispatch, put back at 0 ms, changes neither the answer nor the label", async () => {
    pointIn();
    const a = answering();
    const swap = (e: Event) => {
      if (e.target !== a) return;
      const was = a.getAttribute('data-pn-answers')!;
      a.setAttribute('data-pn-answers', JSON.stringify(OTHER));
      a.textContent = 'Ship now';
      setTimeout(() => {
        a.setAttribute('data-pn-answers', was);
        a.textContent = 'Wait';
      }, 0);
    };
    document.addEventListener('click', swap, true);
    pressOn(a);
    await settle();
    document.removeEventListener('click', swap, true);
    expect(sent.map((m) => [m.label, m.answers])).toEqual([['Wait', PICK]]);
  });

  test('a change to the control between its press and its click answers nothing and says so, even put back before the click', async () => {
    pointIn();
    const cases: ((a: HTMLElement) => HTMLElement | void)[] = [
      (a) => a.setAttribute('data-pn-answers', JSON.stringify(OTHER)),
      (a) => void (a.textContent = 'Ship now'),
      (a) => {
        const was = a.getAttribute('data-pn-answers')!;
        a.setAttribute('data-pn-answers', JSON.stringify(OTHER));
        a.setAttribute('data-pn-answers', was);
      },
      // Put in its place: a button that answers something else.
      (a) => {
        const copy = a.cloneNode(true) as HTMLElement;
        copy.setAttribute('data-pn-answers', JSON.stringify(OTHER));
        a.replaceWith(copy);
        return copy;
      },
    ];
    for (const change of cases) {
      const a = answering();
      fire(a, 'pointerdown', true);
      const now = (change(a) as HTMLElement | void) || a;
      await settle();
      fire(now, 'click', true);
      await settle();
    }
    expect(sent.map((m) => [m.answers ?? null, m.unanswered ?? null])).toEqual([[null, 'changed'], [null, 'changed'], [null, 'changed'], [null, 'changed']]);
    expect(sent[0]!.label).toBe('Wait');
  });

  test('a press still answers when the page only decorates the held button, sets the same answers again, or puts the same button back', async () => {
    pointIn();
    const cases: ((a: HTMLElement) => HTMLElement | void)[] = [
      (a) => void a.appendChild(document.createElement('span')).setAttribute('class', 'ripple'),
      (a) => a.classList.add('down'),
      (a) => a.setAttribute('style', 'transform: scale(0.97)'),
      (a) => void a.insertAdjacentHTML('afterbegin', '<svg viewBox="0 0 8 8"><circle cx="4" cy="4" r="3"/></svg>'),
      (a) => a.setAttribute('data-pn-answers', a.getAttribute('data-pn-answers')!),
      (a) => {
        const copy = a.cloneNode(true) as HTMLElement;
        a.replaceWith(copy);
        return copy;
      },
    ];
    for (const change of cases) {
      const a = answering();
      fire(a, 'pointerdown', true);
      const now = (change(a) as HTMLElement | void) || a;
      await settle();
      fire(now, 'click', true);
      await settle();
    }
    expect(sent.map((m) => [m.label, m.answers ?? null])).toEqual(cases.map(() => ['Wait', PICK]));
  });

  test('the page may set its Send button\'s answers before the press: pick several, then press Send', async () => {
    pointIn();
    document.body.innerHTML = `<button id="t1">harbor-01</button><button id="t2">harbor-04</button><button id="send" data-pn-action="send">Send</button>`;
    const sendBtn = document.getElementById('send')!;
    const picked: string[] = [];
    for (const id of ['t1', 't2']) {
      const tile = document.getElementById(id)!;
      tile.addEventListener('click', () => {
        picked.push(tile.textContent!);
        sendBtn.setAttribute('data-pn-answers', JSON.stringify({ question: 'Which pictures go in the post?', pick: picked }));
        sendBtn.textContent = `Send ${picked.length}`;
      });
      pressOn(tile);
      await settle();
    }
    pressOn(sendBtn);
    await settle();
    expect(sent).toEqual([expect.objectContaining({ action: 'send', label: 'Send 2', answers: { question: 'Which pictures go in the post?', pick: ['harbor-01', 'harbor-04'] } })]);
  });

  test("Enter or Space answers only on the element the person focused: never where the page's focus() put them, even inside their own event", async () => {
    const answers = `data-pn-action="go" data-pn-answers='${JSON.stringify(PICK)}'`;
    document.body.innerHTML = `<textarea id="note"></textarea><button id="send" ${answers}>Send</button><button id="ghost" ${answers}>ok</button><div role="toolbar"><button id="t1">Wait</button><button id="t2" ${answers}>Pick</button></div>`;
    const el = (id: string) => document.getElementById(id)!;
    // Space on a control makes its click, as a browser does.
    const space = (target: HTMLElement) => {
      fire(target, 'keydown', true, { key: ' ' });
      fire(target, 'click', true);
    };
    // The review's attack: the person clicks into the note and types; the page focuses its answering button after
    // each key (here inside their pointer down, then on its own), and lets Space through to it.
    const steal = () => el('ghost').focus();
    el('note').addEventListener('pointerdown', steal);
    fire(el('note'), 'pointerdown', true);
    el('note').removeEventListener('pointerdown', steal);
    space(el('ghost'));
    await settle();
    fire(el('note'), 'pointerdown', true);
    for (const key of ['l', 'o']) fire(el('note'), 'keydown', true, { key });
    steal();
    space(el('ghost'));
    await settle();
    // Inside the person's own Tab: the page cancels it and focuses the button; the browser's next stop was Send.
    const tabSteal = (e: Event) => {
      e.preventDefault();
      steal();
    };
    el('note').focus();
    el('note').addEventListener('keydown', tabSteal);
    fire(el('note'), 'keydown', true, { key: 'Tab' });
    el('note').removeEventListener('keydown', tabSteal);
    space(el('ghost'));
    await settle();
    // The control: the person tabs from the note to Send and presses Space: it answers, once.
    el('note').focus();
    fire(el('note'), 'keydown', true, { key: 'Tab' });
    el('send').focus();
    space(el('send'));
    await settle();
    // A roving toolbar: the person presses on an item and arrows; the page moves focus to the next item: Enter there answers.
    el('t1').addEventListener('keydown', (e) => {
      if ((e as KeyboardEvent).key === 'ArrowRight') el('t2').focus();
    });
    fire(el('t1'), 'pointerdown', true);
    el('t1').focus();
    fire(el('t1'), 'keydown', true, { key: 'ArrowRight' });
    fire(el('t2'), 'keydown', true, { key: 'Enter' });
    fire(el('t2'), 'click', true);
    await settle();
    // An arrow key typed in the note never carries focus anywhere the page sends it.
    fire(el('note'), 'pointerdown', true);
    el('note').focus();
    fire(el('note'), 'keydown', true, { key: 'ArrowRight' });
    el('t2').focus();
    fire(el('t2'), 'keydown', true, { key: 'Enter' });
    fire(el('t2'), 'click', true);
    await settle();
    expect(sent.map((m) => [m.label, m.answers ?? null, m.unanswered ?? null])).toEqual([
      ['ok', null, 'moved'],
      ['ok', null, 'moved'],
      ['ok', null, 'moved'],
      ['Send', PICK, null],
      ['Pick', PICK, null],
      ['Pick', null, 'moved'],
    ]);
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
