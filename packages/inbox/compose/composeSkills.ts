import { useMemo } from 'react';
import { normalizeSkillCatalog, normalizeSkillContent } from '@plannotator/ui/utils/skillCatalog';
import type { SkillCatalogEntry } from '@plannotator/ui/utils/skillReferences';
import { getWithin, inboxApi, type MachineView } from '../api';
import { sendReadMs } from '../apiWrite';
import { useNoProjectSkills } from '../data/skillScope';
import { inboxUrl } from '../inboxUrl';
import type { InboxSkillSources } from '../skills';
import type { ComposeStart, ComposeTarget } from './model';

const CATALOG_TTL_MS = 30_000;
const FAR_READ_MS = 3_000;

type CatalogAnswer = { skills?: unknown; project_skills?: unknown };

/** One compose destination. Unlike reply's catalog, it never consults the thread pane or its cache. */
function composeSkillSources(machine: string | null, scope: string): InboxSkillSources & { picker: () => Promise<SkillCatalogEntry[]> } {
  const query = new URLSearchParams(scope);
  const projectOnly = new URLSearchParams(query);
  projectOnly.set('project_only', '1');
  const projectEntries = new WeakSet<SkillCatalogEntry>();
  let cached: { entries: SkillCatalogEntry[]; at: number } | undefined;
  let pending: Promise<SkillCatalogEntry[]> | undefined;

  const ownSkills = () => inboxApi.skills().catch(() => null);
  const scopedRead = <T>(path: string, params: URLSearchParams) => getWithin<T>(
    inboxUrl(path, params.toString(), machine), machine ? Math.min(sendReadMs(), FAR_READ_MS) : sendReadMs(),
  );
  const read = async () => {
    if (!scope) return normalizeSkillCatalog((await ownSkills())?.skills);
    const [own, project] = machine
      ? await Promise.all([ownSkills(), scopedRead<CatalogAnswer>('/skills', projectOnly).catch(() => null)])
      : await scopedRead<CatalogAnswer>('/skills', query).then((answer) => [answer, answer] as const, async () => [await ownSkills(), null] as const);
    const entries = normalizeSkillCatalog(own?.skills);
    const names = new Set(entries.map(({ name }) => name));
    for (const entry of normalizeSkillCatalog(project?.project_skills)) {
      if (names.has(entry.name)) continue;
      names.add(entry.name);
      projectEntries.add(entry);
      entries.push(entry);
    }
    return entries;
  };
  const picker = () => (pending ??= read().then((entries) => {
    cached = { entries, at: Date.now() };
    return entries;
  }).finally(() => { pending = undefined; }));

  return {
    picker,
    catalog: () => pending ?? (cached && Date.now() - cached.at < CATALOG_TTL_MS ? Promise.resolve(cached.entries) : picker()),
    content: async (name, entry) => {
      const project = projectEntries.has(entry);
      const params = new URLSearchParams(query);
      params.set('name', name);
      const answer = project ? await scopedRead<{ skill?: unknown }>('/skills/content', params) : await inboxApi.skillContent(name);
      const content = normalizeSkillContent(answer.skill);
      // The project may have moved since discovery, or an older owner may have ignored the query.
      if (project && (!content || content.dir !== entry.dir)) return undefined;
      return content ?? undefined;
    },
  };
}

export function useComposeSkills({ start, target, targetOn, machines, noTarget, hosted }: {
  start: (ComposeStart & { machine: string | null }) | null;
  target: ComposeTarget | null;
  targetOn: string | null;
  machines: readonly Pick<MachineView, 'id' | 'state'>[];
  noTarget: boolean;
  hosted: boolean;
}) {
  // Hosted/demo compose still uses its host's catalog; real Inbox compose reads its own destination.
  useNoProjectSkills(hosted);
  const machine = (start ? start.machine : targetOn) ?? null;
  const scope = new URLSearchParams();
  if (!noTarget && !machines.some((entry) => entry.id === machine && entry.state === 'offline')) {
    if (!start && target) {
      scope.set('session', target.session);
      scope.set('host', target.host);
    } else if (start && !start.scratch && !start.create && !start.clone && start.project.exists) {
      if (start.folder) scope.set('folder', start.folder);
      else scope.set('project', start.project.id);
    }
  }
  const key = scope.toString();
  // A session can change folders without changing its id. Let the owner resolve the new folder.
  const root = start?.project.root ?? target?.root ?? target?.project.root;
  return useMemo(() => composeSkillSources(machine, key), [machine, key, root]);
}
