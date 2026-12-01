/**
 * The Squad badge's one source of truth (docs/agent-guides/inbox-squad.md, "Starting a squad"): the badge is on exactly
 * while the words being written carry the `/squad` skill (`/squad` or `$squad`, read as the composer and the Send read
 * every skill reference, `findSkillReferenceTokens`). A press puts the reference in, or takes every one out; typing it
 * yourself turns the badge on the same way. At Send the window pastes the skill's approved text
 * (@plannotator/core/squad-skill) like any built-in, and the server makes the thread a squad from that block
 * (packages/shared/inbox/squad-start.ts).
 */
import { SQUAD_SKILL } from '@plannotator/core/squad-skill';
import { findSkillReferenceTokens, type SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';

const ONLY_SQUAD: SkillCatalogEntry[] = [{ name: SQUAD_SKILL.name, root: 'plannotator', humanOnly: true }];

/** The words carry `/squad`. */
export function carriesSquad(text: string): boolean {
  return findSkillReferenceTokens(text, ONLY_SQUAD).length > 0;
}

/** The words with `/squad` at their end (unchanged when they carry it already). */
export function withSquad(text: string): string {
  if (carriesSquad(text)) return text;
  const ref = `/${SQUAD_SKILL.name} `;
  if (text.trim() === '') return ref;
  return /\s$/.test(text) ? `${text}${ref}` : `${text} ${ref}`;
}

/** The words without any `/squad` reference, each taken out with one space beside it. */
export function withoutSquad(text: string): string {
  let out = text;
  for (const token of findSkillReferenceTokens(text, ONLY_SQUAD).reverse()) {
    let start = token.start;
    let end = token.end;
    if (out[end] === ' ') end++;
    else if (start > 0 && out[start - 1] === ' ') start--;
    out = out.slice(0, start) + out.slice(end);
  }
  return out;
}

/** The badge's press: on puts `/squad` in the words, off takes it out. */
export function squadWordsFor(text: string, on: boolean): string {
  return on ? withSquad(text) : withoutSquad(text);
}
