/**
 * The strip's frames, read in the browser: a second, muted video of the same film seeks and is drawn small, one frame
 * at a time. Kept per film version up to `FRAMES_MAX_BYTES` over every film, the ones drawn longest ago going first.
 */

import { showsItsMoment } from './film';
import { frameAt } from './frameGrab';

export const FRAMES_MAX_BYTES = 24 * 1024 * 1024;
const SEEK_TIMEOUT_MS = 12_000;
/** The reader lets go of the film once it has had nothing to read for this long (Safari reads ahead as long as it holds one). */
const RELEASE_MS = 1500;
/** A film whose frames take longer than this each (a slow linked computer) gets only a few across it. */
const SLOW_MS = 1500;
const COARSE = 6;

interface Frame {
  time: number;
  /** Null: the film has no picture for this moment (half a file), and none is shown. */
  picture: HTMLCanvasElement | null;
  bytes: number;
  used: number;
}

const films = new Map<string, Frame[]>();
const frameLengths = new Map<string, number>();
let held = 0;
let clock = 0;

export const framesHeldBytes = () => held;

function keep(key: string, frame: Frame): void {
  const list = films.get(key) ?? [];
  films.set(key, list);
  list.push(frame);
  held += frame.bytes;
  while (held > FRAMES_MAX_BYTES) {
    let oldest: { key: string; at: number; frame: Frame } | null = null;
    for (const [k, frames] of films) frames.forEach((one, at) => {
      if (!oldest || one.used < oldest.frame.used) oldest = { key: k, at, frame: one };
    });
    if (!oldest) return;
    const gone: { key: string; at: number; frame: Frame } = oldest;
    films.get(gone.key)!.splice(gone.at, 1);
    if (films.get(gone.key)!.length === 0) films.delete(gone.key);
    if (gone.frame.picture) gone.frame.picture.width = 0;
    held -= gone.frame.bytes;
  }
}

const once = (target: EventTarget, type: string, ms: number): Promise<boolean> =>
  new Promise((resolve) => {
    const done = (ok: boolean) => {
      clearTimeout(timer);
      target.removeEventListener(type, yes);
      target.removeEventListener('error', no);
      target.removeEventListener('abort', no);
      resolve(ok);
    };
    const yes = () => done(true);
    const no = () => done(false);
    const timer = setTimeout(no, ms);
    target.addEventListener(type, yes);
    target.addEventListener('error', no);
    target.addEventListener('abort', no);
  });

const breath = () => new Promise<void>((resolve) => {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => resolve(), { timeout: 120 });
  else setTimeout(resolve, 0);
});

/** A frame already read of this film version, the first of them: null when none was. */
export function heldFrame(key: string): HTMLCanvasElement | null {
  let first: Frame | null = null;
  for (const frame of films.get(key) ?? []) if (frame.picture && (!first || frame.time < first.time)) first = frame;
  return first?.picture ?? null;
}

function hiddenFilm(src: string, inPage: boolean): HTMLVideoElement {
  const film = document.createElement('video');
  film.muted = true;
  film.playsInline = true;
  film.preload = 'metadata';
  film.disableRemotePlayback = true;
  film.src = src;
  if (inPage) {
    film.setAttribute('aria-hidden', 'true');
    film.tabIndex = -1;
    film.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0.01;pointer-events:none';
    document.body.append(film);
  }
  return film;
}

function dropFilm(film: HTMLVideoElement): void {
  film.pause();
  film.removeAttribute('src');
  film.load();
  film.remove();
}

/** The film's frame at `time`, read from a second, hidden one: the film on screen is the person's, and may be gone. */
export async function frameApart(src: string, time: number): Promise<Blob | null> {
  const film = hiddenFilm(src, true);
  try {
    if (!(await once(film, 'loadedmetadata', SEEK_TIMEOUT_MS))) return null;
    return await frameAt(film, time, SEEK_TIMEOUT_MS);
  } finally {
    dropFilm(film);
  }
}

