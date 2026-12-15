import { useCallback, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { OutboxView } from '@plannotator/core/inbox-wire-models';
import type { SentAnswerGroup } from '../../sentReply';
import { useInboxQueryClient } from '../client';
import { inboxKeys } from '../keys';

export interface SendDrawn {
  key: string;
  words: string;
  message: InboxMessageWire;
  answers: SentAnswerGroup[];
  held?: OutboxView;
  /** The reply's own id, once the Inbox answered the Send. */
  writtenId?: string;
}

const NONE: SendDrawn[] = [];

/**
 * A separate overlay on the thread read. A stream record can beat the POST or the
 * reverse. Only the read containing this reply takes its place. In particular a
 * successful mutation is not a reason to remove the message from the screen.
 * Subscribe synchronously so clearing the field and appending are one paint.
 */
export function useSendsDrawn(threadId: string, messages: readonly InboxMessageWire[], outbox: readonly OutboxView[]) {
  const client = useInboxQueryClient();
  const key = useMemo(() => inboxKeys.sendDraw(threadId), [threadId]);
  const subscribe = useCallback((notify: () => void) => client.getQueryCache().subscribe(event => {
    const changed = event.query.queryKey;
    if (changed[1] === key[1] && changed[2] === threadId) notify();
  }), [client, key, threadId]);
  const read = () => client.getQueryData<SendDrawn[]>(key) ?? NONE;
  const drawn = useSyncExternalStore(subscribe, read, read);
  // The key of a retried POST can differ from the one allocated at the press.
  const retries = useRef(new Map<string, string>());
  const rowKey = (m: InboxMessageWire) => {
    const id = m.author.kind === 'person' && m.idempotency_key;
    return id ? 'reply-' + (retries.current.get(id) ?? id) : m.id;
  };
  const pending = useMemo(() => drawn.filter(d =>
    !messages.some(m => m.author.kind === 'person' && (m.idempotency_key === d.key || m.id === d.writtenId))
    && !outbox.some(entry => entry.key === d.key && entry.notice)), [drawn, messages, outbox]);
  useLayoutEffect(() => {
    if (pending.length !== drawn.length && read() === drawn) client.setQueryData(key, pending);
  }, [client, key, drawn, pending]);

  function drawSend(draw: SendDrawn) {
    const update = (change: (all: SendDrawn[]) => SendDrawn[]) =>
      client.setQueryData<SendDrawn[]>(key, (all = NONE) => change(all));
    if (draw.words || draw.answers.length || draw.message.attachments?.length) update(all => [...all, draw]);
    return {
      held: (held: OutboxView) => update(all => all.map(d => d.message.id === draw.message.id ? { ...d, held } : d)),
      written: (id: string) => update(all => all.map(d => d.message.id === draw.message.id ? { ...d, writtenId: id } : d)),
      // It went and the thread was read again. A read that failed, or came without the reply, must not leave it
      // "Sending…": dropped once a read that did bring it is surely drawn, so there is no frame without the message.
      // A hidden window draws no frames: the timer ends the wait there.
      read: async () => {
        if (!read().some(d => d.message.id === draw.message.id)) return;
        await new Promise<void>(done => {
          requestAnimationFrame(() => requestAnimationFrame(() => done()));
          setTimeout(done, 100);
        });
        update(all => all.filter(d => d.message.id !== draw.message.id));
      },
      stopped: () => update(all => all.filter(d => d.message.id !== draw.message.id)),
      // A retry can carry the earlier request's key.
      carries: (id: string) => {
        if (id === draw.key) return;
        retries.current.set(id, draw.key);
        update(all => all.map(d => d.message.id === draw.message.id ? { ...d, key: id } : d));
      },
    };
  }
  return { drawSend, pending, rowKey };
}
