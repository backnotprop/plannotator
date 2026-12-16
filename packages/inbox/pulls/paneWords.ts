/**
 * Words typed in Reviews' PR pane or diff and not sent (the pane's Reply, a verdict's notes): they live only on screen,
 * so Escape keeps the pane open while any are there (app/reviewsEscape.ts). Its ×, Back and `‹ Reviews` still close.
 */
import { useEffect } from 'react';

const holders = new Set<object>();

/** Some words are typed in the pane and not sent. */
export const paneWordsUnsent = (): boolean => holders.size > 0;

/** This part of the pane holds words not sent (`unsent`), while it is drawn. */
export function useUnsentPaneWords(unsent: boolean): void {
  useEffect(() => {
    if (!unsent) return;
    const holder = {};
    holders.add(holder);
    return () => {
      holders.delete(holder);
    };
  }, [unsent]);
}
