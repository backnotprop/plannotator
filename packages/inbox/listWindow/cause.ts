/** Why the list changes: it picks the row that stays where it is (listWindow.tsx `settleNow`). */
export type Cause = 'data' | 'show' | 'straight-in' | 'bar' | 'close' | 'refresh' | 'refresh-hover' | 'start';

let cause: Cause = 'data';
/** Said just before the change it belongs to; the commit that draws it takes it. */
export const nextCause = (next: Cause): void => void (cause = next);
export const peekCause = (): Cause => cause;
export const takeCause = (): Cause => {
  const was = cause;
  cause = 'data';
  return was;
};
/** At the very top only Show, straight-in news and a Refresh with the mouse on a row hold: anything else puts new rows in view. Further down the rows in view stay, whatever comes in above. */
export const holdsAt = (why: Cause | 'open' | 'back', atTop: boolean): boolean =>
  why !== 'start' && (!atTop || why === 'show' || why === 'straight-in' || why === 'refresh-hover');
