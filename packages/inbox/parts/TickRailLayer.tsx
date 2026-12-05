/**
 * What the message rail (ThreadTickRail.tsx) draws besides its ticks: whether it shows at all (thread/tickRailPref.ts),
 * its right-click menu (TickRailMenu.tsx) and its one-time tip (thread/tickRailTip.ts, TickRailTipCard.tsx). One hook,
 * so the rail itself only asks.
 */
import type { RefObject } from 'react';
import { useRailPresence, useTickRailShown } from '../thread/tickRailPref';
import { useTickRailTip } from '../thread/tickRailTip';
import { TickRailMenu, useTickRailMenu } from './TickRailMenu';
import { TickRailTipCard } from './TickRailTipCard';

/**
 * `drawn`: the rail would draw its ticks now (measured, two or more after merging for the pane's height), whether or
 * not the person hid it: the thread's ⋯ offers Hide or Show exactly then, so Show always brings a rail back.
 */
export function useTickRailLayer(threadId: string | undefined, drawn: boolean, nav: RefObject<HTMLDivElement | null>) {
  const shown = useTickRailShown();
  useRailPresence(threadId ?? '', drawn && !!threadId);
  const tip = useTickRailTip(threadId, drawn && shown);
  const menu = useTickRailMenu(nav, tip.keep);
  return {
    shown,
    trigger: { onContextMenu: menu.onContextMenu, onTouchStart: menu.onTouchStart },
    layer: (box: { height: number; shift: number }) => (
      <>
        <TickRailMenu menu={menu} nav={nav} />
        {tip.stage !== 'none' && <TickRailTipCard leaving={tip.stage === 'leaving'} height={box.height} shift={box.shift} onKeep={tip.keep} onHide={tip.hide} />}
      </>
    ),
  };
}
