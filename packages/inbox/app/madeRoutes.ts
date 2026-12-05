/**
 * Where a PR page's lines go (pulls/LaunchpadLines.tsx): a guided review in its thread, a Picture page beside its thread
 * (or its message, when the page's file is not known). Reviews' PR page and the board's stack page share them.
 */
import type { Route } from './route';

type ReviewsScope = NonNullable<Route['reviews']>;

export const guideRoute = (reviews: ReviewsScope, thread: string, guide: string): Route => ({ page: 'inbox', reviews, project: null, thread, guide });

export const pictureRoute = (reviews: ReviewsScope, thread: string, attachmentId: string | null, msg: string): Route => ({
  page: 'inbox',
  reviews,
  project: null,
  thread,
  ...(attachmentId ? { file: { id: attachmentId, version: 'current', focus: null, view: 'side' } } : { msg }),
});
