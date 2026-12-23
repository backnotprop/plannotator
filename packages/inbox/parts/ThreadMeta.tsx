import type { ReactNode } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { MachineView } from '../api';
import { awayLine } from '../machines';
import { OpenLiveReview } from '../components/ReviewAnchorLine';
import { RoutedLine } from '../assistant/RoutedLine';

export function ThreadMeta({ machine, cardChip, messages }: { machine: MachineView | null; cardChip: ReactNode; messages: readonly InboxMessageWire[] }) {
  // A patch review (`patch:` key) has no branch to review again from here: it opens only from its own --patch-file run.
  const live = machine ? undefined : messages.find((m) => m.id === m.thread_id && m.review_live && !m.review_live.key.startsWith('patch:'));
  return (
    <>
      {machine && (
        <div className="ib-tmeta" data-thread-machine={machine.id} data-away={awayLine(machine) ? '' : undefined}>
          <span>{awayLine(machine) ?? `On ${machine.name}`}</span>
        </div>
      )}
      {cardChip ? <div className="ib-tmeta" data-thread-card-row="">{cardChip}</div> : null}
      {live?.review_live ? <OpenLiveReview threadId={live.thread_id} title={live.review_live.title} /> : null}
      <RoutedLine messages={messages} />
    </>
  );
}
