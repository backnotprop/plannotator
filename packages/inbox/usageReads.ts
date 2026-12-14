// The window's last Codex and OpenCode usage answers. Only the Accounts overview asks for them, on its timing
// (useOverview.tsx); Settings → Agents and the Accounts page show what it last heard and never read for themselves.
import { useSyncExternalStore } from 'react';
import type { InboxCodexAccount, InboxOpenCodeUsage } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { readOpenCodeUsage } from './codexAccount';
import type { Timed } from './accountsOverview';

export interface UsageReads {
  codex: Timed<InboxCodexAccount> | null;
  opencode: Timed<InboxOpenCodeUsage> | null;
}

const NONE: UsageReads = { codex: null, opencode: null };
let kept: UsageReads = NONE;
const listeners = new Set<() => void>();

function keep(change: Partial<UsageReads>) {
  kept = { ...kept, ...change };
  for (const listener of listeners) listener();
}

/** Both reads at once; a failed one keeps what was heard before. */
export function readUsage(): Promise<void> {
  const codex = inboxApi
    .codexAccount()
    .then((answer) => keep({ codex: { read: answer.account, at: Date.now() } }))
    .catch(() => {});
  const opencode = readOpenCodeUsage()
    .then((answer) => keep({ opencode: { read: answer.usage, at: Date.now() } }))
    .catch(() => {});
  return Promise.all([codex, opencode]).then(() => {});
}

export function useUsageReads(): UsageReads {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => kept,
  );
}

/** Tests only: a window that has heard nothing yet. */
export function forgetUsageReads(): void {
  keep(NONE);
}
