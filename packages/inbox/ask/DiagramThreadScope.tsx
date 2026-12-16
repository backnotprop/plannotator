import { createContext, useCallback, useContext, useLayoutEffect, useMemo, useRef, useSyncExternalStore, type ReactNode } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { isContested, machineOf } from '../inboxUrl';
import { PaneScopeContext, type PaneScopeValue } from '../panes/scope';
import type { InboxToastModel } from '../components/Toast';
import { diagramReplyTarget, diagramThreadReply, type DiagramThreadReply } from './diagramThreadReply';

interface QuestionRoutes {
  threadId?: string;
  side?: (selected: string, source?: string) => void;
  /** Whether a question on `source` has an author to go to in the newest thread; `subscribe` hears each new thread. */
  canReply?: (source: string) => boolean;
  subscribe?: (listener: () => void) => () => void;
  replyFor?: (source: string) => DiagramThreadReply;
  /** The thread view's reply box (`useDiagramQuoteHost`): whether a part of a diagram in `source` can be quoted into it now. */
  canQuote?: (source: string) => boolean;
  quoteIn?: (source: string, words: string) => void;
  registerQuote?: (host: QuoteHost) => () => void;
}
/** What the thread view lends the diagrams in it: ↩'s quote, for a diagram's part (diagramPartActions.tsx). */
interface QuoteHost {
  can: (messageId: string) => boolean;
  quote: (messageId: string, words: string) => void;
}
const DiagramQuestions = createContext<QuestionRoutes>({});
const NO_SUBSCRIBE = () => () => {};
/**
 * The value stays the same while the thread's messages change: a message body redraws only when its own question
 * route opens or closes, not on every arrival (messageRedraws.test.tsx).
 */
export function useDiagramQuestionRoutes(source: string) {
  const { replyFor, side, threadId, canReply, subscribe, canQuote, quoteIn } = useContext(DiagramQuestions);
  const open = useSyncExternalStore(subscribe ?? NO_SUBSCRIBE, () => canReply?.(source) ?? false, () => false);
  const reply = useMemo(() => (open ? replyFor?.(source) : undefined), [open, replyFor, source]);
  const quotable = useSyncExternalStore(subscribe ?? NO_SUBSCRIBE, () => canQuote?.(source) ?? false, () => false);
  const quote = useMemo(() => (quotable && quoteIn ? (words: string) => quoteIn(source, words) : undefined), [quotable, quoteIn, source]);
  return { side, threadId, reply, quote };
}

/** The thread view lends its reply box to the diagrams in it: `can` (a message ↩ may quote), `quote` (↩ with these words). */
export function useDiagramQuoteHost(can: QuoteHost['can'], quote: QuoteHost['quote']) {
  const { registerQuote } = useContext(DiagramQuestions);
  const latest = useRef<QuoteHost>({ can, quote });
  latest.current = { can, quote };
  useLayoutEffect(() => registerQuote?.({ can: (id) => latest.current.can(id), quote: (id, words) => latest.current.quote(id, words) }), [registerQuote]);
}

/** The owning pane supplies the thread author and transport, including its linked-machine outbox. */
export function DiagramThreadScope({ scope, thread, showToast, afterWrite, side, children }: {
  scope: PaneScopeValue;
  thread: InboxThread | null;
  showToast: (toast: Omit<InboxToastModel, 'id'>) => void;
  afterWrite: () => Promise<void>;
  side?: QuestionRoutes['side'];
  children: ReactNode;
}) {
  const latest = useRef({ thread, showToast, afterWrite });
  latest.current = { thread, showToast, afterWrite };
  const listeners = useRef(new Set<() => void>());
  useLayoutEffect(() => {
    for (const listener of listeners.current) listener();
  }, [thread]);
  const quoteHost = useRef<QuoteHost | null>(null);
  const registerQuote = useCallback((host: QuoteHost) => {
    quoteHost.current = host;
    for (const listener of listeners.current) listener();
    return () => {
      if (quoteHost.current !== host) return;
      quoteHost.current = null;
      for (const listener of listeners.current) listener();
    };
  }, []);
  const threadId = thread?.thread_id;
  const send = useMemo(() => diagramThreadReply(inboxApi.reply, held => {
    latest.current.showToast({ icon: held ? 'clock' : 'check', lead: held ? 'Question waiting in the outbox' : 'Question sent to thread' });
    void latest.current.afterWrite().catch(() => {});
  }), [threadId]);
  const routes = useMemo<QuestionRoutes>(() => {
    const targetOf = (source: string) => {
      const current = latest.current.thread;
      if (!current || !threadId || current.thread_id !== threadId || isContested(source) || isContested(threadId)) return undefined;
      const target = diagramReplyTarget(current, source);
      if (!target || isContested(target) || machineOf(target) !== machineOf(threadId) || machineOf(source) !== machineOf(threadId)) return undefined;
      return target;
    };
    return {
      side,
      threadId,
      canReply: (source) => targetOf(source) !== undefined,
      subscribe: (listener) => {
        listeners.current.add(listener);
        return () => {
          listeners.current.delete(listener);
        };
      },
      replyFor: (source) => (id, question, detail, revision) => {
        const target = targetOf(source);
        if (id !== source || !target) return Promise.resolve(false);
        return send(target, question, detail, revision);
      },
      canQuote: (source) => !!threadId && latest.current.thread?.thread_id === threadId && (quoteHost.current?.can(source) ?? false),
      quoteIn: (source, words) => quoteHost.current?.quote(source, words),
      registerQuote,
    };
  }, [threadId, side, send, registerQuote]);
  return <PaneScopeContext.Provider value={scope}>
    <DiagramQuestions.Provider value={routes}>{children}</DiagramQuestions.Provider>
  </PaneScopeContext.Provider>;
}