export class FilmFrames {
  private wanted: number[] = [];
  private peeked: number | null = null;
  private film: HTMLVideoElement | null = null;
  private busy = false;
  private closed = false;
  private holding = false;
  private resume: (() => void) | null = null;
  private release: ReturnType<typeof setTimeout> | undefined;
  private took: number[] = [];
  private stopped = false;
  /** This browser says which frame it shows. */
  private says = false;
  private lastShown = true;
  private missed = 0;
  /** The browser draws a film only while it is in the page (some builds of Safari's engine): the reader's is, out of sight. */
  private inPage = false;
  /** No frame can be read (its codec, its origin): the timeline goes on without them. */
  unreadable = false;

  constructor(
    private readonly options: {
      src: string;
      /** The film's version: its frames are kept under it. */
      key: string;
      height: number;
      onFrame: () => void;
      /** The larger picture under the pointer is ready to be drawn from `film` (null: there is none). */
      onPeek: (time: number, film: HTMLVideoElement | null) => void;
      onUnreadable: () => void;
    },
  ) {}

  /** How long one frame lasts, once measured. */
  get frameLength(): number {
    return frameLengths.get(this.options.key) ?? 1 / 30;
  }

  get count(): number {
    return films.get(this.options.key)?.reduce((sum, frame) => sum + (frame.picture ? 1 : 0), 0) ?? 0;
  }

  /** No more frames are coming for what is wanted: the ones there are stand only for their own moment. */
  get partial(): boolean {
    return this.slow || this.stopped;
  }

  nearest(time: number): Frame | null {
    let best: Frame | null = null;
    for (const frame of films.get(this.options.key) ?? []) {
      if (!best || Math.abs(frame.time - time) < Math.abs(best.time - time)) best = frame;
    }
    if (best) best.used = ++clock;
    return best;
  }

  /** The frames to have, in order; `near` seconds is close enough to one already read. */
  want(times: readonly number[], near: number): void {
    const have = films.get(this.options.key) ?? [];
    this.wanted = times.filter((time) => !have.some((frame) => Math.abs(frame.time - time) <= near));
    void this.run();
  }

  /** The frame under the pointer, before the others. */
  peek(time: number | null): void {
    this.peeked = time;
    if (time !== null) void this.run();
  }

  /** The person scrubs, or the film itself waits for its bytes: it has the network and the decoder. */
  hold(on: boolean): void {
    this.holding = on;
    if (on) return;
    this.resume?.();
    this.resume = null;
  }

  close(): void {
    this.closed = true;
    this.hold(false);
    this.letGo();
  }

  private letGo(): void {
    clearTimeout(this.release);
    const film = this.film;
    this.film = null;
    if (!film) return;
    dropFilm(film);
  }

  private async open(): Promise<HTMLVideoElement | null> {
    clearTimeout(this.release);
    if (this.film) return this.film;
    const film = hiddenFilm(this.options.src, this.inPage);
    this.film = film;
    if (!(await once(film, 'loadedmetadata', SEEK_TIMEOUT_MS))) return null;
    // A first seek nobody watches makes Chrome load a WebM's index; watched, it reads through the whole film instead.
    if (!this.closed && film.duration > 1) {
      const there = once(film, 'seeked', SEEK_TIMEOUT_MS);
      film.currentTime = 0.1;
      await there;
    }
    return film;
  }

  private get slow(): boolean {
    return this.took.length >= 3 && [...this.took].sort((a, b) => a - b)[this.took.length >> 1]! > SLOW_MS;
  }

  private next(): { time: number; peek: boolean } | null {
    if (this.peeked !== null && !this.slow) {
      const time = this.peeked;
      this.peeked = null;
      return { time, peek: true };
    }
    if (this.slow && this.count >= COARSE) return null;
    const time = this.wanted.shift();
    return time === undefined ? null : { time, peek: false };
  }

  private async run(): Promise<void> {
    if (this.busy || this.closed || this.unreadable) return;
    this.busy = true;
    while (!this.closed) {
      if (this.holding) await new Promise<void>((resolve) => (this.resume = resolve));
      if (this.closed) break;
      const job = this.next();
      if (!job) {
        if (this.slow) {
          // Its few frames are read: what is still wanted is never coming, and asking on would never yield.
          this.wanted = [];
          this.peeked = null;
          this.options.onFrame();
          break;
        }
        if (this.film && !frameLengths.has(this.options.key)) await this.measure(this.film);
        if (this.wanted.length > 0 || this.peeked !== null) continue;
        // Everything asked for was read and none of it was there: a film that will not seek.
        if (this.film && !this.closed && this.count === 0) {
          this.unreadable = true;
          this.options.onUnreadable();
        }
        break;
      }
      const film = await this.open();
      if (this.closed) break;
      if (!film || !(await this.read(film, job))) {
        if (this.closed) break;
        this.unreadable = this.count === 0;
        this.stopped = true;
        if (this.unreadable) this.options.onUnreadable();
        else this.options.onFrame();
        this.wanted = [];
        this.letGo();
        break;
      }
      await breath();
    }
    this.busy = false;
    if (!this.closed) this.release = setTimeout(() => this.letGo(), RELEASE_MS);
  }

