import { isPersonAuthor } from '@plannotator/core/inbox-types';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { apiGet, InboxApiError } from '../../api';
import { outboxPending } from '../../machines';
import { inboxUrl, machineOf } from '../../inboxUrl';
import { forgetReply } from '../../thread/keptReplies';
import { isScheduledKey } from '../later';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { OutboxView } from '@plannotator/core/inbox-wire-models';
import type { SentGroup } from '../../thread/sentFeedbackRows';
import type { SentAnswerGroup } from '../../sentReply';
import { useInboxQueryClient } from '../client';
import { inboxKeys } from '../keys';

export interface SendDrawn {
  key: string;
  /** A later press owns its own contents, never the first reply's server draft. */
  queued?: boolean;
  failed?: { line: string; retry: () => void; dismiss: () => void };
  before?: string;
  words: string;
  message: InboxMessageWire;
  answers: SentAnswerGroup[];
  comments?: SentGroup[];
  /** Answers the person was writing words in at the press, as `<message id>/<key>`: their cards stay open. */
  writing: ReadonlySet<string>;
  held?: OutboxView;
  /** Its request is leaving, every answer saved: the cards it answers close. */
  leaving?: boolean;
  /** The window's held writes have listed it: from then on they alone say where it is. Gone from them: delivered, or refused and dismissed. */
  listed?: boolean;
  /** The reply's own id, once the Inbox answered the Send. */
  writtenId?: string;
  /** The Send is over: it went, and only the read that brings it is awaited. */
  went?: boolean;
  /** Whether it went (or is held for its computer), once that is known. */
  ended: Promise<boolean>;
}

const NONE: SendDrawn[] = [];

/** Allow the thread read to catch up before looking up an absent outbox entry. */
const READ_MS = 5000;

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
    const id = isPersonAuthor(m.author) && m.idempotency_key;
    return id ? 'reply-' + (retries.current.get(id) ?? id) : m.id;
  };
  const pending = useMemo(() => drawn.filter(d =>
    !isScheduledKey(d.key) && !messages.some(m => isPersonAuthor(m.author) && (m.idempotency_key === d.key || m.id === d.writtenId))
    && !outbox.some(entry => entry.key === d.key && (entry.notice || entry.state === 'cancelled'))), [drawn, messages, outbox]);
  const put = (next: SendDrawn[]) => {
    client.setQueryData(key, next);
    // Never kept empty: this data has no expiry (data/client.ts), and a window can visit a thousand threads.
    if (!next.length) client.removeQueries({ queryKey: key, exact: true });
  };
  useLayoutEffect(() => {
    if (read() !== drawn) return;
    for (const d of drawn) {
      if (d.queued && !pending.includes(d)) forgetReply(threadId, d.key);
    }
    const seen = (d: SendDrawn) => !d.listed && outbox.some(entry => entry.key === d.key);
    if (pending.length !== drawn.length || pending.some(seen)) put(pending.map(d => seen(d) ? { ...d, listed: true } : d));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `put` and `read` only name the client and the key
  }, [client, key, drawn, pending, outbox, threadId]);

  // Both delivery and a refusal dismissed elsewhere remove a write from the waiting list.
  // The local Inbox keeps the receipt even across a reconnect. Only retire an absent
  // preview on evidence it did not go. A slow thread read has no delivery deadline.
  const gone = pending.filter(d => (d.listed || d.held) && !outbox.some(entry => entry.key === d.key)).map(d => d.message.id).join(' ');
  useEffect(() => {
    if (!gone) return;
    const ids = gone.split(' ');
    const controller = new AbortController();
    const timer = setTimeout(() => {
      for (const d of read().filter(d => ids.includes(d.message.id))) {
        const retire = () => {
          if (!controller.signal.aborted && read().includes(d)) put(read().filter(other => other !== d));
        };
        void apiGet<{ entry: OutboxView }>(inboxUrl('/outbox/' + encodeURIComponent(d.key)), controller.signal).then(({ entry }) => {
          if (!entry || (!outboxPending(entry) && entry.state !== 'delivered')) retire();
        }, cause => {
          if (cause instanceof InboxApiError && cause.status === 404) retire();
        });
      }
    }, READ_MS);
    return () => { clearTimeout(timer); controller.abort(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- as above
  }, [client, key, gone]);

  function drawSend(reply: Omit<SendDrawn, 'ended'>) {
    let end: (went: boolean) => void = () => {};
    const draw: SendDrawn = { ...reply, ended: new Promise<boolean>(done => (end = done)) };
    const update = (change: (all: SendDrawn[]) => SendDrawn[]) => {
      if (read() !== NONE || change(NONE).length) put(change(read()));
    };
    if (draw.words || draw.comments?.length || draw.answers.length || draw.message.attachments?.length) update(all => [...all, draw]);
    return {
      held: (held: OutboxView) => { end(true); update(all => all.map(d => d.message.id === draw.message.id ? { ...d, held } : d)); },
      went: () => { end(true); update(all => all.map(d => d.message.id === draw.message.id ? { ...d, went: true } : d)); },
      written: (id: string) => update(all => {
        const at = all.findIndex(d => d.message.id === draw.message.id);
        return all.map((d, i) => i === at ? { ...d, writtenId: id } : d.failed && !d.before && (at < 0 || i < at) ? { ...d, before: id } : d);
      }),
      failure: (failed?: SendDrawn['failed']) => update(all => all.map(d => d.message.id === draw.message.id ? { ...d, failed } : d)),
      // After `went`, the thread read again. The reply takes the bubble's place when it is drawn (`pending`), which
      // can be some frames after the read answered: dropping it on a frame count left frames with no message. Only a
      // read that failed, or came without the reply, reaches this timer. A held reply stays: it waits for its computer.
      read: () => {
        // The linked write has its own receipt above. Its refresh may have returned a stale copy.
        if (machineOf(threadId)) return;
        if (read().some(d => d.message.id === draw.message.id)) setTimeout(() => update(all => all.filter(d => d.message.id !== draw.message.id || !!d.held)), READ_MS);
      },
      stopped: () => { end(false); update(all => all.filter(d => d.message.id !== draw.message.id)); },
      // The request leaves now, with this key (a retry can carry the earlier one's) and the answers as they were saved
      // last (`now`): one changed while the press waited for its save shows as it goes.
      carries: (id: string, now?: Pick<SendDrawn, 'message' | 'answers'>) => {
        if (id !== draw.key) retries.current.set(id, draw.key);
        update(all => all.map(d => d.message.id === draw.message.id ? { ...d, key: id, leaving: true, ...(now?.answers.length ? { answers: now.answers, message: { ...d.message, body: now.message.body } } : {}) } : d));
      },
    };
  }
  return { drawSend, pending, rowKey, hasSend: (id: string) => read().some(d => d.key === id) };
}
