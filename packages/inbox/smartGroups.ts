/**
 * Smart groups: All drawn as the server's sections (Stopped on you, Holding up work, Waiting on you, New, Sent, Quiet),
 * each folding from its header (listGroups.ts), Quiet folded until opened. A choice in the list's ⋮ menu, never the
 * default (the owner, 2026-12-29: today's list "should be the default", with "the option to reuse smart groups"). The
 * other tabs stay one list whatever the view.
 */
import { useCallback, useLayoutEffect, useRef } from 'react';
import type { InboxListGroupId, InboxListSection } from '@plannotator/core/inbox-types';
import { foldedBand, showBroughtIn } from './held';
import type { ListSort, ListView } from './listView';

export const drawsGroups = (view: ListView, sort: ListSort | undefined): boolean => view === 'smart' && sort?.whole === true;

/** The groups the rows that just came in are in: never Snoozed, Shipping or Done. */
export function landsIn(before: readonly InboxListSection[], after: readonly InboxListSection[]): InboxListGroupId[] {
  const came = showBroughtIn(before, after);
  return after.filter((section) => !foldedBand(section.id) && section.threads.some((row) => came.has(row.thread_id))).map((section) => section.id);
}

/**
 * An arrival that comes straight in opens the closed groups its rows land in, as Show does (the owner, 2026-11-08: "I
 * want it to open up whatever groups they appear in"). Returns what the arrival calls as it is taken; the commit that
 * draws it opens the groups before the paint. Show opens them with its press (`ListNotice.lands`): the focus goes to
 * the first row it brought in, which must be drawn by then.
 */
export function useOpensLanded(on: boolean, sections: readonly InboxListSection[], open: (ids: readonly InboxListGroupId[]) => void): () => void {
  const drawn = useRef(sections);
  const before = useRef<readonly InboxListSection[] | null>(null);
  useLayoutEffect(() => {
    drawn.current = sections;
    const from = before.current;
    if (from === null || from === sections) return;
    before.current = null;
    if (on) open(landsIn(from, sections));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per change of the rows.
  }, [sections]);
  return useCallback(() => void (before.current = drawn.current), []);
}
