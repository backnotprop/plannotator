/**
 * What the message rail (ThreadTickRail.tsx) draws besides its ticks: whether it shows at all (thread/tickRailPref.ts),
 * its right-click menu (TickRailMenu.tsx) and, while it is off, the one-time pointer at the thread's ⋯
 * (thread/tickRailTip.ts, TickRailTipCard.tsx). One hook, so the rail itself only asks.
 */
import type { RefObject } from 'react';
import { useRailPresence, useTickRailShown } from '../thread/tickRailPref';
import { RAIL_TIP_MESSAGES, useTickRailTip } from '../thread/tickRailTip';
import { TickRailMenu, useTickRailMenu } from './TickRailMenu';
import { TickRailTipCard } from './TickRailTipCard';

/**
 * `drawn`: the rail would draw its ticks now (measured, two or more after merging for the pane's height), whether or
 * not the person shows it: the thread's ⋯ offers Hide or Show exactly then, so Show always brings a rail back.
 * `messages`: how many the thread has (the head's count): the pointer comes on a thread of more than five.
 */
export function useTickRailLayer(threadId: string | undefined, drawn: boolean, messages: number, nav: RefObject<HTMLDivElement | null>, bodyRef: RefObject<HTMLDivElement | null>) {
  const shown = useTickRailShown();
  useRailPresence(threadId ?? '', drawn && !!threadId);
  const tip = useTickRailTip(threadId, drawn && !shown && messages > RAIL_TIP_MESSAGES);
  const menu = useTickRailMenu(nav);
  return {
    shown,
    trigger: { onContextMenu: menu.onContextMenu, onTouchStart: menu.onTouchStart },
    layer: <TickRailMenu menu={menu} nav={nav} />,
    pointer: tip.stage !== 'none' ? <TickRailTipCard leaving={tip.stage === 'leaving'} bodyRef={bodyRef} onClose={tip.close} /> : null,
  };
}
