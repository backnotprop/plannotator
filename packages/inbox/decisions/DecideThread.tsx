/**
 * PROTOTYPE: the card turned into its thread, in place. A bare stand-in: every message, scrolled to the one that asked,
 * and the way back. The thread view and its animation replace this file's inside; the page only needs these props.
 */
import { useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { inboxApi } from '../api';
import { ContextMarkdown } from '../components/ContextMarkdown';
import { Icon } from '../icons';

export function DecideThread({ threadId, messageId, back }: { threadId: string; messageId?: string; back: () => void }) {
  const thread = useQuery({ queryKey: ['decide-went', threadId], queryFn: async () => (await inboxApi.thread(threadId)).thread });
  const asked = useRef<HTMLElement>(null);
  useEffect(() => { asked.current?.scrollIntoView({ block: 'start' }); }, [thread.data, messageId]);
  return <div className="ib-decide-thread-view">
    <button type="button" className="ib-decide-act" onClick={back}><Icon name="back" size={15} />Back to the decision</button>
    <div>
      {thread.data?.messages.map(m => <article key={m.id} ref={m.id === messageId ? asked : undefined} data-asked={m.id === messageId ? '' : undefined}>
        <ContextMarkdown className="ib-body" markdown={m.body} />
      </article>)}
    </div>
  </div>;
}
