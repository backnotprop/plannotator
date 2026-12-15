/**
 * The frame guard's files (core frame-guard.ts, files on), its Tab focus clock and picker changes, the shipped string run in a
 * happy-dom window whose `parent` is a fake host (as actionGuard.test.ts). The browser spec
 * (tests/e2e/inbox-artifact-files.spec.ts) loads real pictures.
 *
 * What regresses: a picture the page names is asked for before the host said which names are its message's, or a
 * name the host did not list is asked for at all; a listed picture is not drawn from the bytes the host hands over;
 * a name not listed is not given back to the page as it wrote it (so it never breaks as it should); the page's own
 * load and error handlers hear the guard's stand-in; a key the person pressed as their Tab brought focus in is lost
 * because the page kept the frame busy past the Tab window before the focus event was handled; a trusted change with
 * no press around it (a colour input's, or a script's checkbox click() turned colour) counts as the person's.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { LINK_GUARD_FUNCTION } from './linkGuard';

const hasDom = typeof document !== 'undefined';
const KEY = 'c'.repeat(32);

describe.if(hasDom)('the frame guard with files on', () => {
  const sent: Array<Record<string, unknown>> = [];
  let port: MessagePort | null = null;
  let realParent: PropertyDescriptor | undefined;
  let realObserver: unknown;
  const heard: string[] = [];
  let made = 0;
  let realTarget: PropertyDescriptor | undefined;

  beforeAll(() => {
    realParent = Object.getOwnPropertyDescriptor(window, 'parent');
    // No IntersectionObserver: every listed picture is near at once (happy-dom lays nothing out).
    realObserver = (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver;
    (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver = undefined;
    let offered: MessagePort | null = null;
    Object.defineProperty(window, 'parent', { value: { postMessage: (_d: unknown, _o: string, t?: Transferable[]) => void (offered = (t?.[0] as MessagePort) ?? null) }, configurable: true });
    // happy-dom's stand-ins, read by the guard as it starts: its events' clock (a browser's events and
    // performance.now() share one), and object URLs for the Blob a port hands over.
    const realPerformance = Object.getOwnPropertyDescriptor(globalThis, 'performance');
    const realObjectUrl = URL.createObjectURL;
    Object.defineProperty(globalThis, 'performance', { value: { now: () => new Event('clock').timeStamp }, configurable: true, writable: true });
    URL.createObjectURL = () => `blob:test/${++made}`;
    // happy-dom names its inner window as the target of an event dispatched on `window`; a browser names `window`.
    realTarget = Object.getOwnPropertyDescriptor(Event.prototype, 'target');
    const readTarget = realTarget!.get!;
    Object.defineProperty(Event.prototype, 'target', { configurable: true, get(this: Event) { const t = readTarget.call(this) as { document?: unknown } | null; return t && t !== window && t.document === document ? window : t; } });
    new Function(`${LINK_GUARD_FUNCTION}('${KEY}', true, true);`)();
    if (realPerformance) Object.defineProperty(globalThis, 'performance', realPerformance);
    URL.createObjectURL = realObjectUrl;
    port = offered;
    if (port) port.onmessage = (event) => sent.push(event.data as Record<string, unknown>);
    // The page's own handlers, which must hear only the file's own events.
    window.addEventListener('error', (e) => heard.push(`error:${(e.target as HTMLImageElement).getAttribute?.('src') ?? ''}`), true);
  });
  afterAll(() => {
    if (realParent) Object.defineProperty(window, 'parent', realParent);
    (window as unknown as { IntersectionObserver?: unknown }).IntersectionObserver = realObserver;
    if (realTarget) Object.defineProperty(Event.prototype, 'target', realTarget);
    port?.close();
  });
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const asks = () => sent.filter((m) => m.type === 'plannotator-bridge-file');

  test('a listed picture is asked for and drawn from the bytes handed over; anything else is the page’s own again', async () => {
    document.body.innerHTML = '<img id="a" src="harbor-001.png"><img id="b" src="./other-001.png"><img id="c" src="https://example.com/x.png"><img id="d" src="harbor-001.png?v=2"><img id="e" src="/api/html-assets/0abc/harbor-001.png">';
    await settle();
    const a = document.getElementById('a') as HTMLImageElement;
    const b = document.getElementById('b') as HTMLImageElement;
    // Nothing asked before the host's list; the names wait on a stand-in.
    expect(asks()).toEqual([]);
    expect(a.getAttribute('src')).toStartWith('data:image/gif');
    expect(document.getElementById('c')!.getAttribute('src')).toBe('https://example.com/x.png');
    // The page's handlers do not hear the stand-in's events.
    a.dispatchEvent(new Event('error'));
    expect(heard).toEqual([]);

    port!.postMessage({ type: 'plannotator-bridge-files', files: [{ name: 'harbor-001.png', width: 1600, height: 1200 }, { name: 'broken.png' }] });
    await settle();
    // Only the listed name is asked for, once for every image naming it (an attached page's asset-route path too);
    // the other is the page's own address again.
    expect(asks().map((m) => m.name)).toEqual(['harbor-001.png']);
    expect(b.getAttribute('src')).toBe('./other-001.png');
    b.dispatchEvent(new Event('error'));
    expect(heard).toContain('error:./other-001.png');

    port!.postMessage({ type: 'plannotator-bridge-file', req: asks()[0]!.req, blob: new Blob(['png'], { type: 'image/png' }) });
    await settle();
    expect(a.getAttribute('src')).toStartWith('blob:');
    expect(['d', 'e'].map((id) => document.getElementById(id)!.getAttribute('src'))).toEqual([a.getAttribute('src'), a.getAttribute('src')]);

    // Named a thousand times more: drawn from the same address, and nothing more crosses the port.
    document.body.insertAdjacentHTML('beforeend', '<img class="many" src="harbor-001.png">'.repeat(1000));
    await settle();
    expect(asks()).toHaveLength(1);
    expect(new Set([...document.querySelectorAll('img.many')].map((img) => img.getAttribute('src')))).toEqual(new Set([a.getAttribute('src')]));
    document.querySelectorAll('img.many').forEach((img) => img.remove());

    // A file that does not load: every picture naming it is the page's own address again (it breaks as it would),
    // and one named later is too, with no new ask.
    document.body.insertAdjacentHTML('beforeend', '<img class="broken" src="broken.png"><img class="broken" src="broken.png?n=2">');
    await settle();
    expect(asks().map((m) => m.name)).toEqual(['harbor-001.png', 'broken.png']);
    port!.postMessage({ type: 'plannotator-bridge-file', req: asks()[1]!.req });
    await settle();
    expect([...document.querySelectorAll('img.broken')].map((img) => img.getAttribute('src'))).toEqual(['broken.png', 'broken.png?n=2']);
    document.body.insertAdjacentHTML('beforeend', '<img class="broken" src="broken.png?n=3">'.repeat(50));
    await settle();
    expect(asks()).toHaveLength(2);
    expect(document.querySelectorAll('img.broken')[51]!.getAttribute('src')).toBe('broken.png?n=3');
    // A picture the page adds later under a name it was not given is never touched.
    const late = document.createElement('img');
    late.setAttribute('src', 'harbor-002.png');
    document.body.append(late);
    await settle();
    expect(late.getAttribute('src')).toBe('harbor-002.png');
  });

  test("a key pressed as the person's Tab brought focus in counts even when the page kept the frame busy past the Tab window", async () => {
    document.body.innerHTML = '<input id="box">';
    const results: boolean[] = [];
    document.getElementById('box')!.addEventListener('keydown', () => results.push((window as unknown as { plannotator: { send: (a: string) => boolean } }).plannotator.send('key')));
    window.dispatchEvent(Object.assign(new Event('blur'), {}));
    const tabAt = Date.now();
    // Made now (the person's Tab and key), handled 400 ms later (a busy page).
    const focus = new Event('focus');
    const key = new KeyboardEvent('keydown', { key: 'a', bubbles: true });
    Object.defineProperty(focus, 'isTrusted', { value: true });
    Object.defineProperty(key, 'isTrusted', { value: true });
    await new Promise((resolve) => setTimeout(resolve, 400));
    window.dispatchEvent(focus);
    document.getElementById('box')!.dispatchEvent(key);
    port!.postMessage({ type: 'plannotator-bridge-focus', at: tabAt });
    await settle();
    // Held until the host's word, then sent.
    expect(results).toEqual([false]);
    expect(sent.filter((m) => m.type === 'plannotator-bridge-action').map((m) => m.action)).toEqual(['key']);
  });

  test("a trusted change with no press around it never counts, a colour input's or a checkbox's turned colour", async () => {
    document.body.innerHTML = '<input id="c" type="color"><input id="k" type="checkbox">';
    const results: boolean[] = [];
    const sendOn = (id: string) => document.getElementById(id)!.addEventListener('change', () => results.push((window as unknown as { plannotator: { send: (a: string, v?: unknown) => boolean } }).plannotator.send('colour', id)));
    sendOn('c');
    sendOn('k');
    const trusted = (el: EventTarget, type: string) => {
      const event = new Event(type, { bubbles: true });
      Object.defineProperty(event, 'isTrusted', { value: true });
      el.dispatchEvent(event);
    };
    // The person pressed in the frame once; later a colour input changes with no press active (a page sends from a button).
    trusted(document.getElementById('c')!, 'pointerdown');
    await settle();
    trusted(document.getElementById('c')!, 'change');
    await settle();
    // A script's checkbox click() makes a trusted change; the page turned the box into a colour input inside it.
    const box = document.getElementById('k')!;
    box.setAttribute('type', 'color');
    trusted(box, 'change');
    await settle();
    expect(results).toEqual([false, false]);
  });
});