  private async read(film: HTMLVideoElement, job: { time: number; peek: boolean }): Promise<boolean> {
    const began = performance.now();
    const there = once(film, 'seeked', SEEK_TIMEOUT_MS);
    const same = film.currentTime === job.time;
    const seen: { at: number | null; stop?: boolean } = { at: null };
    const see = (_now: number, meta: { mediaTime: number }) => {
      this.says = true;
      seen.at = meta.mediaTime;
      if (!seen.stop) film.requestVideoFrameCallback(see);
    };
    film.requestVideoFrameCallback?.(see);
    film.currentTime = job.time;
    if (!(await there) || this.closed || !film.videoWidth) return false;
    this.took.push(performance.now() - began);
    if (this.took.length > 9) this.took.shift();
    if (!same) this.lastShown = await this.shows(film, job.time, seen);
    seen.stop = true;
    this.stopped = false;
    if (this.closed) return false;
    if (!this.lastShown) keep(this.options.key, { time: job.time, picture: null, bytes: 0, used: ++clock });
    if (job.peek || !this.lastShown) {
      if (job.peek) this.options.onPeek(job.time, this.lastShown ? film : null);
      if (!this.lastShown) this.options.onFrame();
      if (!this.lastShown && this.count === 0 && ++this.missed >= COARSE) return false;
      return true;
    }
    const height = Math.round(this.options.height);
    const width = Math.max(1, Math.round((height * film.videoWidth) / film.videoHeight));
    const picture = document.createElement('canvas');
    picture.width = width;
    picture.height = height;
    const context = picture.getContext('2d', { alpha: false });
    if (!context) return false;
    context.imageSmoothingQuality = 'high';
    try {
      context.drawImage(film, 0, 0, width, height);
    } catch {
      return false;
    }
    if (!this.inPage && this.count === 0 && context.getImageData?.(0, 0, 1, 1).data[3] === 0) {
      this.inPage = true;
      this.letGo();
      const again = await this.open();
      return again !== null && !this.closed && this.read(again, job);
    }
    keep(this.options.key, { time: job.time, picture, bytes: width * height * 4, used: ++clock });
    this.options.onFrame();
    return true;
  }

  /** Whether the seek that landed shows `time`, not what was there before or the last picture of half a file. */
  private async shows(film: HTMLVideoElement, time: number, seen: { at: number | null }): Promise<boolean> {
    const there = () => showsItsMoment(film) && Math.abs(film.currentTime - time) <= 0.5;
    if (!there()) return false;
    if (typeof film.requestVideoFrameCallback !== 'function' || document.hidden) return true;
    for (let i = 0; i < 25 && !this.closed; i++) {
      if (seen.at !== null && Math.abs(seen.at - time) < 1) return true;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    // Past half a file it can say so only now.
    return there() && (seen.at !== null || !this.says);
  }

  /** One frame's length, from a few frames played unseen, so an arrow key moves by exactly one. */
  private async measure(film: HTMLVideoElement): Promise<void> {
    if (typeof film.requestVideoFrameCallback !== 'function') return;
    const times: number[] = [];
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 600);
      const see = (_now: number, meta: { mediaTime: number }) => {
        times.push(meta.mediaTime);
        if (times.length < 8 && !this.closed) film.requestVideoFrameCallback(see);
        else {
          clearTimeout(timer);
          resolve();
        }
      };
      film.requestVideoFrameCallback(see);
      film.play().catch(() => {});
    });
    film.pause();
    const gaps = times.slice(1).map((time, i) => time - times[i]!).filter((gap) => gap > 0.004 && gap < 0.5).sort((a, b) => a - b);
    frameLengths.set(this.options.key, gaps[gaps.length >> 1] ?? 1 / 30);
  }
}
