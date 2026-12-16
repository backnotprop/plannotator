/**
 * Client image cache (#1598). Regressions guarded:
 *  - memory: 64 sides at the 10 MB cap would hold ~640 MB, so bytes are capped;
 *  - a late response for an older snapshot must not wipe the current one;
 *  - eviction must not revoke a URL a mounted <img> is still using.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  MAX_CACHED_IMAGE_BYTES,
  fetchReviewImage,
  peekReviewImage,
  peekSettledReviewImage,
  resetReviewImageCache,
  retainReviewImageUrl,
  reviewImageCacheStats,
} from './reviewImage';
import { imageSizesPending, loadImageSizes, peekImageSizes, primeImageSizes, resetImageSizesForTests } from '../components/image-diff/imageSizes';

const originalFetch = globalThis.fetch;
const originalCreate = URL.createObjectURL;
const originalRevoke = URL.revokeObjectURL;
let revoked: string[] = [];
let urlCounter = 0;

function serveBytes(size: number, gate?: Promise<void>) {
  globalThis.fetch = (async () => {
    await gate;
    return new Response(new Uint8Array(size), { headers: { 'content-type': 'image/png' } });
  }) as unknown as typeof fetch;
}

beforeEach(() => {
  revoked = [];
  urlCounter = 0;
  URL.createObjectURL = () => `blob:test/${++urlCounter}`;
  URL.revokeObjectURL = (url: string) => {
    revoked.push(url);
  };
  resetReviewImageCache();
  revoked = [];
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  URL.createObjectURL = originalCreate;
  URL.revokeObjectURL = originalRevoke;
});

const signal = () => new AbortController().signal;

describe('review image cache', () => {
  test('204 is unchanged, without an empty image Blob or cache entry', async () => {
    globalThis.fetch = (async () => new Response(null, { status: 204 })) as unknown as typeof fetch;
    expect(await fetchReviewImage('snap', 'a.png', 'new', signal())).toEqual({ ok: true, image: null });
    expect(urlCounter).toBe(0);
    expect(reviewImageCacheStats().entries).toBe(0);
  });
  test('total cached bytes stay under the byte cap', async () => {
    const size = 10 * 1024 * 1024;
    serveBytes(size);
    for (let i = 0; i < 20; i++) {
      const result = await fetchReviewImage('snap', `img-${i}.png`, 'new', signal());
      expect(result.ok).toBe(true);
    }
    const stats = reviewImageCacheStats();
    expect(stats.bytes).toBeLessThanOrEqual(MAX_CACHED_IMAGE_BYTES);
    expect(stats.entries).toBe(Math.floor(MAX_CACHED_IMAGE_BYTES / size));
    // The oldest were evicted, the newest survive.
    expect(peekReviewImage('snap', 'img-0.png', 'new')).toBeUndefined();
    expect(peekReviewImage('snap', 'img-19.png', 'new')).toBeDefined();
  });

  test("a late response for an older snapshot neither caches nor wipes the current snapshot", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    serveBytes(8, gate);
    const late = fetchReviewImage('old-snap', 'a.png', 'new', signal());
    serveBytes(8);
    await fetchReviewImage('new-snap', 'b.png', 'new', signal());
    serveBytes(8);
    release();
    await expect(late).rejects.toThrow();
    expect(reviewImageCacheStats().snapshot).toBe('new-snap');
    expect(peekReviewImage('new-snap', 'b.png', 'new')).toBeDefined();
  });

  test('overlapping fetches for one side keep the first URL (the one a card may already show)', async () => {
    serveBytes(8);
    const [first, second] = await Promise.all([
      fetchReviewImage('snap', 'a.png', 'new', signal()),
      fetchReviewImage('snap', 'a.png', 'new', signal()),
    ]);
    if (!first.ok || !first.image || !second.ok || !second.image) throw new Error('expected images');
    expect(second.image.url).toBe(first.image.url);
    expect(revoked).not.toContain(first.image.url);
    expect(peekReviewImage('snap', 'a.png', 'new')?.url).toBe(first.image.url);
    expect(reviewImageCacheStats().entries).toBe(1);
  });

  test('an evicted URL a mounted image still uses is revoked only on release', async () => {
    serveBytes(64 * 1024 * 1024);
    const first = await fetchReviewImage('snap', 'a.png', 'new', signal());
    if (!first.ok || !first.image) throw new Error('expected an image');
    const release = retainReviewImageUrl(first.image.url);
    // Two more 64 MB sides push the first out of the 128 MB cache.
    await fetchReviewImage('snap', 'b.png', 'new', signal());
    await fetchReviewImage('snap', 'c.png', 'new', signal());
    expect(peekReviewImage('snap', 'a.png', 'new')).toBeUndefined();
    expect(revoked).not.toContain(first.image.url);
    release();
    expect(revoked).toContain(first.image.url);
  });
});

describe('a side already answered without a picture is known for the rest of its snapshot', () => {
  let requests = 0;
  const answer = (status: number, reason?: string) => {
    requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      return status === 204
        ? new Response(null, { status })
        : new Response(JSON.stringify({ reason }), { status, headers: { 'content-type': 'application/json' } });
    }) as unknown as typeof fetch;
  };

  test('a side that cannot be shown is answered from memory, so a card scrolling back draws its line at once', async () => {
    answer(502, 'lfs-mismatch');
    const first = await fetchReviewImage('snap', 'chart.png', 'old', signal());
    expect(first).toMatchObject({ ok: false, error: { status: 502, reason: 'lfs-mismatch' } });
    expect(peekSettledReviewImage('snap', 'chart.png', 'old')).toEqual(first);
    expect(await fetchReviewImage('snap', 'chart.png', 'old', signal())).toEqual(first);
    expect(requests).toBe(1);
  });

  test('an unchanged side is remembered too', async () => {
    answer(204);
    await fetchReviewImage('snap', 'chart.png', 'new', signal());
    expect(peekSettledReviewImage('snap', 'chart.png', 'new')).toEqual({ ok: true, image: null });
  });

  test('a stale, aborted, failed or busy answer is asked again', async () => {
    for (const [status, reason] of [[409, 'stale'], [499, 'aborted'], [502, 'fetch-failed'], [503, 'busy'], [429, 'busy'], [500, undefined]] as const) {
      answer(status, reason);
      await fetchReviewImage('snap', 'chart.png', 'old', signal());
      expect(peekSettledReviewImage('snap', 'chart.png', 'old')).toBeUndefined();
      await fetchReviewImage('snap', 'chart.png', 'old', signal());
      expect(requests).toBe(2);
    }
  });

  test('a newer sizes answer for the same snapshot that can show a Git LFS side (its object fetched, then the page refreshed) drops the failure kept for it', async () => {
    try {
      primeImageSizes('snap', { 'site.png': { old: { bytes: 6000, width: 640, height: 360 }, new: { bytes: 6100, unavailable: true } } });
      answer(415, 'lfs-pointer');
      await fetchReviewImage('snap', 'site.png', 'new', signal());
      expect(peekSettledReviewImage('snap', 'site.png', 'new')).toBeDefined();
      // The refresh brings the same answer: the failure still holds, nothing is asked again.
      primeImageSizes('snap', { 'site.png': { old: { bytes: 6000, width: 640, height: 360 }, new: { bytes: 6100, unavailable: true } } });
      expect(await fetchReviewImage('snap', 'site.png', 'new', signal())).toMatchObject({ ok: false });
      expect(requests).toBe(1);
      // `git lfs pull`, then the refresh: the side can be shown now, and it is read again.
      primeImageSizes('snap', { 'site.png': { old: { bytes: 6000, width: 640, height: 360 }, new: { bytes: 6100, width: 640, height: 360 } } });
      expect(peekSettledReviewImage('snap', 'site.png', 'new')).toBeUndefined();
      serveBytes(6100);
      expect(await fetchReviewImage('snap', 'site.png', 'new', signal())).toMatchObject({ ok: true, image: { bytes: 6100 } });
    } finally {
      resetImageSizesForTests();
    }
  });

  test('after `git lfs pull`, a refresh whose sizes answer is partial (or empty) keeps the earlier answer, asks the route, and the route revives only the side it can now show', async () => {
    const sizesRequests: string[] = [];
    const shown = { 'site.png': { old: { bytes: 6000, width: 640, height: 360 }, new: { bytes: 6100, width: 640, height: 360 } } };
    try {
      for (const refresh of [{ 'chart.png': { new: { bytes: 10, width: 4, height: 3 } } }, undefined]) {
        resetImageSizesForTests();
        resetReviewImageCache();
        sizesRequests.length = 0;
        primeImageSizes('snap', { 'site.png': { old: { bytes: 6000, width: 640, height: 360 }, new: { bytes: 6100, unavailable: true } } });
        answer(415, 'lfs-pointer');
        await fetchReviewImage('snap', 'site.png', 'old', signal());
        await fetchReviewImage('snap', 'site.png', 'new', signal());
        expect(peekSettledReviewImage('snap', 'site.png', 'new')).toBeDefined();
        globalThis.fetch = (async (input: string | URL | Request) => {
          sizesRequests.push(String(input));
          return new Response(JSON.stringify({ sizes: shown }), { status: 200 });
        }) as unknown as typeof fetch;
        // The refresh: site.png's LFS read ran past the budget, so the diff brings nothing (or only another picture) for it.
        primeImageSizes('snap', refresh, true);
        expect(peekImageSizes('snap')?.['site.png']?.new?.unavailable).toBe(true);
        expect(imageSizesPending('snap')).toBe(true);
        expect(sizesRequests).toEqual(['/api/review-image-sizes?snapshot=snap']);
        await loadImageSizes('snap');
        expect(sizesRequests).toHaveLength(1);
        // The route can show the new side: its kept failure is dropped; the old side, never unavailable, keeps its answer.
        expect(peekSettledReviewImage('snap', 'site.png', 'new')).toBeUndefined();
        expect(peekSettledReviewImage('snap', 'site.png', 'old')).toBeDefined();
        expect(peekImageSizes('snap')?.['site.png']).toEqual(shown['site.png']);
        if (refresh) expect(peekImageSizes('snap')?.['chart.png']).toEqual(refresh['chart.png']);
        expect(imageSizesPending('snap')).toBe(false);
      }
    } finally {
      resetImageSizesForTests();
    }
  });

  test('a first answer that is partial or empty asks nothing by itself (the page asks the route as before)', () => {
    const asked: string[] = [];
    globalThis.fetch = (async (input: string | URL | Request) => {
      asked.push(String(input));
      return new Response('{}', { status: 200 });
    }) as unknown as typeof fetch;
    try {
      primeImageSizes('snap-a', { 'chart.png': { new: { bytes: 10, width: 4, height: 3 } } }, true);
      primeImageSizes('snap-b', undefined, true);
      expect(asked).toEqual([]);
      expect(peekImageSizes('snap-b')).toBeUndefined();
      expect(imageSizesPending('snap-b')).toBe(true);
    } finally {
      resetImageSizesForTests();
    }
  });

  test('a new snapshot forgets every answer of the old one', async () => {
    answer(415, 'lfs-pointer');
    await fetchReviewImage('snap-1', 'chart.png', 'old', signal());
    expect(peekSettledReviewImage('snap-1', 'chart.png', 'old')).toBeDefined();
    await fetchReviewImage('snap-2', 'chart.png', 'old', signal());
    // Back on the first snapshot (a diff switched back), its sides are asked again.
    await fetchReviewImage('snap-1', 'chart.png', 'old', signal());
    expect(requests).toBe(3);
  });
});
