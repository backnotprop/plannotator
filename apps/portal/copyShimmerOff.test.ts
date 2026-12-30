/**
 * The share portal plays no copy shimmer (DOM-gated, DOM_TESTS=1). Its entry (./index.tsx) loads the plan editor,
 * whose module turns the shimmer on for plan review and annotate. What regresses: the portal ending up with the
 * shimmer on (a light over a shared plan's copied text), or offered, so its Settings shows a switch that does nothing.
 * The entry runs for real; only the stylesheet and the render are stand-ins.
 */
import { afterAll, expect, mock, test } from 'bun:test';

const hasDom = typeof document !== 'undefined';

test.skipIf(!hasDom)('the share portal turns the copy shimmer off after the editor turned it on', async () => {
  mock.module('@plannotator/editor/styles', () => ({}));
  mock.module('react-dom/client', () => ({ default: { createRoot: () => ({ render() {} }) }, createRoot: () => ({ render() {} }) }));
  const root = document.createElement('div');
  root.id = 'root';
  document.body.append(root);
  const shimmer = await import('@plannotator/ui/utils/copyShimmer');
  await import('@plannotator/editor');
  // The editor alone: on, as plan review and annotate have it.
  expect(shimmer.getCopyShimmerOffered()).toBe(true);
  await import('./index.tsx');
  expect(shimmer.getCopyShimmerOffered()).toBe(false);
  expect(shimmer.getCopyShimmer()).toBe(false);
});

afterAll(() => {
  mock.restore();
});
