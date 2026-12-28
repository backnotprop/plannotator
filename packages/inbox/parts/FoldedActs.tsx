/**
 * A folded message's buttons, left of its time: beside the fold button, never inside it. A row the pointer or focus
 * never came to has none, so a long folded thread opens and scrolls without them; drawn, they are plain and stay
 * (nothing goes from under the focus), and a press on ⋯ mounts its menu.
 */
import { memo, useMemo, useState, useSyncExternalStore } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { TooltipArmed } from '@plannotator/ui/components/Tooltip';
import { MessageMenu, type CopyMenuHost } from '../components/CopyMenus';
import { MessageArmContext, type MessageArms } from '../messageArming';
import { HeadActsGroup } from './HeadActsGroup';
import type { MessageActsRef } from './messageActs';

export const FoldedActs = memo(function FoldedActs({ arms, message, time, live, face, acts, copy }: { arms: MessageArms; message: InboxMessageWire; time: string; live: boolean; face: 'plain' | 'skills' | null; acts: MessageActsRef; copy: { readonly current: CopyMenuHost } }) {
  const reached = useSyncExternalStore(
    (listener) => arms.subscribe(message.id, listener),
    () => arms.reached(message.id),
    () => null,
  );
  const [pressed, setPressed] = useState(false);
  const arm = useMemo(() => ({ armed: pressed, arm: () => setPressed(true) }), [pressed]);
  if (!reached) return null;
  return (
    <MessageArmContext.Provider value={arm}>
      <TooltipArmed.Provider value={pressed}>
        <MessageMenu
          phone={false}
          newest={copy}
          message={message}
          takeBackOf={() => acts.current.takeBackOf(message)}
          live={live}
          head={(more) => (
            <div className="ib-fold-acts" data-time={time} data-plain={pressed ? undefined : ''} data-by-pointer={reached === 'pointer' && !pressed ? '' : undefined}>
              <HeadActsGroup message={message} live={live} face={face} acts={acts} more={more} />
            </div>
          )}
        />
      </TooltipArmed.Provider>
    </MessageArmContext.Provider>
  );
});
