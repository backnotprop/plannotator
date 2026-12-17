import type { InboxCodexAccountsRead, InboxMachineCodexAccountsRead } from '@plannotator/core/inbox-types';
import { get, pageServerSession, post } from '../api';
import { readJson } from '../apiError';
import { inboxUrl } from '../inboxUrl';

/** The agents whose accounts can be added. */
export type AccountTool = 'claude' | 'codex';

/** Add account's sign-in, as `POST`/`GET /api/inbox/accounts[/<machine>]/<tool>[/<id>]` answer it. A linked machine adds its read's words. */
export type InboxAccountSignIn =
  /** `code`: the page at `url` shows a code to pass on (absent from an older Inbox: it always did); false, it hands the sign-in back by itself. `userCode`: typed on that page instead (Codex). */
  | { id?: string; state: 'signing_in'; url: string | null; code?: boolean; userCode?: string }
  | { id?: string; state: 'done' }
  | { id?: string; state: 'duplicate'; sameAs: number }
  | { id?: string; state: 'failed' | 'not_found' | 'needs_update' | 'offline' | 'unreachable' };
export type InboxAccountRemove = { state: 'removed' | 'not_found' | 'failed' | 'needs_update' | 'offline' | 'unreachable' };

const url = (tool: AccountTool, machine: string | null, id?: string, tail = '') =>
  inboxUrl(`/accounts${machine ? `/${encodeURIComponent(machine)}` : ''}/${tool}${id ? `/${encodeURIComponent(id)}${tail}` : ''}`);

/** Add and Remove (experimental.accounts, packages/server/inbox-claude-accounts.ts and inbox-codex-accounts.ts), here or on a linked machine (`machine`). */
export const addedAccounts = {
  add: (tool: AccountTool, name: string, machine: string | null) => post<InboxAccountSignIn>(url(tool, machine), { name }),
  status: (tool: AccountTool, id: string, machine: string | null) => get<InboxAccountSignIn>(url(tool, machine, id)),
  /** Claude's only: Codex's page takes a code, and never gives one. */
  code: (id: string, code: string, machine: string | null) => post<{ ok?: boolean; state?: string }>(url('claude', machine, id, '/code'), { code }),
  /** Cancels a sign-in, or removes an account. A DELETE that carries the page's server session, as `post` does. */
  remove: async (tool: AccountTool, id: string, machine: string | null) => {
    const session = pageServerSession();
    const response = await fetch(url(tool, machine, id), { method: 'DELETE', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(session ? { serverSession: session } : {}) });
    return readJson<InboxAccountRemove>(response);
  },
};

/** Codex's accounts: this computer's (Main alone while the switch is off), or a linked machine's. */
export const readCodexAccounts = () => get<InboxCodexAccountsRead>(inboxUrl('/accounts/codex'));
export const readMachineCodexAccounts = (machine: string) => get<InboxMachineCodexAccountsRead>(inboxUrl(`/accounts/${encodeURIComponent(machine)}/codex`));
