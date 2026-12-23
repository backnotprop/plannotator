/**
 * The review page's file rail width on this computer's work (LocalReview.tsx, RailWidthHandle.tsx). What regresses:
 *
 *  - the local review page losing the handle a PR's review page has, so a deep tree's names stay cut;
 *  - the handle moving the rail past 180 or 480 px, or by another step than the PR page's;
 *  - a width dragged on one review page not kept for the next visit, or kept apart from the PR page's;
 *  - a handle drawn while the rail is folded away (the page too narrow, a phone);
 *  - the PR page's own handle changing now that both pages share it.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, mock, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

import { model, stack, STACK_ID } from './pullReviewFixtures';

const hasDom = typeof document !== 'undefined';
if (hasDom) {
  mock.module('#guide-reader', () => ({ default: () => null, PullChangesTree: () => null }));
  await (await import('./platformPostSeam')).realPlatformPost();
}
const { LocalReview } = (hasDom ? await import('./LocalReview') : {}) as typeof import('./LocalReview');
const { PullReview } = (hasDom ? await import('./PullReview') : {}) as typeof import('./PullReview');
const { SidebarProvider } = (hasDom ? await import('../shell/sidebar') : {}) as typeof import('../shell/sidebar');
const { RAIL_WIDTH } = (hasDom ? await import('./RailWidthHandle') : {}) as typeof import('./RailWidthHandle');

const PATCH = 'diff --git a/src/billing/refunds/rounding/cents.ts b/src/billing/refunds/rounding/cents.ts\n--- a/src/billing/refunds/rounding/cents.ts\n+++ b/src/billing/refunds/rounding/cents.ts\n@@ -1 +1 @@\n-export const places = 2;\n+export const places = 3;\n';
const DIFF = { serverSession: 's', project_id: 'prj_harbor', kind: 'uncommitted', branch: 'main', base: 'HEAD', patch: PATCH };

let root: Root | null = null;
const restores: (() => void)[] = [];
/** The page's measured width: the rail folds away under 760 px of it. */
let pageWidth = 1200;
beforeEach(() => {
  window.localStorage.clear();
  pageWidth = 1200;
  const made = spyOn(globalThis, 'fetch').mockImplementation((async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/reviews/local/diff')) return Response.json(DIFF);
    if (url.includes('/reviews/local/comments')) return Response.json({ comments: [], rev: 0 });
    if (url.includes('/pulls/diff')) {
      const params = new URL(url, 'http://127.0.0.1').searchParams;
      return Response.json({ serverSession: 's', key: params.get('key'), scope: params.get('scope'), base: 'main', head: 'y', patch: PATCH, head_sha: 'a'.repeat(40) });
    }
    if (url.includes('/api/inbox/')) return Response.json({});
    return Response.json({ error: 'no' }, { status: 404 });
  }) as typeof fetch);
  restores.push(() => made.mockRestore());
  const measured = spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(() => ({ x: 0, y: 0, top: 0, left: 0, right: pageWidth, bottom: 800, width: pageWidth, height: 800, toJSON: () => ({}) }) as DOMRect);
  restores.push(() => measured.mockRestore());
});
afterEach(async () => {
  if (root) await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = '';
  for (const restore of restores.splice(0)) restore();
  window.localStorage.clear();
});
const settle = async () => {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};
const mount = async (phone = false) => {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <SidebarProvider>
        <LocalReview open={{ project: 'prj_harbor', branch: null }} projectName="harbor" phone={phone} onClose={() => {}} />
      </SidebarProvider>,
    ),
  );
  await settle();
};
const unmount = async () => {
  await act(async () => root!.unmount());
  root = null;
  document.body.innerHTML = '';
};
const handle = () => document.querySelector<HTMLElement>('.ib-local-review [data-pull-rail-handle]');
const railWidth = () => document.querySelector<HTMLElement>('.ib-local-review')!.style.getPropertyValue('--ib-rail-w');
const key = async (name: string, times = 1) => {
  for (let i = 0; i < times; i++) await act(async () => void handle()!.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true })));
};

