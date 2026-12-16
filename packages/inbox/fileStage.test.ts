/**
 * The file pane's stage (fileStage.ts): what it reads ahead, when, what it keeps, and what it lets go. What
 * regresses without it: a step to the next file, or back to one just seen, reads it again over the network and
 * shows an empty pane meanwhile. What regresses with a careless one: a changed file drawn as it was, work for
 * files the person stepped away from still running, preparing before the open file has painted (in the way of
 * the step), a phone decoding 4K originals it may never show, and a closed pane holding its files.
 */
import { expect, test } from 'bun:test';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentView } from './api';
import { DESKTOP_BUDGET, FileStage, SMALL_BUDGET, StageCache, type StageBudget, type StageDeps, type StagedFile } from './fileStage';
import { viewerCopy } from './fittedImage';
import { askPicture, forgetPictures, hearPicture, pictureNow } from './pictureNow';

function file(id: string, name: string, kind: string, extra: Partial<InboxAttachmentState> = {}): InboxAttachmentState {
  return {
    id,
    name,
    path: `/work/harbor/${name}`,
    kind: kind as InboxAttachmentState['kind'],
    named_path: null,
    sent_sha256: 's'.repeat(64),
    size: 1000,
    sent_at: '2026-10-10T10:42:00.000Z',
    sent_mtime: '2026-10-10T10:42:00.000Z',
    message_id: 'msg_01K7M1MMMMMMMMMMMMMMMMMMMM',
    changed_since_sent: false,
    unavailable: null,
    current: { sha256: 'a'.repeat(64), size: 1000, mtime: '2026-10-10T10:42:00.000Z' },
    ...extra,
  };
}

const notes = file('att_notes', 'notes.md', 'markdown');
const plan = file('att_plan', 'plan.md', 'markdown');
const code = file('att_code', 'server.ts', 'code');
/** Pictures whose file on disk is still the bytes sent (their recorded size holds). */
const unchanged = { sha256: 's'.repeat(64), size: 1000, mtime: '2026-10-10T10:42:00.000Z' };
const shot = file('att_shot', 'checkout.png', 'image', { width: 1440, height: 900, current: unchanged });
const big = file('att_big', 'poster.png', 'image', { width: 3840, height: 2160, size: 3_000_000, current: unchanged });
/** The Inbox's answer for a file now hashed `sha`. */
const hashed = (attachment: InboxAttachmentState, sha: string): InboxAttachmentState => ({ ...attachment, current: { sha256: sha, size: 1000, mtime: '2026-10-10T11:00:00.000Z' } });

const at = (attachment: InboxAttachmentState): StagedFile => ({ attachment, version: 'current' });

interface FakePicture {
  src: string;
  decoding: string;
  requested: string;
  /** Decoded, at `natural` (its naturalWidth and naturalHeight) when given. */
  finish(natural?: { width: number; height: number }): void;
}

