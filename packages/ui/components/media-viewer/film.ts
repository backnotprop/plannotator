/** What the viewer loads with its first film. */
import { frameAt, seekFilm } from '../video-timeline';

export { momentOf } from '../video-timeline';
export { FilmStage } from './FilmStage';

/** How long the film is, once it says so (one that cannot say: no end). */
export async function lengthOf(film: HTMLVideoElement): Promise<number> {
  if (film.readyState < 1 && !film.error) {
    await new Promise<void>((resolve) => {
      for (const type of ['loadedmetadata', 'error', 'emptied']) film.addEventListener(type, () => resolve(), { once: true });
    });
  }
  return Number.isFinite(film.duration) ? film.duration : Infinity;
}

/** The film's frame at `time`, once it has come far enough to go there. */
export async function frameOf(film: HTMLVideoElement, time: number): Promise<Blob | null> {
  await lengthOf(film);
  return frameAt(film, time, 4000);
}

/** The frame a stretch ends on. The film goes back to the stretch's start, where the comment stands. */
export async function lastFrame(film: HTMLVideoElement, end: number, start: number): Promise<Blob | null> {
  const frame = await frameAt(film, end, 4000);
  seekFilm(film, start);
  return frame;
}
