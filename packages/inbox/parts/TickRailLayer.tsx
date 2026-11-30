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
 * `present`: the thread has entries for a rail (the thread's ⋯ then offers Hide or Show, hidden or not). `drawn`: the
 * ticks are measured and drawn now (before the choice to hide them is read).
 */
export function useTickRailLayer(threadId: string | undefined, present: boolean, drawn: boolean, nav: RefObject<HTMLDivElement | null>) {
  const shown = useTickRailShown();
  useRailPresence(threadId ?? '', present && !!threadId);
  const tip = useTickRailTip(drawn && shown);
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
