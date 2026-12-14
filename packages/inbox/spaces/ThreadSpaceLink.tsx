/**
 * "Open space" in a thread's top bar (Paper, "Inbox · Open item · Plan waiting to start"), beside the canvas's pen: shown
 * while the switch is on and the thread links to a space (its newest, `GET /api/inbox/spaces?thread_id=`, asked of the
 * computer that keeps the thread, this one's or a linked one's). The thread only links; the space keeps its own
 * conversation. A new space made from a thread here shows the link at once (`event: spaces`, seq 1); one read at a time
 * per thread, plus at most one more. The press reads the space first, so the thread stays until the space draws.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { Route } from '../app/route';
import { Icon } from '../icons';
import { onSpacesHeard } from './spaceEvents';
import { openSpace } from './SpacesRoute';
import { spacesApi } from './spacesApi';
import { spacesOnOf } from './spacesOn';

const linked = new Map<string, string | null>();
const running = new Map<string, Promise<void>>();
const again = new Set<string>();

function readLink(threadId: string, drew: () => void): Promise<void> {
  const held = running.get(threadId);
  if (held) {
    again.add(threadId);
    return held;
  }
  const run = spacesApi
    .ofThread(threadId)
    .then(
      (rows) => {
        if (linked.get(threadId) === (rows[0]?.id ?? null)) return;
        linked.set(threadId, rows[0]?.id ?? null);
        drew();
      },
      () => {},
    )
    .finally(() => {
      running.delete(threadId);
      if (again.delete(threadId)) void readLink(threadId, drew);
    });
  running.set(threadId, run);
  return run;
}

/** The thread's canvas header, with Open space beside it when the thread links to a space. */
export function useThreadSpace<T extends { header: ReactNode }>(canvas: T, threadId: string | null, settings: Parameters<typeof spacesOnOf>[0], leave: (to: Route) => void): T & { headerKey: string } {
  const on = spacesOnOf(settings);
  const [, drew] = useState(0);
  useEffect(() => {
    if (!on || !threadId) return;
    let live = true;
    const read = () => readLink(threadId, () => live && drew((n) => n + 1));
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
  if (!spaceId) return { ...canvas, headerKey: '' };
  const link = (
    <button type="button" className="ib-spc-open" onClick={() => void openSpace(spaceId, () => leave({ page: 'spaces', project: null, thread: null, space: spaceId }))} data-open-space="">
      Open space
      <Icon name="arrowUpRight" />
    </button>
  );
  return { ...canvas, header: canvas.header ? <>{canvas.header}{link}</> : link, headerKey: 'space' };
}
