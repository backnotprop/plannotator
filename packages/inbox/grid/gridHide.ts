/**
 * Grid's Hide and Unhide in the window (the owner, 2026-11-29: "the ability to hide a row from the grid so that it
 * never shows up"). The choice is kept with the thread on its own computer (`POST grid/hidden`, server
 * inbox-grid-hidden.ts), reached as a look is (gridSeen.ts): this Inbox's threads here, a linked computer's through the
 * forward (held in its outbox while it sleeps), a phone's through the door, so a hide anywhere hides it everywhere.
 *
 * The line goes at the press: what was asked is held here until the list's rows say the same (`grid_hidden`), and a
 * write that is refused puts the line back. Only Grid's page calls this, so nothing of it runs while Grid is off.
 */
import { useCallback, useEffect, useState } from 'react';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';

export type GridHideSend = (machine: string | null, body: { thread: string; hidden: boolean; at: number }) => Promise<unknown>;
const sendHide: GridHideSend = (machine, body) => post(inboxUrl('/grid/hidden', undefined, machine), body);

export function useGridHidden(
  rows: readonly InboxListRow[] | null,
  clockOf: (machine: string | null) => number,
  send: GridHideSend = sendHide,
): { hiddenOf: (row: InboxListRow) => boolean; setHidden: (thread: string, machine: string | null, hidden: boolean) => void } {
  const [asked, setAsked] = useState<ReadonlyMap<string, boolean>>(() => new Map());

  // What the rows now say is no longer held here.
  useEffect(() => {
    if (!rows || asked.size === 0) return;
    const byId = new Map(rows.map((row) => [row.thread_id, row]));
    const settled = [...asked].filter(([thread, hidden]) => (byId.get(thread)?.grid_hidden === true) === hidden);
    if (settled.length > 0) setAsked((was) => new Map([...was].filter(([thread]) => !settled.some(([done]) => done === thread))));
  }, [rows, asked]);

  const hiddenOf = useCallback((row: InboxListRow) => asked.get(row.thread_id) ?? row.grid_hidden === true, [asked]);

  const setHidden = useCallback(
    (thread: string, machine: string | null, hidden: boolean) => {
      setAsked((was) => new Map(was).set(thread, hidden));
      void send(machine, { thread, hidden, at: Date.now() + clockOf(machine) }).catch(() => {
        setAsked((was) => {
          if (was.get(thread) !== hidden) return was;
          const next = new Map(was);
          next.delete(thread);
          return next;
        });
      });
    },
    [send, clockOf],
  );
  return { hiddenOf, setHidden };
}
