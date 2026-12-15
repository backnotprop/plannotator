// The window's last Codex, OpenCode and Antigravity usage answers, a linked machine's too. Only the Accounts overview asks for them, on its timing
// (useOverview.tsx); Settings → Agents and the Accounts page show what it last heard and never read for themselves.
import { useSyncExternalStore } from 'react';
import type { InboxAntigravityUsage, InboxCodexAccount, InboxMachineAntigravityUsage, InboxMachineCodexAccountsRead, InboxMachineOpenCodeUsage, InboxOpenCodeUsage } from '@plannotator/core/inbox-types';
import { get, inboxApi } from './api';
import { readOpenCodeUsage } from './codexAccount';
import { inboxUrl } from './inboxUrl';
import type { LinkedUsage, Timed } from './accountsOverview';

export interface UsageReads {
  codex: Timed<InboxCodexAccount> | null;
  opencode: Timed<InboxOpenCodeUsage> | null;
  antigravity: Timed<InboxAntigravityUsage> | null;
  /** The linked machines' own, in the machines' order. */
  linked: LinkedUsage[];
}

const NONE: UsageReads = { codex: null, opencode: null, antigravity: null, linked: [] };
let kept: UsageReads = NONE;
const listeners = new Set<() => void>();

function keep(change: Partial<UsageReads>) {
  kept = { ...kept, ...change };
  for (const listener of listeners) listener();
}

const readAntigravity = (machine?: string) => get<{ usage: InboxMachineAntigravityUsage }>(inboxUrl(`/accounts${machine ? `/${encodeURIComponent(machine)}` : ''}/antigravity`));
const readMachineOpenCode = (machine: string) => get<{ usage: InboxMachineOpenCodeUsage }>(inboxUrl(`/accounts/${encodeURIComponent(machine)}/opencode`));

const readMachineCodex = (machine: string) => get<InboxMachineCodexAccountsRead>(inboxUrl(`/accounts/${encodeURIComponent(machine)}/codex`));

/** What a machine's answer changes: nothing while it is away, and no usage when it is too old to ask. */
function answerOf<T extends { state: string }>(answer: T | { state: 'offline' | 'needs_update' | 'unreachable' } | undefined): Timed<T> | null | undefined {
  if (!answer || answer.state === 'offline' || answer.state === 'unreachable') return undefined;
  return answer.state === 'needs_update' ? null : { read: answer as T, at: Date.now() };
}

/** Every read at once; a failed one keeps what was heard before. */
export function readUsage(): Promise<void> {
  const codex = inboxApi
    .codexAccount()
    .then((answer) => keep({ codex: { read: answer.account, at: Date.now() } }))
    .catch(() => {});
  const opencode = readOpenCodeUsage()
    .then((answer) => keep({ opencode: { read: answer.usage, at: Date.now() } }))
    .catch(() => {});
  const antigravity = readAntigravity()
    .then((answer) => answer.usage && keep({ antigravity: { read: answer.usage as InboxAntigravityUsage, at: Date.now() } }))
    .catch(() => {});
  return Promise.all([codex, opencode, antigravity]).then(() => {});
}

const set = (id: string, change: Partial<LinkedUsage>) => keep({ linked: kept.linked.map((machine) => (machine.id === id ? { ...machine, ...change } : machine)) });

/** Codex's account as a reset left it, here or on a linked machine: the bars show it at once, with no read of their own. */
export function setCodexAccount(machine: string | null, read: InboxCodexAccount): void {
  const codex = { read, at: Date.now() };
  if (machine) set(machine, { codex });
  else keep({ codex });
}

/** Each linked machine's, as it answers. One away keeps what it said last; one no longer linked, or too old to ask, has none. */
export async function readLinkedUsage(machines: readonly { id: string; name: string }[]): Promise<void> {
  const held = (id: string) => kept.linked.find((machine) => machine.id === id);
  keep({ linked: machines.map(({ id, name }) => ({ id, name, codex: held(id)?.codex ?? null, antigravity: held(id)?.antigravity ?? null, opencode: held(id)?.opencode ?? null })) });
  await Promise.all(
    machines.flatMap(({ id }) => [
      readAntigravity(id).then(({ usage }) => {
        const antigravity = answerOf<InboxAntigravityUsage>(usage);
        if (antigravity !== undefined) set(id, { antigravity });
      }, () => {}),
      readMachineCodex(id).then((answer) => {
        const main = answer.state === 'accounts' ? answer.accounts[0]?.account : null;
        if (answer.state === 'accounts') set(id, { codex: main ? { read: main, at: Date.now() } : null });
        else if (answer.state === 'needs_update') set(id, { codex: null });
      }, () => {}),
      readMachineOpenCode(id).then(({ usage }) => {
        const opencode = answerOf<InboxOpenCodeUsage>(usage);
        if (opencode !== undefined) set(id, { opencode });
      }, () => {}),
    ]),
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
