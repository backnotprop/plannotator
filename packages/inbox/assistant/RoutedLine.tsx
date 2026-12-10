import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { AssistantMark } from './AssistantMark';

/**
 * The Inbox assistant's one quiet line on a thread it put a message in (server inbox-assistant-router.ts): "Sent here by
 * Inbox assistant: <why>", or, when it could not place it, what went wrong. The latest such message of the thread.
 */
export function RoutedLine({ messages }: { messages: readonly InboxMessageWire[] }) {
  const routed = [...messages].reverse().find((m) => m.routed_by)?.routed_by;
  if (!routed) return null;
  return (
    <div className="ib-tmeta" data-routed-by={routed.placed ? 'placed' : 'waiting'}>
      <AssistantMark />
      <span style={{ whiteSpace: 'normal' }}>
        {routed.placed ? 'Sent here by Inbox assistant: ' : 'Inbox assistant could not place this. '}
        <bdi>{routed.why}</bdi>
      </span>
    </div>
  );
}
