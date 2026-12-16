/**
 * What the thread's machine can start for the reply box's start row (thread/replyStart.ts): its launch block, New
 * message's read (`GET /api/inbox/sessions`'s `launch`), read while `active` (the session asked has ended) and every
 * 30 s after, never while the tab is hidden. A linked machine's comes through the forward; one that is away gives its
 * last read (New message keeps it), so a Send to it waits in the outbox. Undefined: not read, or starting agents is off.
 * `trust`: the agent and project a new session would start with ("Start a new one"), read as New message reads the
 * folder To names (Trust and start's facts, that folder's default model).
 */
import { useEffect, useState } from 'react';
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import { inboxApi, type ComposeTrustPick, type MachineView } from '../api';
import { machineLaunchesKept } from '../compose/useMachineLaunches';

const REFRESH_MS = 30_000;

/** The block and that machine's home (null: not read, or kept from before). */
export function useReplyLaunchRead(active: boolean, machine: MachineView | null, trust: ComposeTrustPick | null = null): { block: InboxComposeLaunch | undefined; home: string | null } {
  const [read, setRead] = useState<{ key: string; block: InboxComposeLaunch | undefined; home: string | null } | null>(null);
  const key = `${machine?.id ?? ''}\u0000${trust ? `${trust.agent}\u0000${trust.project}` : ''}`;
  const away = !!machine && machine.state !== 'online';
  useEffect(() => {
    if (!active) return;
    if (away) {
      setRead({ key, block: machineLaunchesKept().get(machine?.id ?? '')?.launch, home: null });
      return;
    }
    let live = true;
    const load = () => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      inboxApi.composeSessions(null, trust, machine ? machine.id : null).then(
        (model) => live && setRead({ key, block: model.launch, home: model.home ?? null }),
        () => {},
      );
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => {
      live = false;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, key, away]);
  // A new trust pick keeps the last block shown until its own read lands (the row does not blink away).
  return active && read && read.key.split('\u0000')[0] === key.split('\u0000')[0] ? { block: read.block, home: read.home } : { block: undefined, home: null };
}

export function useReplyLaunchBlock(active: boolean, machine: MachineView | null): InboxComposeLaunch | undefined {
  return useReplyLaunchRead(active, machine).block;
}
