/**
 * The page's one Reload that saves first: the stale page notice's ("Inbox updated to X · Reload", stalePage.ts) and
 * the "Reconnecting…" line's (components/ReconnectingLine.tsx). What the person wrote is saved first
 * (stalePage.ts `reloadOntoInbox`, `flushBeforeReload`), then the page reloads. Anything not saved stops it, said in a
 * toast that offers to reload anyway. Never a reload by itself: the person presses it.
 *
 * One press at a time: a press while the saves run does nothing (`reloading`, which both buttons show).
 */
import { useRef, useState } from 'react';
import type { InboxToastModel } from '../components/Toast';
import { reloadOntoInbox } from '../stalePage';
import { leaveOnPurpose } from '../unsent';
import { STALE_NOT_SAVED_MS } from './constants';

export interface PageReloadDeps {
  /** Save, then reload: true when the page reloads (stalePage.ts). */
  reloadOntoInbox: () => Promise<boolean>;
  /** "Reload anyway": the page goes as it is. */
  reloadNow: () => void;
}

const pageDeps: PageReloadDeps = {
  reloadOntoInbox: () => reloadOntoInbox(),
  reloadNow: () => window.location.reload(),
};

export function usePageReload(showToast: (toast: Omit<InboxToastModel, 'id'>, ms?: number) => void, deps: PageReloadDeps = pageDeps) {
  const [reloading, setReloading] = useState(false);
  // Two presses in one turn both read `reloading` as false: the ref holds the first.
  const busy = useRef(false);
  const reload = async () => {
    if (busy.current) return;
    busy.current = true;
    setReloading(true);
    // Saves first (the running Inbox's session for them only, when it restarted under this page), then reloads.
    if (await deps.reloadOntoInbox()) return;
    busy.current = false;
    setReloading(false);
    showToast(
      {
        icon: 'warn',
        lead: 'Not reloaded: something you wrote is not saved yet.',
        wrap: true,
        action: {
          label: 'Reload anyway',
          onPress: () => {
            leaveOnPurpose();
            deps.reloadNow();
          },
        },
      },
      STALE_NOT_SAVED_MS,
    );
  };
  return { reloading, reload };
}