/** A stage with every outside thing stood in for: reads counted and held, idle time run by hand. */
function world(options: { budget?: StageBudget; saveData?: boolean; fitted?: StageDeps['fitted']; ask?: StageDeps['ask'] } = {}) {
  const requests: { id: string; signal?: AbortSignal; answer(text?: string, sha?: string): void }[] = [];
  const idles: Array<() => void> = [];
  const pictures: FakePicture[] = [];
  const stage = new FileStage({
    budget: options.budget ?? DESKTOP_BUDGET,
    fitted: options.fitted,
    ask: options.ask,
    saveData: () => options.saveData === true,
    drawReady: async () => {},
    idle: (run) => {
      idles.push(run);
      return () => {
        const i = idles.indexOf(run);
        if (i >= 0) idles.splice(i, 1);
      };
    },
    read: (attachment, version, signal) =>
      new Promise<AttachmentView>((resolve, reject) => {
        signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
        requests.push({
          id: attachment.id,
          signal,
          // `sha`: the hash the Inbox reports for the bytes it read (the window's own, unless given).
          answer: (text = `# ${attachment.name}`, sha?: string) => resolve({ serverSession: 's', attachment: sha ? hashed(attachment, sha) : attachment, version, text, html: null }),
        });
      }),
    imageUrl: (attachment, version) => `/attachments/${attachment.id}/image${version === 'sent' ? '?version=sent' : ''}`,
    image: () => {
      let done: () => void = () => {};
      const decoded = new Promise<void>((resolve) => (done = resolve));
      let url = '';
      const picture = {
        requested: '',
        get src() { return url; },
        set src(value: string) {
          url = value;
          if (value) this.requested = value;
        },
        decoding: '',
        naturalWidth: 0,
        naturalHeight: 0,
        decode: () => decoded,
        finish: (natural?: { width: number; height: number }) => {
          if (natural) Object.assign(picture, { naturalWidth: natural.width, naturalHeight: natural.height });
          done();
        },
      };
      pictures.push(picture);
      return picture as unknown as HTMLImageElement;
    },
  });
  /** Runs every idle callback waiting now, and lets the promises they start settle. */
  const idleTime = async () => {
    for (let round = 0; round < 4; round++) {
      for (const run of idles.splice(0)) run();
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  };
  return { stage, requests, idles, pictures, idleTime };
}

test('nothing is read ahead until the open file has painted, and then only in idle time', async () => {
  const w = world();
  w.stage.open(notes, 'current', [at(plan), at(code)]);
  await w.idleTime();
  expect(w.requests).toHaveLength(0);
  expect(w.idles).toHaveLength(0);
  w.stage.shown();
  // Painted, but nothing starts until the idle callback runs.
  expect(w.requests).toHaveLength(0);
  expect(w.idles).toHaveLength(1);
  await w.idleTime();
  expect(w.requests.map((r) => r.id)).toEqual(['att_plan', 'att_code']);
});

test('a step to a neighbour read ahead makes no request: its view is ready, and the pane\'s own read joins one in flight', async () => {
  const w = world();
  w.stage.open(notes, 'current', [at(plan), at(code)]);
  w.stage.shown();
  await w.idleTime();
  w.requests.find((r) => r.id === 'att_plan')!.answer('# Plan');
  await w.idleTime();
  expect(w.stage.ready(plan, 'current')?.text).toBe('# Plan');
  // The code file is still on its way when the person steps to it: the pane's read is the same request.
  const before = w.requests.length;
  const joined = w.stage.read(code, 'current');
  w.stage.open(code, 'current', [at(notes)]);
  w.requests.find((r) => r.id === 'att_code')!.answer('export const x = 1;');
  expect((await joined).text).toBe('export const x = 1;');
  expect(w.requests.length).toBe(before);
  // And the step back to a file it read itself comes from memory.
  const pane = w.stage.read(notes, 'current');
  w.requests.at(-1)!.answer('# Notes');
  await pane;
  const count = w.requests.length;
  expect(w.stage.ready(notes, 'current')?.text).toBe('# Notes');
  expect((await w.stage.read(notes, 'current')).text).toBe('# Notes');
  expect(w.requests.length).toBe(count);
});

test('a file whose version changed is read again, never drawn as it was', async () => {
  const w = world();
  const first = w.stage.read(plan, 'current');
  w.requests[0]!.answer('# Plan v1');
  await first;
  expect(w.stage.ready(plan, 'current')?.text).toBe('# Plan v1');
  const changed = { ...plan, current: { sha256: 'b'.repeat(64), size: 1000, mtime: '2026-10-10T11:00:00.000Z' } };
  expect(w.stage.ready(changed, 'current')).toBeNull();
  const again = w.stage.read(changed, 'current');
  expect(w.requests).toHaveLength(2);
  w.requests[1]!.answer('# Plan v2');
  expect((await again).text).toBe('# Plan v2');
  // The sent version is its own file.
  expect(w.stage.ready(plan, 'sent')).toBeNull();
  // Opening the changed file lets the old copy go.
  w.stage.open(changed, 'current', []);
  expect(w.stage.ready(plan, 'current')).toBeNull();
  expect(w.stage.ready(changed, 'current')?.text).toBe('# Plan v2');
});

test('a rapid step and closing the pane stop unfinished foreground reads', async () => {
  const w = world();
  const first = w.stage.read(notes, 'current').catch((e) => e.name);
  w.stage.open(notes, 'current', []);
  const second = w.stage.read(plan, 'current').catch((e) => e.name);
  w.stage.open(plan, 'current', [at(notes)]);
  expect(await first).toBe('AbortError');
  expect(w.requests[1]!.signal?.aborted).toBe(false);
  w.stage.release();
  expect(await second).toBe('AbortError');
});

test('an oversized result never starts an idle retry loop and a later press can still read it', async () => {
  const w = world({ budget: { ...DESKTOP_BUDGET, viewBytes: 100 } });
  w.stage.open(notes, 'current', [at(plan)]);
  w.stage.shown();
  await w.idleTime();
  w.requests[0]!.answer('x'.repeat(200));
  await w.idleTime();
  await w.idleTime();
  expect(w.requests).toHaveLength(1);
  const pressed = w.stage.read(plan, 'current');
  w.requests[1]!.answer('ready');
  expect((await pressed).text).toBe('ready');
});

test('a page is never read ahead or kept: it reads again as before', async () => {
  const w = world();
  const page = file('att_page', 'mock.html', 'html');
  w.stage.open(notes, 'current', [at(page)]);
  w.stage.shown();
  await w.idleTime();
  expect(w.requests).toHaveLength(0);
  const read = w.stage.read(page, 'current');
  w.requests[0]!.answer('<html></html>');
  await read;
  expect(w.stage.ready(page, 'current')).toBeNull();
});

test('the cache never holds more than its budget, and the least recently used goes first', () => {
  const dropped: string[] = [];
  const cache = new StageCache<string>(3, 100, (value) => dropped.push(value));
  cache.set('a', 'a', 10);
  cache.set('b', 'b', 10);
  cache.set('c', 'c', 10);
  cache.get('a'); // a is used again: b is now the oldest
  cache.set('d', 'd', 10);
  expect(cache.keys()).toEqual(['c', 'a', 'd']);
  expect(dropped).toEqual(['b']);
  // Bytes: a big one pushes out as many old ones as it must.
  cache.set('e', 'e', 85);
  expect(cache.bytes).toBeLessThanOrEqual(100);
  expect(cache.keys()).toEqual(['d', 'e']);
  // One bigger than the whole budget is not kept at all.
  expect(cache.set('huge', 'huge', 101)).toBe(false);
  expect(cache.has('huge')).toBe(false);
  expect(cache.size).toBeLessThanOrEqual(3);
});

test('views kept by the stage stay inside its count and bytes', async () => {
  const budget: StageBudget = { ...SMALL_BUDGET, views: 2, viewBytes: 1000 };
  const w = world({ budget });
  for (const f of [notes, plan, code]) {
    const read = w.stage.read(f, 'current');
    w.requests.at(-1)!.answer('x'.repeat(200));
    await read;
    expect(w.stage.state.views).toBeLessThanOrEqual(2);
    expect(w.stage.state.viewBytes).toBeLessThanOrEqual(1000);
  }
  expect(w.stage.ready(notes, 'current')).toBeNull();
  expect(w.stage.ready(code, 'current')).not.toBeNull();
});

test('work for a file that is no longer a neighbour stops, and never more than two are in flight', async () => {
  const w = world();
  const fourth = file('att_fourth', 'readme.md', 'markdown');
  w.stage.open(notes, 'current', [at(plan), at(shot), at(fourth)]);
  w.stage.shown();
  await w.idleTime();
  expect(w.stage.state.inFlight).toBe(2);
  expect(w.requests.map((r) => r.id)).toEqual(['att_plan']);
  expect(w.pictures).toHaveLength(1);
  // The person steps far away: the plan's read is aborted and the picture's load stopped.
  w.stage.open(code, 'current', [at(fourth)]);
  expect(w.requests[0]!.signal?.aborted).toBe(true);
  expect(w.pictures[0]!.src).toBe('');
  expect(w.stage.state.inFlight).toBe(0);
  // Its new neighbour starts once it has painted.
  w.stage.shown();
  await w.idleTime();
  expect(w.requests.at(-1)!.id).toBe('att_fourth');
});

test('a picture is fetched and decoded at the address the viewer draws; a phone skips an original too big to keep', async () => {
  const w = world();
  w.stage.open(notes, 'current', [at(shot), at(big)]);
  w.stage.shown();
  await w.idleTime();
  expect(w.pictures.map((p) => p.src)).toEqual(['/attachments/att_shot/image', '/attachments/att_big/image']);
  w.pictures[0]!.finish();
  await w.idleTime();
  expect(w.stage.state.pictures).toBe(1);
  expect(w.stage.state.pictureBytes).toBe(1440 * 900 * 4);

  const phone = world({ budget: SMALL_BUDGET });
  phone.stage.open(notes, 'current', [at(shot), at(big)]);
  phone.stage.shown();
  await phone.idleTime();
  expect(phone.pictures.map((p) => p.src)).toEqual(['/attachments/att_shot/image']);
});

/** The viewer's own choice of copy (fittedImage.ts `viewerCopy`), in a box at a pixel ratio. */
const fitted = (box: { width: number; height: number }, ratio: number): StageDeps['fitted'] => (attachment, version) =>
  viewerCopy(`/attachments/${attachment.id}/image${version === 'sent' ? '?version=sent' : ''}`, attachment, version, box, ratio, false);

test('a picture changed on disk since it was sent is read ahead as itself, never a copy laid out at the old size', async () => {
  const changed = hashed(big, 'c'.repeat(64));
  const w = world({ fitted: fitted({ width: 700, height: 440 }, 2) });
  w.stage.open(notes, 'current', [at(changed), { attachment: changed, version: 'sent' }]);
  w.stage.shown();
  await w.idleTime();
  expect(w.pictures.map((p) => p.src)).toEqual(['/attachments/att_big/image', `/attachments/att_big/image?version=sent&w=1600&h=${'s'.repeat(64)}`]);
});

test('a picture is counted at the size actually decoded, and one past the per-picture cap is let go at once', async () => {
  const w = world({ budget: SMALL_BUDGET, fitted: fitted({ width: 366, height: 600 }, 3) });
  w.stage.open(notes, 'current', [at(shot), at(big)]);
  w.stage.shown();
  await w.idleTime();
  // The copy as asked.
  w.pictures[0]!.finish({ width: 800, height: 500 });
  // An Inbox that could not scale sent the 4K original at the copy's address.
  w.pictures[1]!.finish({ width: 3840, height: 2160 });
  await w.idleTime();
  expect(w.stage.state.pictures).toBe(1);
  expect(w.stage.state.pictureBytes).toBe(800 * 500 * 4);
  expect(w.pictures[1]!.src).toBe('');
  expect(w.pictures).toHaveLength(2); // No second download of the oversized original.
});

test('a kept view of the file as it is now is drawn at once, then read again in idle time and redrawn only if the Inbox\'s hash changed', async () => {
  const w = world();
  const first = w.stage.read(plan, 'current');
  w.requests[0]!.answer('# Plan v1');
  await first;
  // The step back: drawn from memory after the frame paints, with no request on the step itself.
  const drawn: string[] = [];
  const cancel = w.stage.drawKept(plan, 'current', (view) => drawn.push(view.text))!;
  expect(cancel).toBeFunction();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(drawn).toEqual(['# Plan v1']);
  expect(w.requests).toHaveLength(1);
  // Then quietly read again: unchanged, nothing redraws.
  await w.idleTime();
  expect(w.requests).toHaveLength(2);
  w.requests[1]!.answer('# Plan v1');
  await w.idleTime();
  expect(drawn).toEqual(['# Plan v1']);

  // Changed on disk without the window hearing (its record still holds the old hash): the new text replaces it.
  w.stage.drawKept(plan, 'current', (view) => drawn.push(view.text));
  await w.idleTime();
  w.requests[2]!.answer('# Plan v2', 'b'.repeat(64));
  await w.idleTime();
  expect(drawn).toEqual(['# Plan v1', '# Plan v1', '# Plan v2']);
  // Kept under the Inbox's hash, and the window's old hash leads to it (the newest read there is): v1 is gone.
  expect(w.stage.ready(hashed(plan, 'b'.repeat(64)), 'current')?.text).toBe('# Plan v2');
  expect(w.stage.ready(plan, 'current')?.text).toBe('# Plan v2');
  // The version sent never changes: no read again.
  const sent = w.stage.read(plan, 'sent');
  w.requests[3]!.answer('# Plan sent');
  await sent;
  w.stage.drawKept(plan, 'sent', () => {});
  await w.idleTime();
  expect(w.requests).toHaveLength(4);
});

test('a change while a read is in flight: kept under the hash the Inbox read, and a read again the person stepped away from draws nothing', async () => {
  const w = world();
  w.stage.open(notes, 'current', [at(plan)]);
  w.stage.shown();
  await w.idleTime();
  // The read ahead left with the window's hash; the file changed before the Inbox read it.
  w.requests[0]!.answer('# Plan v2', 'b'.repeat(64));
  await w.idleTime();
  expect(w.stage.ready(hashed(plan, 'b'.repeat(64)), 'current')?.text).toBe('# Plan v2');
  // The window, still on the old hash, steps to it: the newer read draws at once, and read-ahead is not asked again.
  expect(w.stage.ready(plan, 'current')?.text).toBe('# Plan v2');
  expect(w.requests).toHaveLength(1);
  // A window that has since heard of a third version reads that.
  expect(w.stage.ready(hashed(plan, 'c'.repeat(64)), 'current')).toBeNull();

  const now = hashed(plan, 'b'.repeat(64));
  const drawn: string[] = [];
  const cancel = w.stage.drawKept(now, 'current', (view) => drawn.push(view.text))!;
  await w.idleTime();
  expect(w.requests).toHaveLength(2);
  // The person steps on before the Inbox answers, and the file changed again: the late answer draws nothing.
  cancel();
  expect(w.requests[1]!.signal?.aborted).toBe(true);
  w.requests[1]!.answer('# Plan v3', 'c'.repeat(64));
  await w.idleTime();
  expect(drawn).toEqual(['# Plan v2']);
});

test('a neighbour is asked about before it is read ahead: a file changed on disk since the window heard is read ahead as it is now, and a step there draws that, at its size', async () => {
  const NEW = 'n'.repeat(64);
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  let answer = { sha: NEW, width: 2000, height: 3000 };
  globalThis.fetch = (async (url: string, init?: RequestInit) => {
    asked.push(`${init?.method} ${url}`);
    return new Response(null, { headers: { etag: `"${answer.sha}"`, 'x-image-width': String(answer.width), 'x-image-height': String(answer.height) } });
  }) as unknown as typeof fetch;
  forgetPictures();
  try {
    const box = { width: 700, height: 440 };
    // The window still holds the poster as the bytes sent (3840 x 2160); on disk it is now a 2000 x 3000 picture.
    const w = world({ fitted: fitted(box, 2), ask: (attachment) => askPicture(`/attachments/${attachment.id}/image`, attachment) });
    w.stage.open(notes, 'current', [at(big)]);
    w.stage.shown();
    await w.idleTime();
    expect(asked).toEqual(['HEAD /attachments/att_big/image']);
    // Fit draws it 293 CSS pixels wide (587 at 2x): the new bytes' 800 copy, by their hash, not the old bytes' 1600.
    // The read-ahead never waits for the answer: it starts from what the window holds, and when the answer names
    // other bytes that one is let go and the new one read ahead in its place.
    const stale = `/attachments/att_big/image?w=1600&h=${'s'.repeat(64)}`;
    const drawn = `/attachments/att_big/image?w=800&h=${NEW}`;
    expect(w.pictures.map((p) => p.requested)).toEqual([stale, drawn]);
    expect(w.pictures[0]!.src).toBe('');
    // The step: the viewer chooses that same decoded copy, laid out at the new size, with no request of its own.
    expect(viewerCopy('/attachments/att_big/image', big, 'current', box, 2, false)?.src).toBe(drawn);
    expect(pictureNow(big, 'current')).toEqual({ sha256: NEW, width: 2000, height: 3000 });
    // Its version sent is still the bytes sent.
    expect(pictureNow(big, 'sent')).toEqual({ sha256: 's'.repeat(64), width: 3840, height: 2160 });
    // Kept, then changed on disk again while the person is elsewhere: the next time it is a neighbour it is asked
    // about again, and the new bytes are read ahead in place of the kept ones.
    w.pictures[1]!.finish();
    await w.idleTime();
    expect(w.stage.state.pictures).toBe(1);
    answer = { sha: 'm'.repeat(64), width: 2000, height: 2500 };
    w.stage.open(plan, 'current', [at(big)]);
    w.stage.shown();
    await w.idleTime();
    expect(asked).toHaveLength(2);
    expect(w.pictures.map((p) => p.requested)).toEqual([stale, drawn, `/attachments/att_big/image?w=800&h=${'m'.repeat(64)}`]);
  } finally {
    globalThis.fetch = realFetch;
    forgetPictures();
  }
});

test('with fitted copies a picture is read ahead at the copy the viewer draws, counted at the copy\'s size, and a phone no longer skips a 4K original', async () => {
  // The viewer's box on a 2x desktop (700 x 440 CSS) and on a 3x phone (366 x 600): the same choice the viewer makes.
  const desk = world({ fitted: fitted({ width: 700, height: 440 }, 2) });
  desk.stage.open(notes, 'current', [at(big)]);
  desk.stage.shown();
  await desk.idleTime();
  expect(desk.pictures.map((p) => p.src)).toEqual([viewerCopy('/attachments/att_big/image', big, 'current', { width: 700, height: 440 }, 2, false)!.src]);
  expect(desk.pictures[0]!.src).toBe(`/attachments/att_big/image?w=1600&h=${'s'.repeat(64)}`);
  desk.pictures[0]!.finish();
  await desk.idleTime();
  // 1600 x 900 decoded, not the original's 3840 x 2160.
  expect(desk.stage.state.pictureBytes).toBe(1600 * 900 * 4);

  const phone = world({ budget: SMALL_BUDGET, fitted: fitted({ width: 366, height: 600 }, 3) });
  phone.stage.open(notes, 'current', [at(shot), at(big)]);
  phone.stage.shown();
  await phone.idleTime();
  // At 3x, 366 CSS pixels are 1098 device pixels: the 1440-wide screenshot draws as itself, the poster from its 1600 copy.
  expect(phone.pictures.map((p) => p.src)).toEqual(['/attachments/att_shot/image', `/attachments/att_big/image?w=1600&h=${'s'.repeat(64)}`]);
  for (const picture of phone.pictures) picture.finish();
  await phone.idleTime();
  expect(phone.stage.state.pictures).toBe(2);
  expect(phone.stage.state.pictureBytes).toBeLessThanOrEqual(SMALL_BUDGET.pictureBytes);

  // Past the Inbox's scaling cap the copy's address would bring the original: still skipped.
  const huge = file('att_huge', 'scan.png', 'image', { width: 12000, height: 9000, size: 40_000_000 });
  const capped = world({ budget: SMALL_BUDGET, fitted: fitted({ width: 366, height: 600 }, 3) });
  capped.stage.open(notes, 'current', [at(huge)]);
  capped.stage.shown();
  await capped.idleTime();
  expect(capped.pictures).toEqual([]);

  // A tall screenshot's 1600-wide copy (1600 x 2778, 4.4 MP) is more than a phone keeps: it is not fetched to be
  // thrown away. A desktop keeps it.
  const tall = file('att_tall', 'full-page.png', 'image', { width: 2880, height: 5000, size: 2_000_000, current: unchanged });
  const small = world({ budget: SMALL_BUDGET, fitted: fitted({ width: 366, height: 600 }, 3) });
  small.stage.open(notes, 'current', [at(tall)]);
  small.stage.shown();
  await small.idleTime();
  expect(small.pictures).toEqual([]);
  const wide = world({ fitted: fitted({ width: 700, height: 440 }, 2) });
  wide.stage.open(notes, 'current', [at(tall)]);
  wide.stage.shown();
  await wide.idleTime();
  expect(wide.pictures).toHaveLength(1);
});

test('a file gone A, B, then A again draws A: what was heard while the record still said A does not stand for it', () => {
  forgetPictures();
  const A = 's'.repeat(64);
  const B = 'b'.repeat(64);
  const record = (sha256: string) => ({ ...big, current: { ...big.current!, sha256 } });
  // The Inbox said B while the window's record still said A.
  hearPicture(record(A), { sha256: B, width: 2000, height: 3000 });
  expect(pictureNow(record(A), 'current')?.sha256).toBe(B);
  // The record catches up with B, then the file goes back to A and the record follows.
  expect(pictureNow(record(B), 'current')?.sha256).toBe(B);
  expect(pictureNow(record(A), 'current')).toEqual({ sha256: A, width: 3840, height: 2160 });
  forgetPictures();
});

test('saving data turns read ahead off; what the person opened is still kept', async () => {
  const w = world({ saveData: true });
  w.stage.open(notes, 'current', [at(plan), at(shot)]);
  w.stage.shown();
  await w.idleTime();
  expect(w.requests).toHaveLength(0);
  expect(w.pictures).toHaveLength(0);
  const read = w.stage.read(notes, 'current');
  w.requests[0]!.answer('# Notes');
  await read;
  expect(w.stage.ready(notes, 'current')).not.toBeNull();
});

test('releasing the stage (the pane closed) aborts what is in flight and keeps nothing', async () => {
  const w = world();
  const read = w.stage.read(notes, 'current');
  w.requests[0]!.answer('# Notes');
  await read;
  w.stage.open(notes, 'current', [at(plan), at(shot)]);
  w.stage.shown();
  await w.idleTime();
  expect(w.stage.state.inFlight).toBe(2);
  w.stage.release();
  expect(w.requests[1]!.signal?.aborted).toBe(true);
  expect(w.pictures[0]!.src).toBe('');
  expect(w.stage.state).toEqual({ views: 0, viewBytes: 0, pictures: 0, pictureBytes: 0, inFlight: 0 });
  // A late answer keeps nothing, and no idle callback is left waiting.
  w.pictures[0]!.finish();
  await w.idleTime();
  expect(w.stage.state.pictures).toBe(0);
  expect(w.idles).toHaveLength(0);
});

test("a picture the window holds itself (a blob: or data: address) is never asked about: nothing is sent", async () => {
  const saved = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    sent.push(String(input));
    return new Response(null, { headers: { etag: '"abc"' } });
  }) as typeof fetch;
  try {
    expect(await askPicture('blob:24305c28-f897-405e-b561-472912b051d8', { id: 'att_tour' } as Parameters<typeof askPicture>[1])).toBeNull();
    expect(await askPicture('data:image/png;base64,AAAA', { id: 'att_data' } as Parameters<typeof askPicture>[1])).toBeNull();
    expect(sent).toEqual([]);
  } finally {
    globalThis.fetch = saved;
  }
});
