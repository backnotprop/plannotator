import { seekFilm, showsItsMoment } from './film';

/** A moment as a comment keeps it: to the millisecond. */
export const momentOf = (seconds: number): number => Math.max(0, Math.round(seconds * 1000) / 1000);

/**
 * The frame a `<video>` shows now, as a JPEG at its own size, or null (no frame decoded yet, no canvas, or a frame the
 * browser will not hand over).
 */
export function captureVideoFrame(video: HTMLVideoElement | null, quality = 0.85): Promise<Blob | null> {
  if (!video || !video.videoWidth || !video.videoHeight || !showsItsMoment(video)) return Promise.resolve(null);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const context = canvas.getContext('2d');
    if (!context) return Promise.resolve(null);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return new Promise((resolve) => {
      try {
        canvas.toBlob((blob) => resolve(blob), 'image/jpeg', quality);
      } catch {
        resolve(null);
      }
    });
  } catch {
    return Promise.resolve(null);
  }
}

/**
 * The film's frame at `time`, brought there first. Null when the seek has not landed in `wait` (a film served from
 * another computer can take a while): another moment's frame never goes as this one's.
 */
export async function frameAt(media: HTMLMediaElement | null, time: number, wait = 1000): Promise<Blob | null> {
  if (!media) return null;
  // A moment past the film's end is its end.
  const at = () => momentOf(Number.isFinite(media.duration) ? Math.min(time, media.duration) : time);
  const there = () => !media.seeking && momentOf(media.currentTime) === at();
  if (!there()) {
    await new Promise<void>((resolve) => {
      const done = () => {
        clearTimeout(timer);
        media.removeEventListener('seeked', landed);
        media.removeEventListener('error', done);
        resolve();
      };
      const landed = () => {
        if (there()) done();
      };
      const timer = setTimeout(done, wait);
      media.addEventListener('error', done);
      media.addEventListener('seeked', landed);
      seekFilm(media, time);
    });
  }
  return there() && media instanceof HTMLVideoElement ? captureVideoFrame(media) : null;
}
