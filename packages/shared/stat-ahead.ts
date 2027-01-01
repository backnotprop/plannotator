/**
 * File looks a timer's pass asks for again and again (is there a claim folder, did config.json change), read together
 * off the main thread just before the pass: a pass asks a hundred or more, and when the disk is slow to answer
 * (another program searches all of it) the waits add up to seconds.
 *
 * Only inside a pass: everywhere else `statAhead` is a plain `statSync`, so a request that decides anything reads the disk
 * as it is. A path no pass asked about yet is read there and then, once in that pass.
 */
import { type Stats, statSync } from "node:fs";
import { stat } from "node:fs/promises";

/** A path not asked about for this long is no longer read ahead. Longer than the slowest pass is apart (the coordinator watch, 2 minutes). */
const ASKED_MS = 300_000;
const asked = new Map<string, number>();
let seen: Map<string, Stats | null> | null = null;

/** The file's stat, null when there is none to read. In a pass: as it was when the pass began. */
export function statAhead(path: string): Stats | null {
  if (seen) asked.set(path, performance.now());
  const known = seen?.get(path);
  if (known !== undefined) return known;
  let now: Stats | null = null;
  try {
    now = statSync(path, { throwIfNoEntry: false }) ?? null;
  } catch {
    // Not reachable: as not there.
  }
  seen?.set(path, now);
  return now;
}

/** Reads what the last passes asked about, all at once; the returned call runs `fn`, synchronous work only, as a pass with it. */
export async function lookAhead(): Promise<<T>(fn: () => T) => T> {
  const since = performance.now() - ASKED_MS;
  for (const [path, at] of asked) if (at < since) asked.delete(path);
  const mine = new Map(await Promise.all([...asked.keys()].map(async (path) => [path, await stat(path).catch(() => null)] as const)));
  return (fn) => {
    const outer = seen;
    seen = mine;
    try {
      return fn();
    } finally {
      seen = outer;
    }
  };
}

const startPass = (fn: () => void, stopped: () => boolean): Promise<void> =>
  // In a microtask of its own, so a throw stays an uncaught one, as from any timer.
  lookAhead().then((pass) => queueMicrotask(() => !stopped() && pass(fn)));

/** `setTimeout` for a pass. The returned call stops it, while it looks too. */
export function passTimeout(fn: () => void, ms: number): () => void {
  let stopped = false;
  const timer = setTimeout(() => void startPass(fn, () => stopped), ms);
  (timer as { unref?: () => void }).unref?.();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** `setInterval` for a pass, one at a time: a beat that comes while the last one still looks is left out. */
export function passInterval(fn: () => void, ms: number): () => void {
  let stopped = false;
  let looking = false;
  const timer = setInterval(() => {
    if (looking) return;
    looking = true;
    void startPass(fn, () => stopped).finally(() => (looking = false));
  }, ms);
  (timer as { unref?: () => void }).unref?.();
  return () => {
    stopped = true;
    clearInterval(timer);
  };
}
