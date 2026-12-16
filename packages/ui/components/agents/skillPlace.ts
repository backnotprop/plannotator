import { ROOT_LABELS } from '../SkillReferenceMenu';

/**
 * The word a review skill's tag shows for where it comes from (the server's
 * `from`): "Repo" for the repository's, else the harness name the skill menu
 * already uses ("Claude", "Codex", "OpenCode"…). An unknown place shows as sent.
 */
export function skillPlaceLabel(from: string): string {
  if (from === 'repo') return 'Repo';
  return (ROOT_LABELS as Record<string, string>)[from] ?? from;
}

/**
 * One order for review skills, in the "Add a review" dialog and the Focus
 * dropdown alike: the repository's first, then the person's own, each by name
 * (a same-named pair from two harnesses by tag). Returns a new array.
 */
export function inSkillOrder<T>(items: readonly T[], key: (item: T) => { repo: boolean; name: string; from: string }): T[] {
  return [...items].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka.repo !== kb.repo) return ka.repo ? -1 : 1;
    return ka.name.localeCompare(kb.name) || skillPlaceLabel(ka.from).localeCompare(skillPlaceLabel(kb.from));
  });
}
