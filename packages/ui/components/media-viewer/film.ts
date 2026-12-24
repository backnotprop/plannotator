/** What the viewer loads with its first film. */
import { frameAt, seekFilm } from '../video-timeline';

export { frameAt, momentOf } from '../video-timeline';
export { FilmStage } from './FilmStage';

/** The frame a stretch ends on. The film goes back to the stretch's start, where the comment stands. */
export async function lastFrame(film: HTMLVideoElement, end: number, start: number): Promise<Blob | null> {
  const frame = await frameAt(film, end, 4000);
  seekFilm(film, start);
  return frame;
}
