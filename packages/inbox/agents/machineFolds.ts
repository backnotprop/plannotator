/**
 * A machine's agents fold under its caption in the sidebar's Agents section (the owner, 2026-12-08: "I need to be
 * able to collapse agents machines ... I have to scroll down to get to the other machine list of agents"). Which
 * machines are folded is this browser's own choice, kept as the sections' folds are (sidebarSections.ts): a cookie
 * through `storage`, so it survives a reload and a restart on another port, and a phone and the Mac decide
 * separately. It names each folded machine by its id, never its name (a rename keeps the fold), and the Cloud agents
 * group by `cloud` (the owner, 2026-12-13: cloud agents need to be collapsible as well). A machine it does not
 * name is open, so one that appears later starts open. Not a server setting, never synced.
 */
import { useState, useSyncExternalStore } from 'react';
import { storage } from '@plannotator/ui/utils/storage';

export const AGENTS_FOLDED_MACHINES_COOKIE = 'plannotator-inbox-agents-folded';
/** At most this many folded machines are kept (the last folded), so machines unlinked long ago never grow the cookie. */
const KEEP = 32;

/** The cookie's value (machine ids joined by commas) as the folded machines. */
export function parseFoldedMachines(raw: string | null): ReadonlySet<string> {
  return new Set((raw ?? '').split(',').filter((id) => id.length > 0));
}

const listeners = new Set<() => void>();
const read = () => storage.getItem(AGENTS_FOLDED_MACHINES_COOKIE) ?? '';
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Folds or opens one machine's agents in every sidebar on the page (the docked one, the peek, the phone sheet) and remembers it. */
export function setMachineFolded(machineId: string, folded: boolean): void {
  if (!machineId || machineId.includes(',')) return;
  const ids = [...parseFoldedMachines(read())].filter((id) => id !== machineId);
  if (folded) ids.push(machineId);
  const value = ids.slice(-KEEP).join(',');
  if (value) storage.setItem(AGENTS_FOLDED_MACHINES_COOKIE, value);
  else storage.removeItem(AGENTS_FOLDED_MACHINES_COOKIE);
  for (const listener of [...listeners]) listener();
}

export interface MachineFolds {
  folded: (machineId: string) => boolean;
  toggle: (machineId: string) => void;
}

/**
 * The folds for one sidebar. `remember: false` (the onboarding tour's sidebar, as its sections) ignores the cookie:
 * every machine starts open, and a fold there is the tour's own and is not kept.
 */
export function useMachineFolds(remember = true): MachineFolds {
  const raw = useSyncExternalStore(subscribe, read, () => '');
  const [local, setLocal] = useState<ReadonlySet<string>>(() => new Set());
  const folded = remember ? parseFoldedMachines(raw) : local;
  return {
    folded: (machineId) => folded.has(machineId),
    toggle: (machineId) => {
      if (remember) return setMachineFolded(machineId, !folded.has(machineId));
      setLocal((last) => {
        const next = new Set(last);
        if (next.has(machineId)) next.delete(machineId);
        else next.add(machineId);
        return next;
      });
    },
  };
}
