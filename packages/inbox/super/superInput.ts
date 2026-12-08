/** What the super thread dialog (SuperDialog.tsx) sends for what it shows, and the words for a refusal: no React, so a plain test reads it. */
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

/** The first step's ready-made starters: GitHub settings filled in, opened in the settings step to change before Start. */
export const SUPER_STARTERS: readonly { id: string; name: string; what: string; reasons: readonly string[]; grouping: InboxSuperGrouping }[] = [
  { id: 'reviews', name: W.starterReviews, what: W.starterReviewsWhat, reasons: ['review_requested'], grouping: 'per_item' },
  { id: 'mentions', name: W.starterMentions, what: W.starterMentionsWhat, reasons: ['mention'], grouping: 'per_item' },
  { id: 'checks', name: W.starterChecks, what: W.starterChecksWhat, reasons: ['ci_activity'], grouping: 'rolling' },
  { id: 'daily', name: W.starterDaily, what: W.starterDailyWhat, reasons: [], grouping: 'per_day' },
];

/**
 * A refusal in the person's words, by the server's code (`{ error, code, field? }`): `super_threads_off`,
 * `super_thread_not_found`, `window_only`, and `validation_error` on `name`, and on `triggers` for the repos (the
 * same words the field says as the person types). Anything else says the server's own words.
 */
export function superErrorWords(error: unknown): string {
  if (error instanceof InboxApiError) {
    if (error.code === 'super_threads_off') return W.errOff;
    if (error.code === 'super_thread_not_found') return W.errGone;
    if (error.code === 'window_only') return W.errWindow;
    if (error.code === 'validation_error' && error.field === 'name') return W.errName;
    if (error.code === 'validation_error' && error.field === 'triggers' && /repos/.test(error.message)) return /at most/.test(error.message) ? W.reposMany : W.repoForm;
  }
  return error instanceof Error ? error.message : String(error);
}
