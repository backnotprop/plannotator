/** What the super thread dialogs (NewSuperThread.tsx, SuperDialog.tsx) send for what they show, and the words for a refusal: no React, so a plain test reads it. */
import type { InboxSuperGrouping } from '@plannotator/core/inbox-types';
import { InboxApiError } from '../apiError';
import type { SuperInput } from './superStore';
import { SUPER_WORDS as W } from './words';

/** "acme/harbor, acme/fern-api" → ["acme/harbor", "acme/fern-api"]: commas, spaces or new lines between. */
export const reposOf = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map((r) => r.trim()).filter(Boolean))];

export interface SuperForm {
  name: string;
  repos: string;
  reasons: readonly string[];
  grouping: InboxSuperGrouping;
  icon: string;
}

export function superInputOf(form: SuperForm): SuperInput {
  const repos = reposOf(form.repos);
  return {
    name: form.name.trim() || W.defaultName,
    triggers: [{ kind: 'github', ...(repos.length ? { repos } : {}), ...(form.reasons.length ? { reasons: [...form.reasons] } : {}) }],
    reach: 'every',
    grouping: form.grouping,
    ...(form.icon && form.icon !== 'github' ? { icon: form.icon } : {}),
  };
}

/** The GitHub notification kinds a super thread can listen for (the server's `reasons`), with what each one means. */
export const SUPER_REASONS: readonly { value: string; label: string; what: string }[] = [
  { value: 'review_requested', label: W.reasonReview, what: W.reasonReviewWhat },
  { value: 'mention', label: W.reasonMention, what: W.reasonMentionWhat },
  { value: 'assign', label: W.reasonAssign, what: W.reasonAssignWhat },
  { value: 'author', label: W.reasonAuthor, what: W.reasonAuthorWhat },
  { value: 'ci_activity', label: W.reasonChecks, what: W.reasonChecksWhat },
];

/** How events become threads (the server's `grouping`): all three are built. */
export const SUPER_GROUPINGS: readonly { value: InboxSuperGrouping; label: string; what: string }[] = [
  { value: 'per_item', label: W.perItem, what: W.groupingSays.per_item },
  { value: 'rolling', label: W.rolling, what: W.groupingSays.rolling },
  { value: 'per_day', label: W.perDay, what: W.groupingSays.per_day },
];

/** "Listen for" as a value: the kinds picked, in the menu's order; none picked is every notification. */
export const reasonsSaid = (reasons: readonly string[]): string =>
  reasons.length === 0 ? W.allEvents : SUPER_REASONS.filter((r) => reasons.includes(r.value)).map((r) => r.label).join(', ');

/** GitHub plain (no ready-made one): what needs the person, one thread per PR or issue. */
export const GITHUB_DEFAULT: { reasons: readonly string[]; grouping: InboxSuperGrouping } = { reasons: ['review_requested', 'mention', 'assign'], grouping: 'per_item' };

/**
 * The first step's ready-made ones: a source's settings filled in, opened in the second step to change before Start
 * watching. Only what the back end does today (GitHub); the next sources' ones join this list as they land.
 */
export const SUPER_STARTERS: readonly { id: string; source: 'github'; name: string; what: string; recipe: readonly string[]; reasons: readonly string[]; grouping: InboxSuperGrouping }[] = [
  { id: 'reviews', source: 'github', name: W.starterReviews, what: W.starterReviewsWhat, recipe: W.starterReviewsRecipe, reasons: ['review_requested'], grouping: 'per_item' },
  { id: 'checks', source: 'github', name: W.starterChecks, what: W.starterChecksWhat, recipe: W.starterChecksRecipe, reasons: ['ci_activity'], grouping: 'rolling' },
  { id: 'daily', source: 'github', name: W.starterDaily, what: W.starterDailyWhat, recipe: W.starterDailyRecipe, reasons: [], grouping: 'per_day' },
];

/**
 * A refusal in the person's words, by the server's code (`{ error, code, field? }`): `super_threads_off`,
 * `super_thread_not_found`, `window_only`, and `validation_error` on `name`, on `reader` (a picked session that
 * ended), and on `triggers` for the repos (the same words the field says as the person types). Anything else says the
 * server's own words.
 */
export function superErrorWords(error: unknown): string {
  if (error instanceof InboxApiError) {
    if (error.code === 'super_threads_off') return W.errOff;
    if (error.code === 'super_thread_not_found') return W.errGone;
    if (error.code === 'window_only') return W.errWindow;
    if (error.code === 'validation_error' && error.field === 'name') return W.errName;
    // The running session picked in Runs as ended before Start watching: the words Runs as says for it.
    if (error.code === 'validation_error' && error.field === 'reader') return W.readerEnded;
    if (error.code === 'validation_error' && error.field === 'triggers' && /repos/.test(error.message)) return /at most/.test(error.message) ? W.reposMany : W.repoForm;
  }
  return error instanceof Error ? error.message : String(error);
}
