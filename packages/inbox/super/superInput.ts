/** What the super thread dialog (SuperDialog.tsx) sends for what it shows: no React, so a plain test reads it. */
import type { InboxSuperGrouping } from '@plannotator/core/inbox-super-types';
import type { SuperInput } from './superStore';
import { SUPER_WORDS as W } from './words';

/** "acme/harbor, acme/fern-api" → ["acme/harbor", "acme/fern-api"]: commas, spaces or new lines between. */
export const reposOf = (text: string): string[] => [...new Set(text.split(/[\s,]+/).map((r) => r.trim()).filter(Boolean))];

export function superInputOf(form: { name: string; repos: string; reasons: readonly string[]; grouping: InboxSuperGrouping; icon: string }): SuperInput {
  const repos = reposOf(form.repos);
  return {
    name: form.name.trim() || W.defaultName,
    triggers: [{ kind: 'github', ...(repos.length ? { repos } : {}), ...(form.reasons.length ? { reasons: [...form.reasons] } : {}) }],
    reach: 'every',
    grouping: form.grouping,
    ...(form.icon && form.icon !== 'github' ? { icon: form.icon } : {}),
  };
}
