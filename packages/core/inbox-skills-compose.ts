import { canvasSkill } from './canvas-skill';
import { DIAGRAM_SKILL } from './diagram-skill';
import { GRILL_ME_NOTE_TEXT, isGrillMeSkill } from './grill-me';
import { createRoutineSkill } from './create-routine-skill';
import { INBOX_BUILTIN_SKILL_ROOT, inboxReviewSkill } from './inbox-review';
import { pictureItSkill } from './picture-it-skill';
import { broSkill } from './bro-skill';
import { showMeSkill } from './show-me-skill';
import { swarmSkill } from './swarm-skill';
import { inboxSkillNoteSection, type SkillBlockAudience } from './skill-reference-block';
import { renderSkillReferencesBlock, type SkillCatalogEntry, type SkillExportContent } from './skill-references-render';

// The built-in /diagram skill (diagram-skill.ts), through this subpath: core 0.25.37 is published, and a new subpath
// would need a core release (packages/ui smoke:package).
export { DIAGRAM_SKILL } from './diagram-skill';
// `/canvas` (canvas-skill.ts), through this subpath: core 0.25.37 is published, and a new subpath would need a core
// release (packages/ui smoke:package).
export { CANVAS_SKILL, canvasSkill, canvasSkillBody } from './canvas-skill';
// `/bro` and `/show-me` (bro-skill.ts, show-me-skill.ts), through this subpath for the same reason.
export { BRO_SKILL, broSkill } from './bro-skill';
export { SHOW_ME_SKILL, showMeSkill } from './show-me-skill';

/** The most SKILL.md text one message pastes, over all its human-only skills. */
export const INBOX_SKILL_INSTRUCTIONS_BUDGET = 40_000;

/**
 * The block for these references (pure): `contents` holds the SKILL.md of
 * the human-only ones that could be read. '' with no references.
 */
export function composeInboxSkillsBlock(
  refs: readonly SkillCatalogEntry[],
  contents: ReadonlyMap<string, SkillExportContent>,
  audience: SkillBlockAudience,
  budget = INBOX_SKILL_INSTRUCTIONS_BUDGET,
): string {
  if (refs.length === 0) return '';
  // In reference order, while the budget lasts; a skill past it is named with its folder.
  const pasted = new Map<string, SkillExportContent>();
  let spent = 0;
  for (const ref of refs) {
    const content = ref.humanOnly ? contents.get(ref.name) : undefined;
    if (!content || spent + content.content.length > budget) continue;
    pasted.set(ref.name, content);
    spent += content.content.length;
  }
  const block = renderSkillReferencesBlock(refs, { contentOf: (name) => pasted.get(name), audience }).trimEnd();
  // A grill-me skill (any author's, grill-me.ts): the note that sends the interview's questions back here as cards.
  const grillMe = refs.find((ref) => isGrillMeSkill(ref.name));
  return grillMe ? `${block}\n\n${inboxSkillNoteSection(grillMe.name, GRILL_ME_NOTE_TEXT)}` : block;
}

/** `threadId`: the thread the message goes to, which `/canvas`'s text names (without one it has no text). */
export function inboxBuiltinSkillContent(ref: SkillCatalogEntry, diagrams: boolean, threadId?: string): SkillExportContent | undefined {
  if (ref.root !== INBOX_BUILTIN_SKILL_ROOT) return undefined;
  const skill = ref.name === DIAGRAM_SKILL.name
    ? DIAGRAM_SKILL
    : inboxReviewSkill(ref.name, { diagrams }) ?? createRoutineSkill(ref.name) ?? pictureItSkill(ref.name) ?? broSkill(ref.name) ?? showMeSkill(ref.name) ?? canvasSkill(ref.name, threadId) ?? swarmSkill(ref.name);
  return skill ? { content: skill.body, truncated: false, dir: '', path: '' } : undefined;
}
