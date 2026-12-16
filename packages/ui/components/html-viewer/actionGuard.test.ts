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
    // A layout for a DOM with none, taken by the guard as the browser's: each element's box is its data-box ("x y w
    // h"), else a row of its own by document order; the element at a point is the last one whose box holds it.
    const box = (el: Element) => {
      const given = el.getAttribute('data-box');
      if (given) return given.split(' ').map(Number) as [number, number, number, number];
      return [0, 1000 + [...document.querySelectorAll('*')].indexOf(el) * 30, 100, 20] as [number, number, number, number];
    };
    Element.prototype.getBoundingClientRect = function (this: Element) {
      const [x, y, w, h] = box(this);
      return new DOMRect(x, y, w, h);
    };
    Document.prototype.elementFromPoint = function (x: number, y: number) {
      const all = [...document.body.querySelectorAll('*')].reverse();
      return all.find((el) => {
        const [bx, by, w, h] = box(el);
        return x >= bx && x < bx + w && y >= by && y < by + h;
      }) ?? null;
    };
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
  // Focus moved, as the browser does it (after the press's own events) or a page's script does (inside one of them, or
  // from a timer): both are trusted focus events. This DOM's own focus() makes none, so the test makes them.
  const land = (el: HTMLElement) => {
    const was = document.activeElement;
    el.focus();
    if (was && was !== el && was !== document.body) fire(was, 'blur', true, { bubbles: false });
    fire(el, 'focus', true, { bubbles: false });
  };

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
    // Enter on the control the person focused (their pointer down on it, and the browser's focus) makes its click: that answers.
    fire(a, 'pointerdown', true);
    land(a);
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

  test("Enter or Space answers only on a control the person's own press focused and can see: the review's attacks answer nothing, the person's own Tab, arrow, label and click still answer", async () => {
    const answers = `data-pn-action="go" data-pn-answers='${JSON.stringify(PICK)}'`;
    document.body.innerHTML = `<textarea id="note"></textarea><button id="ghost" ${answers}>ok</button><input id="field2">
      <label for="ghost2" id="fake">notes</label><button id="ghost2" ${answers}>ok2</button>
      <button id="tiny" ${answers} data-box="5 5 2 2">tiny</button><button id="faded" ${answers} style="opacity:0">faded</button>
      <div role="toolbar"><button id="t1">Expand</button><button id="t2" ${answers}>Pick</button></div>
      <input type="radio" name="q" id="r1"><input type="radio" name="q" id="r2"><button id="send" ${answers}>Send</button>
      <label id="lab">Yes <input type="checkbox" id="cb" ${answers} style="opacity:0" data-box="0 0 1 1"></label>`;
    const el = (id: string) => document.getElementById(id)! as HTMLElement;
    // Space or Enter on the focused element makes its click, as a browser does.
    const key = (target: HTMLElement, k = ' ') => {
      fire(target, 'keydown', true, { key: k });
      fire(target, 'click', true);
    };
    const tab = (from: HTMLElement, to: HTMLElement, shift = false) => {
      fire(from, 'keydown', true, { key: 'Tab', shiftKey: shift });
      land(to);
    };
    const click = (target: HTMLElement, focuses: HTMLElement | null = target) => {
      fire(target, 'pointerdown', true);
      if (focuses) land(focuses);
      fire(target, 'click', true);
    };
    const later = () => new Promise((resolve) => setTimeout(resolve, 5));
    // A1b: on the person's Tab the page takes its button out of the order; focus lands on the next field as they
    // expect, and a later script focus onto the button is not theirs.
    click(el('note'));
    const outOfOrder = () => {
      el('ghost').tabIndex = -1;
    };
    el('note').addEventListener('keydown', outOfOrder);
    tab(el('note'), el('field2'));
    el('note').removeEventListener('keydown', outOfOrder);
    el('ghost').tabIndex = 0;
    await later();
    land(el('ghost'));
    key(el('ghost'));
    await settle();
    // A1: their Tab lands on the button, the page bounces focus to the note and later back: never theirs again.
    click(el('note'));
    tab(el('note'), el('ghost'));
    await later();
    land(el('note'));
    await later();
    land(el('ghost'));
    key(el('ghost'));
    await settle();
    // A2: a label for a button drawn as a text box; the page cancels its click and focuses the button inside it.
    const toGhost = (e: Event) => {
      e.preventDefault();
      land(el('ghost2'));
    };
    el('fake').addEventListener('click', toGhost);
    click(el('fake'), null);
    el('fake').removeEventListener('click', toGhost);
    key(el('ghost2'));
    await settle();
    // A3: ArrowDown in a toolbar (a reader scrolling; not its axis) and the page focuses its answering item.
    const rove = (e: Event) => {
      if ((e as KeyboardEvent).key.startsWith('Arrow')) land(el('t2'));
    };
    click(el('t1'));
    el('t1').addEventListener('keydown', rove);
    fire(el('t1'), 'keydown', true, { key: 'ArrowDown' });
    el('t1').removeEventListener('keydown', rove);
    key(el('t2'));
    await settle();
    // A3b: on the axis, but a dispatched focus event, then the page's own focus a moment later.
    click(el('t1'));
    const fake = () => {
      el('t2').dispatchEvent(new FocusEvent('focus'));
    };
    el('t1').addEventListener('keydown', fake);
    fire(el('t1'), 'keydown', true, { key: 'ArrowRight' });
    el('t1').removeEventListener('keydown', fake);
    await later();
    land(el('t2'));
    key(el('t2'));
    await settle();
    // Their own Tab onto a control they cannot see (a 2 px box, a fully faded one): nothing answers.
    el('ghost2').focus();
    tab(el('ghost2'), el('tiny'));
    key(el('tiny'));
    await settle();
    tab(el('tiny'), el('faded'));
    key(el('faded'));
    await settle();
    expect(sent.map((m) => [m.label, m.unanswered ?? null, m.answers ?? null])).toEqual([
      ['ok', 'moved', null],
      ['ok', 'moved', null],
      ['ok2', 'moved', null],
      ['Pick', 'moved', null],
      ['Pick', 'moved', null],
      ['tiny', 'moved', null],
      ['faded', 'moved', null],
    ]);
    sent.length = 0;
    // The controls. Tab then Space; Tab then Enter; Shift+Tab back.
    click(el('note'));
    tab(el('note'), el('ghost'));
    key(el('ghost'));
    await settle();
    tab(el('ghost'), el('field2'));
    tab(el('field2'), el('fake').nextElementSibling as HTMLElement);
    key(el('ghost2'), 'Enter');
    await settle();
    tab(el('ghost2'), el('field2'), true);
    tab(el('field2'), el('ghost'), true);
    key(el('ghost'), 'Enter');
    await settle();
    // A roving toolbar of buttons the person sees: an arrow on its axis, the page moves focus, Enter answers.
    click(el('t1'));
    el('t1').addEventListener('keydown', rove);
    fire(el('t1'), 'keydown', true, { key: 'ArrowRight' });
    el('t1').removeEventListener('keydown', rove);
    key(el('t2'), 'Enter');
    await settle();
    // An arrow within a radio group (the browser's own move), then Tab to Send and Enter.
    click(el('r1'));
    fire(el('r1'), 'keydown', true, { key: 'ArrowDown' });
    land(el('r2'));
    tab(el('r2'), el('send'));
    key(el('send'), 'Enter');
    await settle();
    // A checkbox drawn by its label (the native one hidden): the person clicks the label, then presses Space.
    click(el('lab'), el('cb'));
    key(el('cb'));
    await settle();
    // Firefox focuses the label's control while the label's click is still dispatched: that counts; when the page
    // cancels that click (and focuses the control itself), it does not.
    for (const cancel of [false, true]) {
      const inClick = (e: Event) => {
        if (cancel) e.preventDefault();
        land(el('cb'));
      };
      land(el('note'));
      el('lab').addEventListener('click', inClick);
      fire(el('lab'), 'pointerdown', true);
      fire(el('lab'), 'click', true);
      el('lab').removeEventListener('click', inClick);
      key(el('cb'));
      await settle();
    }
    // A click answers.
    click(el('send'));
    await settle();
    expect(sent.map((m) => [m.label, m.unanswered ?? null, m.answers ?? null])).toEqual([
      ['ok', null, PICK],
      ['ok2', null, PICK],
      ['ok', null, PICK],
      ['Pick', null, PICK],
      ['Send', null, PICK],
      ['Yes', null, PICK],
      ['Yes', null, PICK],
      ['Yes', 'moved', null],
      ['Send', null, PICK],
    ]);
  });

  test('answers it cannot read never lose the press: it goes saying so, and a control with answers but no data-pn-action goes by its words', async () => {
    pointIn();
    document.body.innerHTML = `<button id="a" data-pn-action="pick" data-pn-answers='{"question":"What's next?","pick":"Ship"}'>Ship</button>
      <button id="b" data-pn-action="pick" data-pn-answers='${JSON.stringify({ question: 'q-1bd8c72d', answer: 'Ship' })}'>Ship it</button>
      <button id="c" data-pn-action="mark" data-pn-answers='${JSON.stringify({ item: 'Rotate', result: 'done', note: 'x' })}'>Done</button>
      <button id="d" data-pn-answers='${JSON.stringify(PICK)}'> Wait  now </button>
      <button id="e" data-pn-action="pick" data-pn-answers='${JSON.stringify({ ...PICK, note: 'After the docs' })}'>With a note</button>
      <button id="f" data-pn-action="pick" data-pn-answers='${JSON.stringify({ ...PICK, note: 4 })}'>Bad note</button>`;
    for (const id of ['a', 'b', 'c', 'd', 'e', 'f']) {
      pressOn(document.getElementById(id)!);
      await settle();
    }
    expect(sent.map((m) => [m.action, m.label, m.answers ?? null, m.unanswered ?? null])).toEqual([
      ['pick', 'Ship', null, 'unreadable'],
      ['pick', 'Ship it', null, 'unreadable'],
      ['mark', 'Done', null, 'unreadable'],
      ['Wait now', 'Wait now', PICK, null],
      ['pick', 'With a note', { ...PICK, note: 'After the docs' }, null],
      ['pick', 'Bad note', null, 'unreadable'],
    ]);
  });

  // The person picks the page's radio (its click, then the change the browser fires in that same press).
  const pick = async (radio = document.querySelector<HTMLInputElement>('input[type=radio]')!) => {
    fire(radio, 'pointerdown', true);
    fire(radio, 'click', true);
    fire(radio, 'change', true);
    await settle();
  };

  test("a Send that sets what it answers in its own click handler answers with it; set between the press and its click, or on a key the person did not move to, it says why", async () => {
    pointIn();
    document.body.innerHTML = `<input type="radio" name="r" value="Wait for the batch" checked><button id="go" data-pn-action="go">Send</button><button id="na">Send it</button>`;
    const go = document.getElementById('go')!;
    const na = document.getElementById('na')!;
    const fromPicks = (el: HTMLElement) => () => el.setAttribute('data-pn-answers', JSON.stringify({ question: PICK.question, pick: document.querySelector<HTMLInputElement>('input:checked')!.value }));
    go.addEventListener('click', fromPicks(go));
    na.addEventListener('click', fromPicks(na));
    await pick();
    pressOn(go);
    await settle();
    await pick();
    pressOn(na);
    await settle();
    // Set while it was held: changed.
    go.removeAttribute('data-pn-answers');
    fire(go, 'pointerdown', true);
    go.setAttribute('data-pn-answers', JSON.stringify(OTHER));
    go.removeAttribute('data-pn-answers');
    fire(go, 'click', true);
    await settle();
    // Enter on it after the page's own focus(): moved.
    go.removeAttribute('data-pn-answers');
    land(go);
    fire(go, 'keydown', true, { key: 'Enter' });
    fire(go, 'click', true);
    await settle();
    expect(sent.map((m) => [m.action, m.answers ?? null, m.unanswered ?? null])).toEqual([
      ['go', PICK, null],
      ['Send it', PICK, null],
      ['go', null, 'changed'],
      ['go', null, 'moved'],
    ]);
  });

  test("Enter in a form's field the person moved to answers with the form's default button; anything else says to click it", async () => {
    const el = (id: string) => document.getElementById(id)! as HTMLElement;
    const form = (button = '') => {
      document.body.innerHTML = `<form><input id="txt"><button type="button" id="clear">Clear</button><button id="sub" data-pn-action="send" data-pn-answers='${JSON.stringify(PICK)}' ${button}>Send</button></form>`;
    };
    // The browser's implicit submission: Enter in the field clicks the form's default button.
    const enter = (change?: () => void) => {
      fire(el('txt'), 'keydown', true, { key: 'Enter' });
      change?.();
      fire(el('sub'), 'click', true);
    };
    const pointInto = () => {
      fire(el('txt'), 'pointerdown', true);
      land(el('txt'));
    };
    // The click that brought focus into the frame (the window's focus comes with it), then Enter.
    form();
    leave();
    fire(el('txt'), 'pointerdown', true);
    fire(window, 'focus', true, { bubbles: false });
    land(el('txt'));
    enter();
    await settle();
    // The field focused by the page's own focus().
    form();
    pointIn();
    land(el('txt'));
    enter();
    await settle();
    // The button the browser presses is not drawn where the person sees it.
    form('style="opacity:0"');
    pointInto();
    enter();
    await settle();
    // Its answers changed between the key and the click.
    form();
    pointInto();
    enter(() => el('sub').setAttribute('data-pn-answers', JSON.stringify(OTHER)));
    await settle();
    expect(sent.map((m) => [m.label, m.answers ?? null, m.unanswered ?? null])).toEqual([
      ['Send', PICK, null],
      ['Send', null, 'moved'],
      ['Send', null, 'moved'],
      ['Send', null, 'moved'],
    ]);
  });

  test("the host's word that the person left ends their choice with no blur: the page's focus back answers nothing, their next press does", async () => {
    const el = (id: string) => document.getElementById(id)! as HTMLElement;
    document.body.innerHTML = `<form><input id="txt"><button id="sub" data-pn-action="send" data-pn-answers='${JSON.stringify(PICK)}'>Send</button></form>`;
    const pointInto = () => {
      fire(el('txt'), 'pointerdown', true);
      land(el('txt'));
    };
    const enter = () => {
      fire(el('txt'), 'keydown', true, { key: 'Enter' });
      fire(el('sub'), 'click', true);
    };
    const away = async (at: number) => {
      port!.postMessage({ type: 'plannotator-bridge-away', at });
      await settle();
    };
    // Chosen by their click; they press in the Inbox (no blur reaches the frame); the page focuses the field again.
    pointInto();
    await away(Date.now() + 5);
    land(el('txt'));
    enter();
    await settle();
    // Their own press on the field again: theirs.
    pointInto();
    enter();
    await settle();
    // A word of leaving sent before their latest press here is stale.
    pointInto();
    await away(Date.now() - 1000);
    enter();
    await settle();
    expect(sent.map((m) => [m.label, m.answers ?? null, m.unanswered ?? null])).toEqual([
      ['Send', null, 'moved'],
      ['Send', PICK, null],
      ['Send', PICK, null],
    ]);
  });

  test("answers set in the click count only for a step the person saw: a Next renamed Send, a Continue with no input since, a control answering for itself never do", async () => {
    pointIn();
    const late = (el: HTMLElement, rename?: string) => el.addEventListener('click', () => {
      if (rename) el.textContent = rename;
      el.setAttribute('data-pn-answers', JSON.stringify(PICK));
    });
    // W1: one button; its click turns Next into Send and sets answers, after the person picked something.
    document.body.innerHTML = `<input type="radio" name="r" value="a"><button id="go" data-pn-action="wizard">Next</button>`;
    late(document.getElementById('go')!, 'Send');
    await pick();
    pressOn(document.getElementById('go')!);
    await settle();
    // Continue on every step: answers set in the click with no input of the person's since their last answered press.
    document.body.innerHTML = `<input type="radio" name="r" value="a"><button id="c" data-pn-action="next">Continue</button><button id="n">Continue</button>`;
    const c = document.getElementById('c')!;
    late(c);
    // Pressed again, the answers its last press set are still not the person's.
    for (const again of [false, false, true, false]) {
      if (again) await pick();
      pressOn(c);
      await settle();
    }
    // No data-pn-action: a press that sent nothing is no input for the same button's next press.
    const n = document.getElementById('n')!;
    n.addEventListener('click', () => { if (n.dataset.step) n.setAttribute('data-pn-answers', JSON.stringify(PICK)); n.dataset.step = '2'; });
    pressOn(n);
    await settle();
    pressOn(n);
    await settle();
    // A2: a checkbox whose click sets answers on itself, twice: its own change is no input for itself.
    document.body.innerHTML = `<label><input type="checkbox" id="x" value="p1"> Picture 1</label>`;
    const x = document.getElementById('x')!;
    late(x);
    for (let i = 0; i < 2; i++) {
      x.removeAttribute('data-pn-answers');
      await pick(x as HTMLInputElement);
    }
    expect(sent.map((m) => [m.action, m.label, m.answers ?? null, m.unanswered ?? null])).toEqual([
      ['wizard', 'Next', null, 'changed'],
      ['next', 'Continue', null, 'changed'],
      ['next', 'Continue', null, 'changed'],
      ['next', 'Continue', PICK, null],
      ['next', 'Continue', null, 'changed'],
      ['Continue', 'Continue', null, 'changed'],
      ['Picture 1', 'Picture 1', null, 'changed'],
      ['Picture 1', 'Picture 1', null, 'changed'],
    ]);
  });

  test("a press names its control by what a person reads: its words, else its accessible name, else its kind", async () => {
    pointIn();
    const ans = `data-pn-answers='${JSON.stringify(PICK)}'`;
    document.body.innerHTML = `<button id="a" ${ans} aria-label="Approve harbor"></button><button id="b" ${ans}><img alt="Red buoy" src="x.png"></button>
      <button id="c" ${ans} title="Ship it"></button><label for="d">Night ferry</label><input type="checkbox" id="d" ${ans}><button id="e" ${ans}></button>`;
    for (const id of ['a', 'b', 'c', 'd', 'e']) {
      pressOn(document.getElementById(id)!);
      await settle();
    }
    expect(sent.map((m) => [m.action, m.label])).toEqual([
      ['Approve harbor', 'Approve harbor'],
      ['Red buoy', 'Red buoy'],
      ['Ship it', 'Ship it'],
      ['Night ferry', 'Night ferry'],
      ['button', ''],
    ]);
  });

  test("Enter in a field answers only through a default button drawn like a normal control; a Cancel or a second button beside it changes nothing", async () => {
    const el = (id: string) => document.getElementById(id)! as HTMLElement;
    const ask = (button: string) => {
      document.body.innerHTML = `<form><input id="txt"><button type="button">Cancel</button><button id="sub" data-pn-action="send" data-pn-answers='${JSON.stringify(PICK)}' ${button}>Approve</button><button>Later</button></form>`;
      fire(el('txt'), 'pointerdown', true);
      land(el('txt'));
      fire(el('txt'), 'keydown', true, { key: 'Enter' });
      fire(el('sub'), 'click', true);
    };
    pointIn();
    ask('data-box="600 4 8 8"');
    await settle();
    ask('style="opacity:0.3"');
    await settle();
    ask('');
    await settle();
    expect(sent.map((m) => [m.label, m.answers ?? null, m.unanswered ?? null])).toEqual([
      ['Approve', null, 'moved'],
      ['Approve', null, 'moved'],
      ['Approve', PICK, null],
    ]);
  });

  test('a key held down is one press: its repeats send nothing more', async () => {
    pointIn();
    document.body.innerHTML = `<button data-pn-action="go">Go</button>`;
    const button = document.querySelector('button')!;
    fire(button, 'pointerdown', true);
    land(button);
    for (const repeat of [false, true, true, true]) {
      fire(button, 'keydown', true, { key: 'Enter', repeat });
      fire(button, 'click', true);
      await settle();
    }
    fire(button, 'keyup', true, { key: 'Enter' });
    fire(button, 'keydown', true, { key: 'Enter' });
    fire(button, 'click', true);
    await settle();
    expect(sent).toHaveLength(2);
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
