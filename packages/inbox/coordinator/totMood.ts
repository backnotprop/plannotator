import type { InboxAgent } from '@plannotator/core/inbox-types';

export type TotMood = 'idle' | 'working' | 'ask' | 'done';

/** "waiting" alone includes unread messages. An actual question or permission outranks a busy runner. */
export function totMood(agent: InboxAgent | null, turn?: 'working' | 'done', { prompt = false, open = false }: { prompt?: boolean; open?: boolean } = {}): TotMood {
  const status = agent?.rex_mark ?? agent?.rex_status ?? agent?.status_mark;
  const run = agent?.launch?.run;
  const here = status?.state === 'blocked' && 'where' in status && status.where === 'inbox';
  const held = status?.state === 'blocked' && !here;
  if (prompt || run === 'waiting_answer' || (run === 'waiting_terminal' && status?.kind !== 'auth') || (held && status?.kind !== 'auth')) return 'ask';
  const stopped = status?.state === 'error' || held || agent?.state === 'ended' || agent?.launch?.turn_error ||
    (run && run !== 'working' && run !== 'starting' && run !== 'cloning');
  if (!stopped && (turn === 'working' || run || status?.state === 'working' || agent?.state === 'working')) return 'working';
  if (open || here) return 'ask';
  if (stopped) return 'idle';
  return status?.state === 'done' || turn === 'done' ? 'done' : 'idle';
}
