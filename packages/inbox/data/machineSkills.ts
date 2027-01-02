/**
 * A linked machine's own skills, read through its door (`/api/inbox/m/<machine>/skills` and `skills/content`, the
 * routes the reply box reads here). A skill emoji is one set on every linked machine, so it can name a skill that is
 * only on the machine whose thread it is pressed in: its block is composed from that machine's skill, and the text
 * travels in the reply's feedback as a typed `/skill` reply's does.
 */
import { normalizeSkillCatalog, normalizeSkillContent } from '@plannotator/ui/utils/skillCatalog';
import { get } from '../api';
import { inboxUrl } from '../inboxUrl';
import type { InboxSkillSources } from '../skills';

export function machineSkillSources(machine: string): InboxSkillSources {
  return {
    catalog: async () => {
      const answer = await get<{ skills?: unknown }>(inboxUrl('/skills', undefined, machine));
      return normalizeSkillCatalog(answer.skills);
    },
    content: async (name) => {
      try {
        return normalizeSkillContent((await get<{ skill?: unknown }>(inboxUrl(`/skills/content?name=${encodeURIComponent(name)}`, undefined, machine))).skill) ?? undefined;
      } catch {
        return undefined;
      }
    },
  };
}
