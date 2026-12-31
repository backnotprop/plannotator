/**
 * Which skills a composer may offer and match in a thread. Pure; moved here from the Inbox's skills.ts, which keeps
 * the Send's skill block and re-exports this.
 */
import { CANVAS_SKILL } from '@plannotator/core/inbox-skills-compose';
import { inboxReviewSkill } from '@plannotator/core/inbox-review';
import { inboxHostsLoadRoot } from '@plannotator/core/inbox-types';
import type { SkillCatalogEntry } from '../../../utils/skillReferences';

/**
 * What a composer may offer and match in this thread: `/review-recheck` only
 * where a review already happened (`reviewed`), the built-in `/canvas` only
 * where the thread's canvas is available (`canvas`: the reply box's + → Canvas
 * is there), every other entry as listed. `hosts`: the hosts of the thread's
 * agents; a skill from another harness's folder that none of them loads is
 * left out (#6770). None given, or a host whose folders are not known: every
 * skill, as before.
 */
export function inboxSkillFilter(reviewed: boolean, canvas = false, hosts: readonly (string | null)[] = []): (entry: SkillCatalogEntry) => boolean {
  return (entry) =>
    entry.root !== 'plannotator'
      ? (entry.roots ?? [entry.root]).some((root) => inboxHostsLoadRoot(hosts, root))
      : entry.name === CANVAS_SKILL.name ? canvas : reviewed || inboxReviewSkill(entry.name)?.afterReview !== true;
}
