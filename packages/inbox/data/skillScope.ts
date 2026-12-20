/**
 * The skill list's project part (#3112): the skills in the project folder of the thread being answered, from the
 * computer its agent runs on (`GET …/skills?thread=<id>` there, `project_skills`; a linked machine's thread through
 * its forward). The active thread pane names the thread; the catalog reloads when it changes, so every composer and
 * a Send read the same list. The person's own skills come first: a project skill of the same name is left out, as
 * Claude Code lets a personal skill win. An older linked Inbox answers without the field: the list stays as it was.
 */
import { useEffect } from 'react';
import { reloadSkillCatalog } from '@plannotator/ui/utils/skillCatalog';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import { get } from '../api';
import { inboxUrl, machineOf } from '../inboxUrl';

let scope: string | null = null;

/** Tests and the hook below: which thread the list adds project skills for. */
export function setSkillScope(threadId: string | null): void {
  if (scope === threadId) return;
  scope = threadId;
  reloadSkillCatalog();
}

/** The active thread pane's thread names the project whose skills the list adds; leaving it takes them away. */
export function useSkillScope(threadId: string | null): void {
  useEffect(() => {
    if (!threadId) return;
    setSkillScope(threadId);
    return () => {
      if (scope === threadId) setSkillScope(null);
    };
  }, [threadId]);
}

let held = 0;

/** New message and the compose dialog write to another agent: while one is open, no thread's project skills apply. */
export function useNoProjectSkills(): void {
  useEffect(() => {
    held += 1;
    if (scope) reloadSkillCatalog();
    return () => {
      held -= 1;
      if (scope) reloadSkillCatalog();
    };
  }, []);
}

/** The catalog with the scoped thread's project skills after the person's own; never throws. */
export async function withProjectSkills(own: SkillCatalogEntry[]): Promise<SkillCatalogEntry[]> {
  const threadId = scope;
  if (!threadId || held > 0) return own;
  try {
    const answer = await get<{ project_skills?: unknown }>(inboxUrl(`/skills?thread=${encodeURIComponent(threadId)}`, undefined, machineOf(threadId)));
    if (held > 0 || scope !== threadId) return own;
    const project = Array.isArray(answer.project_skills) ? (answer.project_skills as SkillCatalogEntry[]) : [];
    const names = new Set(own.map((skill) => skill.name));
    return [...own, ...project.filter((skill) => skill && typeof skill.name === 'string' && !names.has(skill.name))];
  } catch {
    return own;
  }
}
