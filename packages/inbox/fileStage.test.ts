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
import { fittedImage, versionSha } from './fittedImage';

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
const shot = file('att_shot', 'checkout.png', 'image', { width: 1440, height: 900 });
const big = file('att_big', 'poster.png', 'image', { width: 3840, height: 2160, size: 3_000_000 });

const at = (attachment: InboxAttachmentState): StagedFile => ({ attachment, version: 'current' });

interface FakePicture {
  src: string;
  decoding: string;
  removed: boolean;
  finish(): void;
}

/** A stage with every outside thing stood in for: reads counted and held, idle time run by hand. */
function world(options: { budget?: StageBudget; saveData?: boolean; fitted?: StageDeps['fitted'] } = {}) {
  const requests: { id: string; signal?: AbortSignal; answer(text?: string): void }[] = [];
  const idles: Array<() => void> = [];
  const pictures: FakePicture[] = [];
  const stage = new FileStage({
    budget: options.budget ?? DESKTOP_BUDGET,
    fitted: options.fitted,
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
          answer: (text = `# ${attachment.name}`) => resolve({ serverSession: 's', attachment, version, text, html: null }),
        });
      }),
    imageUrl: (attachment, version) => `/attachments/${attachment.id}/image${version === 'sent' ? '?version=sent' : ''}`,
    image: () => {
      let done: () => void = () => {};
      const decoded = new Promise<void>((resolve) => (done = resolve));
      const picture = {
        src: '',
        decoding: '',
        removed: false,
        decode: () => decoded,
        removeAttribute(name: string) {
          if (name === 'src') picture.removed = true;
        },
        finish: () => done(),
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
  expect(w.pictures[0]!.removed).toBe(true);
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

test('with fitted copies a picture is read ahead at the copy the viewer draws, counted at the copy\'s size, and a phone no longer skips a 4K original', async () => {
  // The viewer's box on a 2x desktop (700 x 440 CSS) and on a 3x phone (366 x 600): the same choice the viewer makes.
  const fitted = (box: { width: number; height: number }, ratio: number): StageDeps['fitted'] => (attachment, version) =>
    fittedImage(`/attachments/${attachment.id}/image`, attachment, versionSha(attachment, version), box, ratio);
  const desk = world({ fitted: fitted({ width: 700, height: 440 }, 2) });
  desk.stage.open(notes, 'current', [at(big)]);
  desk.stage.shown();
  await desk.idleTime();
  expect(desk.pictures.map((p) => p.src)).toEqual([fittedImage('/attachments/att_big/image', big, versionSha(big, 'current'), { width: 700, height: 440 }, 2)!.src]);
  expect(desk.pictures[0]!.src).toBe(`/attachments/att_big/image?w=1600&h=${'a'.repeat(64)}`);
  desk.pictures[0]!.finish();
  await desk.idleTime();
  // 1600 x 900 decoded, not the original's 3840 x 2160.
  expect(desk.stage.state.pictureBytes).toBe(1600 * 900 * 4);

  const phone = world({ budget: SMALL_BUDGET, fitted: fitted({ width: 366, height: 600 }, 3) });
  phone.stage.open(notes, 'current', [at(shot), at(big)]);
  phone.stage.shown();
  await phone.idleTime();
  expect(phone.pictures.map((p) => p.src)).toEqual([`/attachments/att_shot/image?w=800&h=${'a'.repeat(64)}`, `/attachments/att_big/image?w=800&h=${'a'.repeat(64)}`]);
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
  expect(w.pictures[0]!.removed).toBe(true);
  expect(w.stage.state).toEqual({ views: 0, viewBytes: 0, pictures: 0, pictureBytes: 0, inFlight: 0 });
  // A late answer keeps nothing, and no idle callback is left waiting.
  w.pictures[0]!.finish();
  await w.idleTime();
  expect(w.stage.state.pictures).toBe(0);
  expect(w.idles).toHaveLength(0);
});
