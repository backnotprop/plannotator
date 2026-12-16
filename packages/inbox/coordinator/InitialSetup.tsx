import { createContext, useEffect, useState, type ReactNode } from 'react';
import { DRAW_READY_CAP_MS } from '../threadDrawReady';
import { useCoordinatorComputers, type Computers } from './coordinatorComputers';
import { usePendingSetup } from './coordinatorStore';
import { CoordinatorNoticePart, prepareChat } from './coordinatorLazy';

export const SetupComputers = createContext<Computers | undefined>(undefined);

// Keep the pending welcome's existing worker read with this pane. It can run
// while the chat code arrives. Do not block opening on the machines' answers.
export function InitialSetup({ machine, children }: { machine?: string | null; children: ReactNode }) {
  const computers = useCoordinatorComputers(machine !== undefined, machine);
  return <SetupComputers.Provider value={machine === undefined ? undefined : computers}>{children}</SetupComputers.Provider>;
}

// Only the pending setup sits above the first message. Keep the ordinary
// opening indicator until the card, dock and messages can paint together.
// A late coordinator record must never take down a mounted transcript.
export function useInitialSetup(thread: string | null, shown: boolean) {
  const setup = usePendingSetup(thread);
  const id = setup?.id;
  const [settled, setSettled] = useState<string>();
  const preparing = !!id && !shown && settled !== id && !CoordinatorNoticePart.isLoaded();
  useEffect(() => {
    if (!preparing) return;
    let live = true;
    const ready = () => { if (live) setSettled(id); };
    const timer = setTimeout(ready, DRAW_READY_CAP_MS);
    void prepareChat().then(ready, ready);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [id, preparing]);
  return { preparing, machine: setup ? setup.machine ?? null : undefined };
}
