import { isAgentAuthor } from '@plannotator/core/inbox-types';
import { createContext, useContext } from 'react';
import type { InboxListRow, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { questionParts } from '../../shared/inbox/coordinator-pass-up';
import { Icon } from '../icons';
import { markThreadRefs, threadRefOfHref } from '../threadRefs/text';
import type { WorkerTarget } from './CoordinatorScreen';

export type Source = WorkerTarget & { name: string };

export function SourceLink({ source, open }: { source: Source; open: () => void }) {
  const href = '#thread=' + source.id + (source.messageId ? '&msg=' + source.messageId : '');
  return <a className="ib-review-thread" href={href} data-local-link="" dir="auto" onClick={event => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey || event.button !== 0) return;
    event.preventDefault();
    open();
  }}>{source.name} <Icon name="external" size={13} /></a>;
}

interface Host {
  coordinator: InboxCoordinator;
  rows: ReadonlyMap<string, InboxListRow>;
  open: (target: WorkerTarget) => void;
}
export const ChatSources = createContext<Host | null>(null);

/** A question reworded with For: or linked afterwards belongs to the original worker.
 * A single explicit worker link can also identify a new question. Never guess between workers. */
export function questionSource(host: Pick<Host, 'coordinator' | 'rows'>, question: InboxQuestion, body: string): Source | null {
  const { coordinator, rows } = host;
  const stand = question.stand_in;
  if (stand) {
    const entry = coordinator.managed.find(m => m.thread_id === stand.thread_id);
    const original = questionParts(stand.question);
    const row = rows.get(stand.thread_id);
    return { id: stand.thread_id, messageId: original?.message, questionKey: original?.key,
      name: row?.thread_name || entry?.passed_up?.find(p => p.id === stand.question)?.now?.thread_name || row?.subject || 'Original thread' };
  }
  if (!body.includes('#thread=')) return null;
  const text = markThreadRefs(body, window.location.origin);
  let source: Source | null = null;
  for (const match of text.matchAll(/\[thread\]\((#thread=[^)]+)\)/g)) {
    const ref = threadRefOfHref(match[1]!);
    if (!ref || ref.kind === 'id' || !coordinator.managed.some(m => m.thread_id === ref.id && !m.released_at)) continue;
    if (source && source.id !== ref.id) return null;
    const row = rows.get(ref.id);
    source = { id: ref.id, name: row?.thread_name || row?.subject || ref.said || 'Original thread', messageId: ref.msg ?? undefined };
  }
  return source;
}

export function ChatQuestionSource({ message, question }: { message: InboxMessageWire; question: InboxQuestion }) {
  const host = useContext(ChatSources);
  if (!host || message.thread_id !== host.coordinator.thread_id || !isAgentAuthor(message.author)) return null;
  const source = questionSource(host, question, message.body);
  // Chat already draws explicit links in the message. Review shows only its plain excerpt.
  if (source && (!question.stand_in || message.body.includes('#thread=' + source.id))) return null;
  const target = source ?? { id: message.thread_id, messageId: message.id, name: host.coordinator.name || 'Coordinator chat' };
  return <SourceLink source={target} open={() => host.open(target)} />;
}
