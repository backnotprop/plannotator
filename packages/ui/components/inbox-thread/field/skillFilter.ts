/**
 * Which skills a composer may offer and match in a thread. Pure; moved here from the Inbox's skills.ts, which keeps
 * the Send's skill block and re-exports this.
 */
import { CANVAS_SKILL } from '@plannotator/core/inbox-skills-compose';
import { inboxReviewSkill } from '@plannotator/core/inbox-review';
import type { SkillCatalogEntry } from '../../../utils/skillReferences';

/**
 * What a composer may offer and match in this thread: `/review-recheck` only
 * where a review already happened (`reviewed`), the built-in `/canvas` only
 * where the thread's canvas is available (`canvas`: the reply box's + → Canvas
 * is there), every other entry as listed.
 */
// Copied, without /canvas, in packages/server/inbox-comment-send-delivery.ts (`commentSendSkillOffered`), which cannot import ui: change both together.
export function inboxSkillFilter(reviewed: boolean, canvas = false): (entry: SkillCatalogEntry) => boolean {
  return (entry) => entry.root !== 'plannotator' || (entry.name === CANVAS_SKILL.name ? canvas : reviewed || inboxReviewSkill(entry.name)?.afterReview !== true);
}
