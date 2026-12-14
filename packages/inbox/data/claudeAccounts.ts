import { get, pageServerSession, post } from '../api';
import { readJson } from '../apiError';
import { inboxUrl } from '../inboxUrl';

/** Add account's sign-in, as `POST`/`GET /api/inbox/accounts[/<machine>]/claude[/<id>]` answer it. A linked machine adds its read's words. */
export type InboxClaudeSignIn =
  /** `code`: the page at `url` shows a code to pass on (absent from an older Inbox: it always did); false, it hands the sign-in back by itself. */
  | { id?: string; state: 'signing_in'; url: string | null; code?: boolean }
  | { id?: string; state: 'done' }
  | { id?: string; state: 'duplicate'; sameAs: number }
  | { id?: string; state: 'failed' | 'not_found' | 'needs_update' | 'offline' | 'unreachable' };
export type InboxClaudeRemove = { state: 'removed' | 'not_found' | 'failed' | 'needs_update' | 'offline' | 'unreachable' };

const url = (machine: string | null, id?: string, tail = '') =>
  inboxUrl(`/accounts${machine ? `/${encodeURIComponent(machine)}` : ''}/claude${id ? `/${encodeURIComponent(id)}${tail}` : ''}`);

/** Add and Remove (experimental.accounts, packages/server/inbox-claude-accounts.ts), here or on a linked machine (`machine`). */
export const claudeAccounts = {
  add: (name: string, machine: string | null) => post<InboxClaudeSignIn>(url(machine), { name }),
  status: (id: string, machine: string | null) => get<InboxClaudeSignIn>(url(machine, id)),
  code: (id: string, code: string, machine: string | null) => post<{ ok?: boolean; state?: string }>(url(machine, id, '/code'), { code }),
  /** Cancels a sign-in, or removes an account. A DELETE that carries the page's server session, as `post` does. */
  remove: async (id: string, machine: string | null) => {
    const session = pageServerSession();
    const response = await fetch(url(machine, id), { method: 'DELETE', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(session ? { serverSession: session } : {}) });
    return readJson<InboxClaudeRemove>(response);
  },
};
