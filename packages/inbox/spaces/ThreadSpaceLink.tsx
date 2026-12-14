/**
 * "Open space" in a thread's top bar (Paper, "Inbox · Open item · Plan waiting to start"): shown while the switch is on
 * and the thread links to a local space (its newest, `GET /api/inbox/spaces?thread_id=`). The thread only links; the
 * space keeps its own conversation. A new space made from the thread shows the link at once (`event: spaces`, seq 1).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Icon } from '../icons';
import { onSpacesHeard } from './spaceEvents';
import { spacesApi } from './spacesApi';
import { spacesOnOf } from './spacesOn';

const linked = new Map<string, string | null>();

export function useThreadSpace(threadId: string | null, settings: Parameters<typeof spacesOnOf>[0], open: (spaceId: string) => void): ReactNode {
  const on = spacesOnOf(settings);
  const [, drew] = useState(0);
  useEffect(() => {
    if (!on || !threadId) return;
    let live = true;
    const read = () =>
      spacesApi.list(threadId).then(
        (rows) => {
          if (linked.get(threadId) === (rows[0]?.id ?? null)) return;
          linked.set(threadId, rows[0]?.id ?? null);
          if (live) drew((n) => n + 1);
        },
        () => {},
      );
    if (!linked.has(threadId)) void read();
    const off = onSpacesHeard((heard) => {
      if (heard === null || heard.seq === 1) void read();
    });
    return () => {
      live = false;
      off();
    };
  }, [threadId, on]);
  const spaceId = on && threadId ? linked.get(threadId) : null;
  if (!spaceId) return null;
  return (
    <button type="button" className="ib-spc-open" onClick={() => open(spaceId)} data-open-space="">
      Open space
      <Icon name="arrowUpRight" />
    </button>
  );
}
