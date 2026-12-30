/** Just inside a frame: a time on its very edge can read as the one before. */
const INSIDE = 0.001;
const LANDS_MS = 4000;

/**
 * One frame on or back, by the frames the browser says it shows (`requestVideoFrameCallback`): films with an uneven or
 * unknown rate move by a real frame at every press. Where it can't say, or says a moment the film has not reached (some
 * builds of Safari's engine), a step is `frameLength` long.
 */
export class FrameSteps {
  private shown: number | null = null;
  private heard: (() => void) | null = null;
  private waiting = 0;
  private busy = false;
  private closed = false;
  private watch = 0;
  /** The shortest gap found between two of its frames. */
  private gap: number | null = null;
  /** Its frames last unequally: each step makes sure of the one it lands on. */
  private uneven = false;

  constructor(
    private readonly film: HTMLVideoElement,
    private readonly frameLength: () => number,
    /** Whether the film is still this one's to move: not scrubbed, not playing. */
    private readonly free: () => boolean,
  ) {
    this.listen();
  }

  private listen(): void {
    if (typeof this.film.requestVideoFrameCallback !== 'function') return;
    this.watch = this.film.requestVideoFrameCallback((_now, meta) => {
      this.shown = meta.mediaTime;
      this.heard?.();
      if (!this.closed) this.listen();
    });
  }

  close(): void {
    this.closed = true;
    this.heard?.();
    this.film.cancelVideoFrameCallback?.(this.watch);
  }

  /** `held`: the key repeats, and only as fast as the film can follow. */
  press(way: 1 | -1, held: boolean): void {
    if (held && this.busy) return;
    this.waiting += way;
    if (!this.busy) void this.run();
  }

  private async run(): Promise<void> {
    this.busy = true;
    while (this.waiting !== 0 && !this.closed && this.free()) {
      const way = this.waiting > 0 ? 1 : -1;
      this.waiting -= way;
      if (this.film.seeking) await this.lands(null);
      const at = this.film.currentTime;
      const from = this.shown;
      if (from === null || from > at + 0.002) await this.byLength(way, at);
      else if (way < 0) await this.lands(Math.max(0, from - INSIDE));
      else await this.next(from, at);
    }
    this.waiting = 0;
    this.busy = false;
  }

  private async byLength(way: 1 | -1, at: number): Promise<void> {
    const frame = this.frameLength();
    await this.lands(Math.min(this.film.duration, Math.max(0, (Math.floor(at / frame + 1e-3) + way + 0.5) * frame)));
  }

  private async next(from: number, at: number): Promise<void> {
    const end = this.film.duration;
    const length = this.gap ?? this.frameLength();
    let low = Math.max(from, at);
    let high: number | null = null;
    // Past the frame shown: a longer way each time, as a still may last.
    for (let by = length * 1.25; high === null; by *= 2) {
      const to = Math.min(end, Math.max(low + length / 4, from + by));
      const seen = await this.lands(to);
      if (seen === null || !this.free()) return;
      if (seen > from + 1e-4) high = seen;
      else if (to >= end) return void (await this.lands(at));
      else low = to;
    }
    // Then back to the first one after it, unless it is known to be that.
    for (let tries = 0; tries < 20 && (this.gap === null || this.uneven || high - from > this.gap * 1.1); tries++) {
      const to: number = high - low > length * 4 ? (low + high) / 2 : high - INSIDE;
      if (to <= low) break;
      const seen = await this.lands(to);
      if (seen === null || !this.free()) return;
      if (seen > from + 1e-4) high = seen;
      else if (to < high - INSIDE) low = to;
      else break;
    }
    if (this.gap !== null && Math.abs(high - from - this.gap) > this.gap * 0.2) this.uneven = true;
    this.gap = Math.min(this.gap ?? Infinity, high - from);
    if (this.shown !== high || this.film.currentTime < high) await this.lands(Math.min(end, high + INSIDE));
  }

  /** Seek to `to` (null: the seek under way), and the frame shown there. */
  private lands(to: number | null): Promise<number | null> {
    const { film } = this;
    return new Promise((resolve) => {
      let after: ReturnType<typeof setTimeout> | undefined;
      const done = (seen: number | null) => {
        clearTimeout(timer);
        clearTimeout(after);
        film.removeEventListener('seeked', seeked);
        this.heard = null;
        resolve(this.closed ? null : seen);
      };
      let presented = false;
      const settle = () => {
        if (this.closed || (presented && !film.seeking)) done(this.shown);
      };
      // The same frame again may not be said again.
      const seeked = () => {
        settle();
        after = setTimeout(() => done(this.shown), 120);
      };
      const timer = setTimeout(() => done(null), LANDS_MS);
      this.heard = () => {
        presented = true;
        settle();
      };
      film.addEventListener('seeked', seeked);
      if (to !== null) film.currentTime = to;
    });
  }
}
