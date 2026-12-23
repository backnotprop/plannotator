/**
 * The thread's message rail shown or hidden (config.json `inboxThreadTicks`, `POST /api/inbox/settings`
 * `{ thread_ticks: { on } }`). The answer is what the Inbox kept; every other window hears it from
 * `event: capabilities` (capabilities.ts). The window side is thread/tickRailPref.ts.
 */
import { post } from '../../api';
import { inboxUrl } from '../../inboxUrl';

export async function saveThreadTicks(on: boolean): Promise<boolean> {
  const saved = await post<{ thread_ticks?: { on?: unknown } }>(inboxUrl('/settings'), { thread_ticks: { on } });
  return typeof saved.thread_ticks?.on === 'boolean' ? saved.thread_ticks.on : on;
}
