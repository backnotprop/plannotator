/**
 * Before/After image preview in the single-file view (#1598).
 *
 * Regressions guarded:
 *  - a session without the capability advert (static patch, old server, guide
 *    hosts) must issue NO image request and keep the plain notice;
 *  - only the sides that exist are requested (an addition has no Before);
 *  - a file the server cannot show as an image falls back to the notice;
 *  - identical bytes read as "Contents unchanged", not as a change;
 *  - a card unmounted mid-fetch aborts its request (no fetch storm on scroll);
 *  - nothing is fetched until the card is near the viewport.
 *
 * DOM-gated (DOM_TESTS=1) and registered in .github/workflows/test.yml's
 * isolated diff-renderer step.
 */
import { afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const realResolveSyntaxTheme = (await import('@plannotator/ui/utils/syntaxTheme')).resolveSyntaxTheme;

mock.module('../workerPool', () => ({
  useIsWorkerPoolReadyOrDisabled: () => true,
  useWorkerPoolThemeSync: () => {},
}));

mock.module('../hooks/usePierreTheme', () => ({
  buildLineBgOverrides: () => '',
  resolveSyntaxTheme: realResolveSyntaxTheme,
  usePierreTheme: () => ({ type: 'light', css: '' }),
}));

mock.module('./ToolbarHost', () => ({
  ToolbarHost: React.forwardRef(function MockToolbarHost() {
    return null;
  }),
}));

const { DiffViewer } = await import('./DiffViewer');
const { resetReviewImageCache } = await import('../utils/reviewImage');
const { ImageDiffPreview } = await import('./ImageDiffPreview');
const { primeImageSizes, resetImageSizesForTests } = await import('./image-diff/imageSizes');
const { IMAGE_ERROR_ROW_CLASS } = await import('./image-diff/metaRow');

const hasDom = typeof document !== 'undefined';

const MODIFIED = [
  'diff --git a/assets/logo.png b/assets/logo.png',
  'index 1111111111aa..2222222222bb 100644',
  'Binary files a/assets/logo.png and b/assets/logo.png differ',
  '',
].join('\n');

const ADDED = [
  'diff --git a/assets/new.png b/assets/new.png',
  'new file mode 100644',
  'index 000000000000..2222222222bb',
  'Binary files /dev/null and b/assets/new.png differ',
  '',
].join('\n');

const PNG_A = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const PNG_B = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 4, 5, 6]);
const LFS = [
  'diff --git a/assets/logo.png b/assets/logo.png',
  '--- a/assets/logo.png',
  '+++ b/assets/logo.png',
  '@@ -1,3 +1,3 @@',
  ' version https://git-lfs.github.com/spec/v1',
  `-oid sha256:${'1'.repeat(64)}`,
  `+oid sha256:${'2'.repeat(64)}`,
  ' size 7',
  '',
].join('\n');

type Responder = (side: string) => Response | Promise<Response>;

