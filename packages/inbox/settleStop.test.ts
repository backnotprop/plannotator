/**
 * Stopping a list settle (settle.ts `stopSettle`, run as a thread opens): the slides, fade-ins and the fading copy of a
 * row that left are cancelled and the copy goes, without asking the list for every animation under its rows (on a
 * large list that walk was a long part of each thread opened). What this catches: a settle left playing under an opened
 * thread, a fading copy left behind, another animation in the list cancelled with it, or the subtree walk coming back.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, describe, expect, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';
const { captureSettle, playSettle, stopSettle } = (hasDom ? await import('./settle') : {}) as typeof import('./settle');

/** A stand-in for the Web Animations API (happy-dom has none): each `animate` returns one we can watch. */
class FakeAnimation extends EventTarget {
  cancelled = false;
  onfinish: (() => void) | null = null;
  oncancel: (() => void) | null = null;
  constructor(readonly id: string) {
    super();
  }
  cancel() {
    this.cancelled = true;
    this.oncancel?.();
    this.dispatchEvent(new Event('cancel'));
  }
  finish() {
    this.onfinish?.();
    this.dispatchEvent(new Event('finish'));
  }
}

const restore: (() => void)[] = [];
afterEach(() => {
  for (const undo of restore.splice(0)) undo();
  document.body.innerHTML = '';
});

function stubbed() {
  const made: FakeAnimation[] = [];
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const was = { animate: proto.animate, getAnimations: proto.getAnimations, rect: proto.getBoundingClientRect };
  proto.animate = function (_frames: unknown, options: { id?: string }) {
    const animation = new FakeAnimation(options?.id ?? '');
    made.push(animation);
    return animation;
  };
  let walked = 0;
  proto.getAnimations = () => {
    walked += 1;
    return [];
  };
  // Each row's box from its data-top: the settle reads where rows were and are.
  proto.getBoundingClientRect = function (this: HTMLElement) {
    const top = Number(this.dataset.top ?? 0);
    return { top, left: 0, width: 600, height: this.dataset.top === undefined ? 600 : 50, right: 600, bottom: top + 50, x: 0, y: top, toJSON() {} };
  };
  restore.push(() => Object.assign(proto, { animate: was.animate, getAnimations: was.getAnimations, getBoundingClientRect: was.rect }));
  return { made, walked: () => walked };
}

function list(rows: [string, number][]) {
  const body = document.createElement('div');
  const group = document.createElement('div');
  group.className = 'ib-group';
  for (const [id, top] of rows) {
    const row = document.createElement('div');
    row.className = 'ib-rw';
    row.dataset.row = id;
    row.dataset.top = String(top);
    group.appendChild(row);
  }
  body.appendChild(group);
  document.body.appendChild(body);
  return { body, group };
}

describe.skipIf(!hasDom)('stopSettle', () => {
  test("cancels the settle's own slides, fade-ins and fading copies, nothing else, and never walks the list", () => {
    const { made, walked } = stubbed();
    const { body, group } = list([['a', 0], ['b', 50], ['gone', 100]]);
    const before = captureSettle(body);
    // The list changes: a and b swap, "gone" leaves, "new" joins.
    const [a, b, gone] = [...group.children] as HTMLElement[];
    a!.dataset.top = '50';
    b!.dataset.top = '0';
    gone!.remove();
    const joined = document.createElement('div');
    joined.className = 'ib-rw';
    joined.dataset.row = 'new';
    joined.dataset.top = '100';
    group.appendChild(joined);
    playSettle(body, before);
    expect(made.length).toBe(4);
    expect(body.querySelectorAll('.ib-settle-ghost').length).toBe(1);
    // Another animation in the list (a row's own) is not the settle's.
    const own = (b as unknown as { animate: (f: unknown, o: unknown) => FakeAnimation }).animate([], { id: 'row-own' });
    // One slide already ended: it is not cancelled again.
    made[0]!.finish();
    stopSettle(body);
    expect(made.slice(1, 4).every((m) => m.cancelled)).toBe(true);
    expect(made[0]!.cancelled).toBe(false);
    expect(own.cancelled).toBe(false);
    expect(body.querySelectorAll('.ib-settle-ghost').length).toBe(0);
    expect(walked()).toBe(0);
    // Stopping again finds nothing left to stop.
    stopSettle(body);
    expect(made.filter((m) => m.cancelled).length).toBe(3);
  });
});
