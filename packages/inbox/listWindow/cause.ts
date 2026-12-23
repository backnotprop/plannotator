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
/** At the very top the bar, a close, an open and Back let the rows move. A start and a Refresh with the mouse off the rows let them move anywhere. */
export const holdsAt = (why: Cause | 'open' | 'back', atTop: boolean): boolean =>
  why !== 'start' && why !== 'refresh' && !(atTop && (why === 'bar' || why === 'close' || why === 'open' || why === 'back'));
