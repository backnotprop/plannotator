import type { InboxLimitReset } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { inboxUrl } from '../inboxUrl';

/** The person's press on a banked Codex reset, here or on a linked computer. `seen`: how many the window showed. */
export const pressCodexReset = (seen: number, machine: string | null) => post<InboxLimitReset>(inboxUrl(`/accounts${machine ? `/${encodeURIComponent(machine)}` : ''}/codex-reset`), { seen });