test.skipIf(!hasDom)('the local review page has the PR page\'s rail handle: arrows move it 16 px, clamped to 180 and 480, a double click back to 280', async () => {
  await mount();
  const h = handle();
  expect(h).not.toBeNull();
  // The same handle as the PR page's: its name, its limits, reachable by Tab.
  expect(h!.getAttribute('role')).toBe('separator');
  expect(h!.getAttribute('aria-label')).toBe('Width of the file rail');
  expect([h!.getAttribute('aria-valuemin'), h!.getAttribute('aria-valuemax'), h!.getAttribute('aria-valuenow')]).toEqual(['180', '480', '280']);
  expect(h!.tabIndex).toBe(0);
  expect(railWidth()).toBe('280px');
  await key('ArrowRight');
  expect(railWidth()).toBe('296px');
  expect(handle()!.getAttribute('aria-valuenow')).toBe('296');
  await key('ArrowRight', 20);
  expect(railWidth()).toBe('480px');
  await key('ArrowLeft', 30);
  expect(railWidth()).toBe('180px');
  await act(async () => void handle()!.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })));
  expect(railWidth()).toBe('280px');
});

test.skipIf(!hasDom)('dragging the handle sets the width, clamped, and the next visit opens at the width left', async () => {
  await mount();
  const h = handle()!;
  // happy-dom has no pointer capture: the page asks for it, and nothing else depends on it.
  const capture = 'setPointerCapture' in h ? spyOn(h, 'setPointerCapture').mockImplementation(() => {}) : null;
  if (!capture) (h as unknown as { setPointerCapture: () => void }).setPointerCapture = () => {};
  const pointer = (type: string, clientX: number) => act(async () => void h.dispatchEvent(new PointerEvent(type, { clientX, pointerId: 1, bubbles: true })));
  await pointer('pointerdown', 280);
  await pointer('pointermove', 400);
  expect(railWidth()).toBe('400px');
  await pointer('pointermove', 900);
  expect(railWidth()).toBe('480px');
  await pointer('pointermove', 20);
  expect(railWidth()).toBe('180px');
  await pointer('pointermove', 372.4);
  await pointer('pointerup', 372.4);
  expect(railWidth()).toBe('372px');
  // Let go, the handle no longer follows the pointer.
  await pointer('pointermove', 450);
  expect(railWidth()).toBe('372px');
  capture?.mockRestore();
  // A reload (the page drawn afresh) opens at the width left, and it is the PR page's width too (one kept width).
  await unmount();
  expect(window.localStorage.getItem(RAIL_WIDTH.key)).toBe('372');
  await mount();
  expect(railWidth()).toBe('372px');
  expect(handle()!.getAttribute('aria-valuenow')).toBe('372');
});

test.skipIf(!hasDom)("the PR page's handle behaves as before, on the same kept width", async () => {
  window.localStorage.setItem(RAIL_WIDTH.key, '344');
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () =>
    root!.render(
      <SidebarProvider>
        <PullReview model={model} modelError={null} stackId={STACK_ID} layerKey={stack[0]!.key} scope="layer" onLayer={() => {}} onBack={() => {}} onSent={() => {}} />
      </SidebarProvider>,
    ),
  );
  await settle();
  const page = document.querySelector<HTMLElement>('.ib-prreview')!;
  expect(page.style.getPropertyValue('--ib-rail-w')).toBe('344px');
  const h = document.querySelector<HTMLElement>('.ib-prreview [data-pull-rail-handle]')!;
  expect([h.getAttribute('aria-label'), h.getAttribute('aria-valuemin'), h.getAttribute('aria-valuemax')]).toEqual(['Width of the file rail', '180', '480']);
  await act(async () => void h.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
  expect(page.style.getPropertyValue('--ib-rail-w')).toBe('360px');
  for (let i = 0; i < 15; i += 1) await act(async () => void document.querySelector('[data-pull-rail-handle]')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true })));
  expect(page.style.getPropertyValue('--ib-rail-w')).toBe('180px');
  expect(window.localStorage.getItem(RAIL_WIDTH.key)).toBe('180');
  // The local review page then opens at that width.
  await unmount();
  await mount();
  expect(railWidth()).toBe('180px');
});

test.skipIf(!hasDom)('a kept width out of bounds opens at 280; no handle while the rail is folded away or on a phone', async () => {
  window.localStorage.setItem(RAIL_WIDTH.key, '900');
  await mount();
  expect(railWidth()).toBe('280px');
  await unmount();
  pageWidth = 600;
  await mount();
  expect(document.querySelector('.ib-local-review.ib-railfold')).not.toBeNull();
  expect(handle()).toBeNull();
  await unmount();
  pageWidth = 1200;
  await mount(true);
  expect(handle()).toBeNull();
});
