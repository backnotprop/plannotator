// The window's last Codex and OpenCode usage answers. Only the Accounts overview asks for them, on its timing
// (useOverview.tsx); Settings → Agents and the Accounts page show what it last heard and never read for themselves.
import { useSyncExternalStore } from 'react';
import type { InboxCodexAccount, InboxCodexAccountRow, InboxOpenCodeUsage } from '@plannotator/core/inbox-types';
import { readOpenCodeUsage } from './codexAccount';
import { readCodexAccounts, readMachineCodexAccounts } from './data/addedAccounts';
import type { MachineCodex, Timed } from './accountsOverview';

export interface UsageReads {
  /** Main's, on this computer. */
  codex: Timed<InboxCodexAccount> | null;
  /** Those added here; none while experimental.accounts is off. */
  codexAdded: Timed<InboxCodexAccountRow[]> | null;
  codexMachines: MachineCodex[];
  opencode: Timed<InboxOpenCodeUsage> | null;
}

const NONE: UsageReads = { codex: null, codexAdded: null, codexMachines: [], opencode: null };
let kept: UsageReads = NONE;
const listeners = new Set<() => void>();

function keep(change: Partial<UsageReads>) {
  kept = { ...kept, ...change };
  for (const listener of listeners) listener();
}

/** Both reads at once; a failed one keeps what was heard before. */
export function readUsage(): Promise<void> {
  const codex = readCodexAccounts()
    .then(({ accounts }) => {
      const main = accounts.find((row) => !row.id);
      const at = Date.now();
      keep({ ...(main ? { codex: { read: main.account, at } } : {}), codexAdded: { read: accounts.filter((row) => row.id), at } });
    })
    .catch(() => {});
  const opencode = readOpenCodeUsage()
    .then((answer) => keep({ opencode: { read: answer.usage, at: Date.now() } }))
    .catch(() => {});
  return Promise.all([codex, opencode]).then(() => {});
}

/**
 * Each linked machine's Codex accounts, as it answers. One away keeps what it said last; one no longer linked, or
 * `off`, has none.
 */
export async function readMachinesCodex(machines: readonly { id: string; name: string }[]): Promise<void> {
  const linked = new Set(machines.map((machine) => machine.id));
  if (kept.codexMachines.some((machine) => !linked.has(machine.id))) keep({ codexMachines: kept.codexMachines.filter((machine) => linked.has(machine.id)) });
  await Promise.all(
    machines.map(async ({ id, name }) => {
      const read = await readMachineCodexAccounts(id).catch(() => null);
      if (!read || read.state === 'offline' || read.state === 'unreachable') return;
      const answer = read.state === 'accounts' ? { id, name, accounts: { read: read.accounts, at: Date.now() } } : null;
      const had = kept.codexMachines.some((machine) => machine.id === id);
      if (!answer && !had) return;
      // In the machines' own order, whichever answers first.
      const held = new Map(kept.codexMachines.map((machine) => [machine.id, machine]));
      if (answer) held.set(id, answer);
      else held.delete(id);
      keep({ codexMachines: machines.flatMap((machine) => held.get(machine.id) ?? []) });
    }),
  );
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
