/**
 * The host's answers to a page's picture asks (artifactPort.ts `servePageFiles`). What regresses: a page that asks
 * again and again (new pictures, new query strings) making the window load the same file again each time; more
 * than a few loads at once, so the window's own calls wait behind a page's pictures; a picture on screen waiting
 * behind the ones asked ahead; a failed load never tried again, or loaded again at every ask (a page can loop it); a
 * name the page made up loaded at all.
 */
import { expect, test } from 'bun:test';
import { PAGE_FILE_MESSAGE } from '@plannotator/core/artifact-action';
import { PAGE_FILE_LOADS, servePageFiles, type PageFiles } from './artifactPort';

function world() {
  const posted: { req?: string; blob?: Blob }[] = [];
  const port = { postMessage: (m: { req?: string; blob?: Blob }) => posted.push(m) } as unknown as MessagePort;
  const started: string[] = [];
  const pending = new Map<string, (blob: Blob | null) => void>();
  const files: PageFiles = {
    list: ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png', 'g.png'].map((name) => ({ name })),
    keyOf: (name, px) => `${name}:${px > 800 ? 'whole' : 800}`,
    load: (name, px) => new Promise((resolve) => { started.push(`${name}:${px}`); pending.set(`${name}:${px}`, resolve); }),
  };
  const serve = servePageFiles(port, files, RETRY);
  let seq = 0;
  const ask = (name: string, px = 300, near = false) => serve({ type: PAGE_FILE_MESSAGE, req: `r${++seq}`, name, px, near });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
  return { posted, started, pending, ask, settle, wait };
}

// The waits between tries of a failed load, short here (PAGE_FILE_RETRY_MS in the window).
const RETRY = [10, 20, 40];

test('a load that keeps failing is tried a few times, each after a longer wait, then never again for that page, however often it is asked', async () => {
  const w = world();
  const failAll = () => { for (const [key, resolve] of [...w.pending]) { w.pending.delete(key); resolve(null); } };
  const loads = () => w.started.filter((s) => s.startsWith('a.png')).length;
  w.ask('a.png');
  failAll();
  // Asked again and again meanwhile: no load before the wait is over.
  for (let i = 0; i < 200; i++) w.ask('a.png');
  await w.settle();
  expect(loads()).toBe(1);
  for (const [i, ms] of RETRY.entries()) {
    await w.wait(ms + 5);
    expect(loads()).toBe(i + 2);
    failAll();
  }
  await w.wait(RETRY.at(-1)! * 2);
  for (let i = 0; i < 200; i++) w.ask('a.png');
  await w.settle();
  expect(loads()).toBe(RETRY.length + 1);
  // Every ask was answered, with nothing.
  expect(w.posted.filter((m) => m.req && !m.blob)).toHaveLength(401);
});

test('asked a thousand times, a picture at one width loads once and every ask is answered with the same bytes', async () => {
  const w = world();
  for (let i = 0; i < 1000; i++) w.ask('a.png', 100 + (i % 50));
  expect(w.started).toEqual(['a.png:100']);
  const bytes = new Blob(['x']);
  w.pending.get('a.png:100')!(bytes);
  await w.settle();
  expect(w.posted.filter((m) => m.blob === bytes)).toHaveLength(1000);
  // Asked again later: from memory, no load.
  w.ask('a.png', 120);
  await w.settle();
  expect(w.started).toHaveLength(1);
  expect(w.posted.filter((m) => m.blob === bytes)).toHaveLength(1001);
});

test('a few loads at a time, a picture on screen before those asked ahead, and a failed load tried again', async () => {
  const w = world();
  for (const name of ['a.png', 'b.png', 'c.png', 'd.png', 'e.png', 'f.png']) w.ask(name);
  w.ask('g.png', 300, true);
  expect(w.started).toHaveLength(PAGE_FILE_LOADS);
  w.pending.get('a.png:300')!(null);
  await w.settle();
  // The picture on screen goes next, though it was asked last.
  expect(w.started.at(-1)).toBe('g.png:300');
  // a.png failed: tried again after a wait of its own, not at the next ask.
  w.ask('a.png');
  expect(w.started.filter((s) => s.startsWith('a.png'))).toHaveLength(1);
  for (const [key, resolve] of [...w.pending]) if (key !== 'a.png:300') resolve(new Blob([key]));
  await w.wait(RETRY[0]! + 5);
  expect(w.started.filter((s) => s.startsWith('a.png'))).toHaveLength(2);
  // A made-up name: answered with nothing, never loaded.
  w.ask('secret.env');
  await w.settle();
  expect(w.started.some((s) => s.startsWith('secret'))).toBe(false);
});
