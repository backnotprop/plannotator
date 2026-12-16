import { inboxRuntimeNamed, type InboxMessageWire } from '@plannotator/core/inbox-types';
import { hostName } from '../components/NewMessage';

/**
 * The name of the agent a message is addressed to. An Oh My Pi session is host `pi` on the wire (its sessions poll as
 * Pi): the launch that started it names it Oh My Pi (#3443), and so does a message it wrote in the thread, stored under
 * "Oh My Pi" (a session started by hand). Any other host is its own name.
 */
export function addressedHostName(host: string, session: string | null | undefined, messages: readonly InboxMessageWire[]): string {
  if (host === 'pi' && session && messages.some((m) => (m.launch?.agent === 'oh-my-pi' && m.launch.session_ref === session) || (m.author.kind === 'agent' && m.author.session === session && inboxRuntimeNamed(m.author.host, m.author.name)))) return hostName('oh-my-pi');
  return hostName(host);
}

/**
 * Who a restart note names (the "Steps" line, owner approval "restart-warning"): Oh My Pi by its runtime, else the agent
 * the reply is addressed to, else the agent it answers, else the thread's asker. `nameOf`: the thread's name for a
 * session in a thread with two or more agents (thread/authorNames.tsx `sessionName`), else null.
 */
export function restartNameOf(restart: { runtime?: string } | null, lastTo: { host: string; session?: string } | null, repliedTo: InboxMessageWire | undefined, asker: string, nameOf: SessionNameOf = noName): string {
  if (restart?.runtime === 'oh-my-pi') return 'Oh My Pi';
  if (lastTo) return nameOf(lastTo.session ?? '') ?? hostName(lastTo.host);
  return repliedTo?.author.kind === 'agent' && repliedTo.author.host ? (nameOf(repliedTo.author.session ?? '') ?? hostName(repliedTo.author.host)) : asker;
}

/** The thread's name for a session (thread/authorNames.tsx `sessionName`), or null: one agent, or not of the thread. */
export type SessionNameOf = (session: string) => string | null;
const noName: SessionNameOf = () => null;

/**
 * Who the reply's delivery line names: the session it is addressed to (`to`), else the agent of the thread's address,
 * else the agent it answers.
 */
export function ownerLineNameOf(
  last: InboxMessageWire,
  lastTo: { host: string; session?: string } | null,
  repliedTo: InboxMessageWire | undefined,
  toName: (message: InboxMessageWire, to: { host: string; session: string }) => string,
  recipientName: (message: InboxMessageWire | undefined) => string,
  nameOf: SessionNameOf = noName,
): string {
  if (!lastTo) return recipientName(repliedTo);
  return last.to ? toName(last, last.to) : (nameOf(lastTo.session ?? '') ?? hostName(lastTo.host));
}
