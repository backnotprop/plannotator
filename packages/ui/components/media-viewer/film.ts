/** What the viewer loads with its first film. */
import { frameApart, frameAt } from '../video-timeline';

export { frameApart, heldFrame, momentOf } from '../video-timeline';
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

/** The film's frame at `time`, once it has come far enough to go there. The person played or left it first: read apart. */
export async function frameOf(film: HTMLVideoElement, src: string, time: number): Promise<Blob | null> {
  await lengthOf(film);
  const played = new Promise<null>((resolve) => film.addEventListener('play', () => resolve(null), { once: true }));
  return (await Promise.race([frameAt(film, time, 4000), played])) ?? frameApart(src, time);
}
