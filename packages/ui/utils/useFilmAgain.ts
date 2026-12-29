import { useEffect, useRef, useState, type RefObject } from 'react';
import { filmTime, seekFilm } from '../components/video-timeline/film';
import { onMediaBack } from './mediaBack';

/** `progress` and `waiting` too: WebKit can go a second without a `timeupdate` while a film plays as it arrives. */
const HEARD = ['timeupdate', 'seeking', 'progress', 'waiting', 'pause', 'ratechange'] as const;

/**
 * A film or a recording that failed loads again once each time its server is back (`onMediaBack`), at the moment and
 * speed it had, and waits there paused. The element stays on the page meanwhile, and takes `src` and `onError`
 * (whether it failed: one still loading as the server came back loads again instead).
 */
export function useFilmAgain(ref: RefObject<HTMLMediaElement | null>, src: string, on = true): { src: string; failed: boolean; onError: () => boolean } {
  const [load, setLoad] = useState({ src, tries: 0, failed: false });
  const now = load.src === src ? load : { src, tries: 0, failed: false };
  const live = useRef(now);
  live.current = now;
  const kept = useRef({ at: 0, rate: 1, backs: 0, began: 0, returning: false });
  const again = () => {
    kept.current.began = kept.current.backs;
    kept.current.returning = kept.current.at > 0;
    setLoad({ src, tries: live.current.tries + 1, failed: false });
  };
  useEffect(() => {
    const film = ref.current;
    if (!on || !film) return undefined;
    const here = (kept.current = { at: 0, rate: film.playbackRate, backs: 0, began: 0, returning: false });
    // Not after an error: WebKit's film stands at 0 then.
    const hear = () => {
      if (film.error || film.readyState < 1 || here.returning) return;
      here.at = filmTime(film);
      here.rate = film.playbackRate;
    };
    const seeked = () => {
      if (here.returning && !film.seeking) here.returning = false;
      hear();
    };
    const loaded = () => {
      if (live.current.tries === 0) return;
      film.playbackRate = here.rate;
      if (here.returning) seekFilm(film, Math.min(here.at, film.duration || here.at));
    };
    for (const type of HEARD) film.addEventListener(type, hear);
    film.addEventListener('seeked', seeked);
    film.addEventListener('loadedmetadata', loaded);
    const deaf = onMediaBack(src, () => {
      here.backs += 1;
      if (live.current.failed) again();
    });
    return () => {
      deaf();
      for (const type of HEARD) film.removeEventListener(type, hear);
      film.removeEventListener('seeked', seeked);
      film.removeEventListener('loadedmetadata', loaded);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [src, on]);
  const [path, hash] = src.split('#', 2) as [string, string?];
  return {
    src: now.tries === 0 ? src : `${path}${path.includes('?') ? '&' : '?'}again=${now.tries}${hash === undefined ? '' : `#${hash}`}`,
    failed: now.failed,
    onError: () => {
      if (on && kept.current.began !== kept.current.backs) {
        again();
        return false;
      }
      setLoad({ ...live.current, failed: true });
      return true;
    },
  };
}
