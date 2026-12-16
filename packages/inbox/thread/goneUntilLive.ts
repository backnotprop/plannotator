import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { LiveSessionsModel } from '../api';

type Gone = ReadonlyMap<string, string | null>;

/**
 * The sessions a Send was refused for as not live any more (`session_not_live`), by id with their host: the reply
 * pill shows them ended. Only until a newer read of the live sessions lists one again: the server says it is back,
 * and that answer wins, with no reload. The read held when the refusal came does not count (it is older).
 */
export function useGoneUntilLive(live: LiveSessionsModel | null): [Gone, (next: Gone | ((current: Gone) => Gone)) => void] {
  const [gone, setGone] = useState<ReadonlyMap<string, { host: string | null; seen: LiveSessionsModel | null }>>(() => new Map());
  const liveNow = useRef(live);
  liveNow.current = live;
  const set = useCallback((next: Gone | ((current: Gone) => Gone)) => {
    setGone((current) => {
      const plain = new Map([...current].map(([session, entry]) => [session, entry.host]));
      const out = typeof next === 'function' ? next(plain) : next;
      return new Map([...out].map(([session, host]) => [session, current.get(session) ?? { host, seen: liveNow.current }]));
    });
  }, []);
  useEffect(() => {
    const back = (session: string, seen: LiveSessionsModel | null) => !!live && live !== seen && live.sessions.some((s) => s.session === session);
    setGone((current) => ([...current].some(([session, entry]) => back(session, entry.seen)) ? new Map([...current].filter(([session, entry]) => !back(session, entry.seen))) : current));
  }, [live]);
  const shown = useMemo<Gone>(() => new Map([...gone].map(([session, entry]) => [session, entry.host])), [gone]);
  return [shown, set];
}
