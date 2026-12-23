/**
 * The reply box's comments list stays inside the thread's pane (DOM_TESTS=1). With a file open side by side the
 * thread pane is narrow and the file pane covers everything right of it; a list opened from the chip moves left
 * until it ends at the reply box's right edge, not the window's.
 *
 * What would regress: the list cut off by the file pane when the reply box is open beside a file.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';

const hasDom = typeof document !== 'undefined';
const { AnnotationsChip } = (hasDom ? await import('./components/AnnotationsChip') : {}) as typeof import('./components/AnnotationsChip');

let root: Root | null = null;
let host: HTMLElement | null = null;
const restores: (() => void)[] = [];

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  for (const restore of restores.splice(0)) restore();
});

const record: InboxAnnotationRecord = {
  id: 'ann-1',
  project_id: 'prj_x',
  thread_id: 'msg_x',
  message_id: 'msg_x',
  attachment_id: 'att-1',
  path: 'plan.md',
  version: 'current',
  annotation: { id: 'ann-1', blockId: 'b', type: 'COMMENT', text: 'why this dip?', originalText: 'Net revenue', startOffset: 0, endOffset: 0, createdA: 1 },
  created_at: '2026-12-15T10:00:00.000Z',
  updated_at: '2026-12-15T10:00:00.000Z',
  removed_at: null,
  sent_reply_id: null,
};

/** A box per selector: the window is 1440 wide, the thread pane 440, the reply box ends at 420. */
function lay(boxes: Record<string, { left: number; width: number }>) {
  const real = Element.prototype.getBoundingClientRect;
  Element.prototype.getBoundingClientRect = function (this: Element) {
    const found = Object.entries(boxes).find(([selector]) => this.matches(selector));
    if (!found) return real.call(this);
    const { left, width } = found[1];
    return { left, right: left + width, width, top: 0, bottom: 20, height: 20, x: left, y: 0, toJSON: () => ({}) } as DOMRect;
  };
  restores.push(() => (Element.prototype.getBoundingClientRect = real));
  const realStyle = window.getComputedStyle;
  window.getComputedStyle = ((element: Element) =>
    element.classList.contains('ib-annpop') ? ({ position: 'absolute' } as CSSStyleDeclaration) : realStyle(element)) as typeof window.getComputedStyle;
  restores.push(() => (window.getComputedStyle = realStyle));
  Object.defineProperty(document.documentElement, 'clientWidth', { configurable: true, value: 1440 });
  restores.push(() => delete (document.documentElement as { clientWidth?: number }).clientWidth);
}

test.skipIf(!hasDom)('beside a file, the list ends at the reply box, inside the thread pane', async () => {
  host = document.createElement('div');
  host.innerHTML = '<section class="ib-pane"><div class="ib-rbox"></div></section>';
  document.body.appendChild(host);
  root = createRoot(host.querySelector('.ib-rbox')!);
  await act(async () => root!.render(<AnnotationsChip records={[record]} attachments={[]} onEdit={async () => {}} onRemove={async () => {}} onOpen={() => {}} />));
  const chip = host.querySelector<HTMLButtonElement>('[data-annotations-chip]')!;
  lay({ '.ib-pane': { left: 0, width: 440 }, '.ib-rbox': { left: 20, width: 400 }, '.ib-annpop': { left: 280, width: 400 } });
  // The list measures from the chip's wrapper, which starts at 280.
  const wrap = chip.parentElement!;
  const realWrap = wrap.getBoundingClientRect;
  wrap.getBoundingClientRect = () => ({ left: 280, right: 400, width: 120, top: 0, bottom: 20, height: 20, x: 280, y: 0, toJSON: () => ({}) }) as DOMRect;
  restores.push(() => (wrap.getBoundingClientRect = realWrap));
  await act(async () => chip.click());
  const pop = host.querySelector<HTMLElement>('.ib-annpop')!;
  expect(pop).not.toBeNull();
  // Right edge 420 (the reply box), not 1432 (the window): 420 - 400 - 280 = -260.
  expect(pop.style.getPropertyValue('--ib-annpop-shift')).toBe('-260px');
});
