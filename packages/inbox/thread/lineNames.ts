import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { hostName } from '../components/NewMessage';

/**
 * Who a restart note names (the "Steps" line, owner approval "restart-warning"): Oh My Pi by its runtime, else the agent
 * the reply is addressed to, else the agent it answers, else the thread's asker.
 */
export function restartNameOf(restart: { runtime?: string } | null, lastTo: { host: string } | null, repliedTo: InboxMessageWire | undefined, asker: string): string {
  if (restart?.runtime === 'oh-my-pi') return 'Oh My Pi';
  if (lastTo) return hostName(lastTo.host);
  return repliedTo?.author.kind === 'agent' && repliedTo.author.host ? hostName(repliedTo.author.host) : asker;
}

/**
 * Who the reply's delivery line names: the session it is addressed to (`to`), else the agent of the thread's address,
 * else the agent it answers.
 */
export function ownerLineNameOf(
  last: InboxMessageWire,
  lastTo: { host: string } | null,
  repliedTo: InboxMessageWire | undefined,
  toName: (message: InboxMessageWire, to: { host: string; session: string }) => string,
  recipientName: (message: InboxMessageWire | undefined) => string,
): string {
  if (!lastTo) return recipientName(repliedTo);
  return last.to ? toName(last, last.to) : hostName(lastTo.host);
}
