const waiting = new WeakMap<HTMLMediaElement, number>();
const stretches = new WeakMap<HTMLMediaElement, () => void>();

/** Where the film is going: the moment asked for last, before the seek to it has begun. */
export function filmTime(film: HTMLMediaElement): number {
  return waiting.get(film) ?? film.currentTime;
}

/**
 * Seek, one at a time: a moment asked for while the film is still seeking waits for that seek, and only the newest
 * waits, so a drag shows a frame per seek instead of restarting one over and over.
 */
export function seekFilm(film: HTMLMediaElement, time: number): void {
  if (film.seeking) {
    if (!waiting.has(film)) {
      film.addEventListener(
        'seeked',
        () => {
          const next = waiting.get(film);
          waiting.delete(film);
          if (next !== undefined) seekFilm(film, next);
        },
        { once: true },
      );
    }
    waiting.set(film, time);
    return;
  }
  // `seeking` can end before its `seeked` is heard: an older moment still waiting for that must not come after this one.
  waiting.delete(film);
  try {
    film.currentTime = time;
  } catch {
    // Not seekable yet: its metadata is still loading.
  }
}

/** Whether the film can show where it stands: half a file answers a moment past its end with its last picture, and has "ended". */
export const showsItsMoment = (film: HTMLMediaElement): boolean => !(film.ended && film.currentTime < film.duration - 0.5);

export function togglePlay(film: HTMLMediaElement): void {
  if (film.paused) void film.play().catch(() => {});
  else film.pause();
}

/** Play from `start` and pause at `end`. A pause or a seek out of the stretch hands the film back. */
export function playStretch(film: HTMLMediaElement, start: number, end: number): void {
  stretches.get(film)?.();
  seekFilm(film, start);
  let frame = 0;
  const stop = () => {
    cancelAnimationFrame(frame);
    film.removeEventListener('timeupdate', check);
    film.removeEventListener('pause', stop);
    if (stretches.get(film) === stop) stretches.delete(film);
  };
  const check = () => {
    if (film.seeking || waiting.has(film)) return;
    const now = film.currentTime;
    if (now < start - 0.25 || now > end + 1) stop();
    else if (now >= end) {
      stop();
      film.pause();
    }
  };
  const tick = () => {
    check();
    if (stretches.get(film) === stop) frame = requestAnimationFrame(tick);
  };
  stretches.set(film, stop);
  film.addEventListener('timeupdate', check);
  void Promise.resolve(film.play())
    .then(() => {
      if (stretches.get(film) !== stop) return;
      film.addEventListener('pause', stop);
      frame = requestAnimationFrame(tick);
    })
    .catch(stop);
}
