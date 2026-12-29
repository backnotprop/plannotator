/**
 * The place of a film a message plays, right from its first frame: the size this browser saw it at, else the one its
 * record or its message has (`film_sizes`), else a 16:9 frame. It never changes while the film is on screen (the film is fitted inside it), so nothing
 * under it moves when the film's own size arrives; that size is kept, and the next look opens at it.
 * inbox.css draws the box as a picture's (`--ib-nw`, `--ib-nh`, `data-ib-fit`).
 */
import type { InboxFilmSize, InboxInlineImage } from '@plannotator/core/inbox-types';

type Size = [width: number, height: number];
type FilmRecord = Pick<InboxInlineImage, 'sent_sha256' | 'width' | 'height'>;

const STORE = 'plannotator-inbox-film-sizes';
const KEPT = 200;
const UNKNOWN: Size = [16, 9];

let sizes: Map<string, Size> | null = null;
function seen(): Map<string, Size> {
  if (sizes) return sizes;
  sizes = new Map();
  try {
    const kept: unknown = JSON.parse(window.localStorage.getItem(STORE) ?? '[]');
    for (const [sha, size] of Array.isArray(kept) ? (kept as [string, Size][]) : []) if (size?.[0] > 0 && size[1] > 0) sizes.set(sha, size);
  } catch {
    // No storage here, or not of this shape: nothing was seen.
  }
  return sizes;
}

function remember(sha: string, size: Size): void {
  const all = seen();
  all.delete(sha);
  all.set(sha, size);
  for (const oldest of all.keys()) {
    if (all.size <= KEPT) break;
    all.delete(oldest);
  }
  try {
    window.localStorage.setItem(STORE, JSON.stringify([...all]));
  } catch {
    // Full, or none: this window's memory has it.
  }
}

/** For tests: as a window just opened. */
export const forgetFilmSizesInMemory = (): void => void (sizes = null);

const own = (film: HTMLVideoElement): Size | null => (film.videoWidth > 0 && film.videoHeight > 0 ? [film.videoWidth, film.videoHeight] : null);

interface Place {
  src: string | null;
  record: FilmRecord | null;
}
const placed = new WeakMap<HTMLVideoElement, Place>();

function keepOwnSize(film: HTMLVideoElement): void {
  const record = placed.get(film)?.record;
  const real = own(film);
  if (record && real && (record.width !== real[0] || record.height !== real[1])) remember(record.sent_sha256, real);
}

/** Before paint, on every render: a film already placed stays as it is. */
export function placeFilms(body: HTMLElement, recordOf: (src: string | null) => FilmRecord | null, sentSizeOf: (src: string | null) => InboxFilmSize | null): void {
  for (const film of body.querySelectorAll<HTMLVideoElement>('video[data-inline-media]')) {
    if (film.hidden) continue;
    const src = film.getAttribute('src');
    const record = recordOf(src);
    const before = placed.get(film);
    if (before?.src === src) {
      if (!record || record === before.record) continue;
      before.record = record;
      keepOwnSize(film);
      continue;
    }
    placed.set(film, { src, record });
    const told = record?.width && record.height ? record : sentSizeOf(src);
    const size = (record && seen().get(record.sent_sha256)) ?? own(film) ?? (told ? ([told.width!, told.height!] as Size) : null);
    const [width, height] = size ?? UNKNOWN;
    film.style.setProperty('--ib-nw', String(width));
    film.style.setProperty('--ib-nh', String(height));
    film.setAttribute('data-ib-fit', size ? '' : 'unknown');
    if (!before) film.addEventListener('loadedmetadata', () => keepOwnSize(film));
  }
}