describe.if(hasDom)('image preview in the single-file view (DOM)', () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;
  const originalFetch = globalThis.fetch;
  const originalObserver = globalThis.IntersectionObserver;
  let imageRequests: Array<{ url: string; signal?: AbortSignal | null }> = [];
  let intersect: (() => void) | null = null;

  /** An IntersectionObserver the test drives; `autoIntersect` fires on observe. */
  function installObserver(autoIntersect: boolean) {
    globalThis.IntersectionObserver = class {
      private cb: IntersectionObserverCallback;
      constructor(cb: IntersectionObserverCallback) {
        this.cb = cb;
      }
      observe() {
        intersect = () => this.cb([{ isIntersecting: true } as IntersectionObserverEntry], this as never);
        if (autoIntersect) intersect();
      }
      disconnect() {}
      unobserve() {}
      takeRecords() {
        return [];
      }
    } as unknown as typeof IntersectionObserver;
  }

  function installFetch(respond: Responder) {
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith('/api/review-image')) {
        imageRequests.push({ url, signal: init?.signal });
        return respond(new URL(url, 'http://x').searchParams.get('side') ?? '');
      }
      return new Response(JSON.stringify({ oldContent: null, newContent: null }), {
        headers: { 'content-type': 'application/json' },
      });
    }) as typeof fetch;
  }

  const image = (bytes: Uint8Array) =>
    new Response(bytes, { headers: { 'content-type': 'image/png', 'x-image-width': '4', 'x-image-height': '3' } });

  async function render(patch: string, filePath: string, available: boolean, lfs = false) {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <DiffViewer
          patch={patch}
          filePath={filePath}
          status={patch === ADDED ? 'added' : 'modified'}
          reviewSnapshotId="snap-1"
          imagePreviewAvailable={available}
          lfsImagePreviewAvailable={lfs}
          diffStyle="unified"
          annotations={[]}
          selectedAnnotationId={null}
          scrollTargetAnnotation={null}
          pendingSelection={null}
          onLineSelection={() => {}}
          onAddAnnotation={() => {}}
          onAddFileComment={() => {}}
          onEditAnnotation={() => {}}
          onSelectAnnotation={() => {}}
          onDeleteAnnotation={() => {}}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    return host;
  }

  beforeEach(() => {
    imageRequests = [];
    intersect = null;
    resetReviewImageCache();
    resetImageSizesForTests();
    installObserver(true);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => root!.unmount());
      root = null;
    }
    host?.remove();
    host = null;
    globalThis.fetch = originalFetch;
    globalThis.IntersectionObserver = originalObserver;
  });

  test('an LFS preview hides pointer source only with the separate capability', async () => {
    installFetch((side) => image(side === 'old' ? PNG_A : PNG_B));
    const el = await render(LFS, 'assets/logo.png', true, true);
    expect(el.querySelector('[data-image-diff-preview]')).not.toBeNull();
    expect(el.querySelector<HTMLElement>('[data-diff-content]')?.hidden).toBe(true);
    expect(imageRequests).toHaveLength(2);
  });

  test('an old server keeps the pointer source and issues no image reads', async () => {
    installFetch(() => image(PNG_A));
    const el = await render(LFS, 'assets/logo.png', true);
    expect(el.querySelector<HTMLElement>('[data-diff-content]')?.hidden).toBe(false);
    expect(imageRequests).toHaveLength(0);
  });

  test('when neither LFS side is resolvable, the pointer source returns', async () => {
    installFetch(() => new Response(JSON.stringify({ reason: 'lfs-pointer' }), { status: 415 }));
    const el = await render(LFS, 'assets/logo.png', true, true);
    expect(el.querySelector('[data-image-diff-preview]')).toBeNull();
    expect(el.querySelector<HTMLElement>('[data-diff-content]')?.hidden).toBe(false);
  });

  test('a body that fails mid-read settles the card: the pointer source returns instead of loading forever', async () => {
    const broken = () => new Response(new ReadableStream({ start(controller) { controller.error(new TypeError('connection reset')); } }), {
      headers: { 'content-type': 'image/png' },
    });
    installFetch(broken);
    const el = await render(LFS, 'assets/logo.png', true, true);
    expect(imageRequests).toHaveLength(2);
    expect(el.querySelector('[aria-label="Loading image"]')).toBeNull();
    expect(el.querySelector<HTMLElement>('[data-diff-content]')?.hidden).toBe(false);
  });

  test('a Before side missing from the LFS cache says so in its reason line, and After keeps its picture', async () => {
    installFetch((side) => side === 'old'
      ? new Response(JSON.stringify({ reason: 'lfs-pointer' }), { status: 415, headers: { 'content-type': 'application/json' } })
      : image(PNG_B));
    const el = await render(LFS, 'assets/logo.png', true, true);
    expect(el.querySelector('[data-image-side="old"] [data-image-error]')?.textContent).toBe('Before: not downloaded on this machine (Git LFS)');
    expect(el.querySelector('[data-image-side="old"] img')).toBeNull();
    expect(el.querySelector('[data-image-side="new"] img')).not.toBeNull();
    expect(el.querySelector('[data-image-side="new"] figcaption')?.textContent).toContain('4 × 3');
  });

  test('a side that failed in this snapshot draws its line at once when the card mounts again, with no loading box', async () => {
    installFetch((side) => side === 'old'
      ? new Response(JSON.stringify({ reason: 'lfs-mismatch' }), { status: 502, headers: { 'content-type': 'application/json' } })
      : image(PNG_B));
    await render(LFS, 'assets/logo.png', true, true);
    await act(async () => root!.unmount());
    host!.remove();
    // Scrolled back: the first frame, before any read could answer, already shows the line.
    imageRequests = [];
    installFetch(() => new Promise<Response>(() => {}));
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => {
      root!.render(<ImageDiffPreview filePath="assets/logo.png" status="modified" snapshotId="snap-1" variant="all-files" patch={LFS} lfsSupported fallback={null} />);
    });
    expect(host.querySelector('[data-image-side="old"] [aria-label="Loading image"]')).toBeNull();
    expect(host.querySelector<HTMLElement>('[data-image-side="old"] [data-image-error]')?.textContent).toBe('Before: the local Git LFS copy does not match');
    expect(imageRequests.some((request) => request.url.includes('side=old'))).toBe(false);
  });

  test('a side the sizes answer marks unavailable waits in its reason line\'s box, not a picture-sized one', async () => {
    primeImageSizes('snap-1', { 'assets/logo.png': { old: { bytes: 7, unavailable: true }, new: { bytes: 7, width: 4, height: 3 } } });
    installFetch(() => new Promise<Response>(() => {}));
    const el = await render(LFS, 'assets/logo.png', true, true);
    const placeholder = el.querySelector<HTMLElement>('[data-image-side="old"] [data-image-reserved]');
    // The reason line's own box (as tall as the reason that replaces it), with no picture height of its own.
    expect(placeholder?.tagName).toBe('P');
    expect(placeholder?.className).toContain(IMAGE_ERROR_ROW_CLASS);
    expect(placeholder?.style.height).toBe('');
    // The side that will load waits in its picture's room.
    expect(el.querySelector<HTMLElement>('[data-image-side="new"] [data-image-reserved]')?.style.height).not.toBe('');
  });

  test('when the sizes answer marks every side unavailable, the pointer source shows at once and nothing is read', async () => {
    primeImageSizes('snap-1', { 'assets/logo.png': { old: { bytes: 7, unavailable: true }, new: { bytes: 7, unavailable: true } } });
    installFetch(() => new Promise<Response>(() => {}));
    const el = await render(LFS, 'assets/logo.png', true, true);
    expect(el.querySelector('[data-image-diff-preview]')).toBeNull();
    expect(el.querySelector<HTMLElement>('[data-diff-content]')?.hidden).toBe(false);
    expect(imageRequests).toHaveLength(0);
  });

  test('a Git LFS picture whose pointers are over the preview limit shows its pointer source from the first frame and reads nothing', async () => {
    const big = LFS.replace(' size 7', `-size ${11 * 1024 * 1024}\n+size ${12 * 1024 * 1024}`);
    installFetch(() => new Promise<Response>(() => {}));
    const el = await render(big, 'assets/logo.png', true, true);
    expect(el.querySelector('[data-image-diff-preview]')).toBeNull();
    expect(el.querySelector('[aria-label="Loading image"]')).toBeNull();
    expect(el.querySelector<HTMLElement>('[data-diff-content]')?.hidden).toBe(false);
    expect(imageRequests).toHaveLength(0);
  });

  test('after `git lfs pull` and the page\'s refresh (same snapshot), a side that could not be shown is read again and its picture appears', async () => {
    let afterPulled = false;
    installFetch((side) => side === 'old' || afterPulled
      ? image(side === 'old' ? PNG_A : PNG_B)
      : new Response(JSON.stringify({ reason: 'lfs-pointer' }), { status: 415, headers: { 'content-type': 'application/json' } }));
    primeImageSizes('snap-1', { 'assets/logo.png': { old: { bytes: 7, width: 4, height: 3 }, new: { bytes: 7, unavailable: true } } });
    const el = await render(LFS, 'assets/logo.png', true, true);
    expect(el.querySelector('[data-image-side="new"] [data-image-error]')?.textContent).toBe('After: not downloaded on this machine (Git LFS)');

    afterPulled = true;
    await act(async () => {
      primeImageSizes('snap-1', { 'assets/logo.png': { old: { bytes: 7, width: 4, height: 3 }, new: { bytes: 7, width: 4, height: 3 } } });
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(el.querySelector('[data-image-side="new"] [data-image-error]')).toBeNull();
    expect(el.querySelectorAll('[data-image-diff-preview] img')).toHaveLength(2);
  });

  test('an LFS card reports only a settled state, never "shown" while its sides are still loading', async () => {
    // The all-files view remounts cards as they scroll in and out; a "shown"
    // report while loading would hide a pointer diff the card already gave back.
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    installFetch(async () => {
      await gate;
      return new Response(JSON.stringify({ reason: 'lfs-pointer' }), { status: 415 });
    });
    const reports: boolean[] = [];
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(
        <ImageDiffPreview
          filePath="assets/logo.png"
          patch={LFS}
          status="modified"
          snapshotId="snap-1"
          variant="all-files"
          fallback={null}
          lfsSupported
          onPreviewChange={(shown) => reports.push(shown)}
        />,
      );
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(imageRequests).toHaveLength(2);
    expect(reports).toEqual([]);
    await act(async () => {
      release();
      await new Promise((resolve) => setTimeout(resolve, 40));
    });
    expect(reports).toEqual([false]);
  });

  test('equal LFS object ids show unchanged without reading images', async () => {
    installFetch(() => { throw new Error('must not read'); });
    const el = await render(LFS.replace('2'.repeat(64), '1'.repeat(64)), 'assets/logo.png', true, true);
    expect(el.querySelector('[data-image-unchanged]')?.textContent).toContain('contents unchanged');
    expect(el.querySelector('img')).toBeNull();
    expect(imageRequests).toHaveLength(0);
  });

  test('an equal-object 204 uses the existing unchanged caption without decoding an empty image', async () => {
    installFetch(() => new Response(null, { status: 204 }));
    const el = await render(MODIFIED, 'assets/logo.png', true);
    expect(imageRequests).toHaveLength(2);
    expect(el.querySelector('[data-image-unchanged]')?.textContent).toContain('contents unchanged');
    expect(el.querySelector('img')).toBeNull();
    expect(el.querySelector('[aria-label="Loading image"]')).toBeNull();
    expect(el.querySelector('[data-image-error]')).toBeNull();
  });

  test('with the advert, a changed image renders Before and After instead of the notice', async () => {
    installFetch((side) => image(side === 'old' ? PNG_A : PNG_B));
    const el = await render(MODIFIED, 'assets/logo.png', true);
    expect(el.querySelector('[data-image-diff-preview]')).not.toBeNull();
    expect(el.querySelector('[data-binary-file-notice]')).toBeNull();
    expect(el.querySelectorAll('[data-image-side] img').length).toBe(2);
    expect(imageRequests.map((r) => new URL(r.url, 'http://x').searchParams.get('snapshot'))).toEqual(['snap-1', 'snap-1']);
  });

  test('without the advert nothing is requested and the notice stays', async () => {
    installFetch((side) => image(side === 'old' ? PNG_A : PNG_B));
    const el = await render(MODIFIED, 'assets/logo.png', false);
    expect(el.querySelector('[data-binary-file-notice]')).not.toBeNull();
    expect(el.querySelector('[data-image-diff-preview]')).toBeNull();
    expect(imageRequests).toHaveLength(0);
  });

  test('an added image requests only its After side', async () => {
    installFetch(() => image(PNG_B));
    const el = await render(ADDED, 'assets/new.png', true);
    expect(imageRequests.map((r) => new URL(r.url, 'http://x').searchParams.get('side'))).toEqual(['new']);
    expect(el.querySelectorAll('[data-image-side]').length).toBe(1);
  });

  test('a file the server cannot show as an image falls back to the plain notice', async () => {
    installFetch(() =>
      new Response(JSON.stringify({ reason: 'not-image', error: 'x' }), {
        status: 415,
        headers: { 'content-type': 'application/json' },
      }),
    );
    const el = await render(MODIFIED, 'assets/logo.png', true);
    expect(el.querySelector('[data-binary-file-notice]')).not.toBeNull();
    expect(el.querySelector('[data-image-diff-preview]')).toBeNull();
  });

  test('identical bytes on both sides read as unchanged, in one pane', async () => {
    installFetch(() => image(PNG_A));
    const el = await render(MODIFIED, 'assets/logo.png', true);
    expect(el.querySelector('[data-image-unchanged]')).not.toBeNull();
    expect(el.querySelectorAll('[data-image-side]').length).toBe(1);
  });

  test('unmounting mid-fetch aborts the requests', async () => {
    installFetch(() => new Promise<Response>(() => {}));
    await render(MODIFIED, 'assets/logo.png', true);
    expect(imageRequests).toHaveLength(2);
    await act(async () => root!.unmount());
    root = null;
    expect(imageRequests.every((r) => r.signal?.aborted)).toBe(true);
  });

  test('nothing is fetched until the card is near the viewport', async () => {
    installObserver(false);
    installFetch(() => image(PNG_A));
    await render(MODIFIED, 'assets/logo.png', true);
    expect(imageRequests).toHaveLength(0);
    await act(async () => {
      intersect!();
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
    expect(imageRequests).toHaveLength(2);
  });
});
