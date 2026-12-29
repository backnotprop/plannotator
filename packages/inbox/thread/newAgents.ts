/**
 * New agents named in a reply (`@New Claude Code`): rows of the `@` list that start one instead of tagging one that
 * runs. Until Send a pick is only its words in the box and its id here; the Send carries it as one of the reply's
 * `starts` (packages/server/inbox-reply-starts.ts), and deleting the words drops it. Pure.
 */
import type { InboxComposeLaunch } from '@plannotator/core/inbox-types';
import type { TagOption } from '../tags';
import { isStartRow } from './replyStart';
import { startedName } from './startedWith';

type LaunchAgent = InboxComposeLaunch['agents'][number];
type Folder = InboxComposeLaunch['projects'][number];

/** One the list can start: a row like an agent's, with what the Send starts. */
export interface NewAgent extends TagOption {
  start: { agent: LaunchAgent; folder: Folder; at: number; folders: readonly Folder[]; home: string; asleep: boolean; /** The names the thread's agents have or had: a new one takes none of them. */ shown: ReadonlySet<string> };
}

export const START_NOT_HERE = 'A new agent in your words can’t be started here now. Remove it, or try again in a moment.';

export interface StartToSend {
  /** Its row in the list: a draft the words come back to tags it again. */
  id: string;
  label: string;
  launch: { agent: string; project_id: string; model?: string; effort?: string; primary_agent?: string };
}

const NO_NAMES: ReadonlySet<string> = new Set();

export const isNewAgent = (option: TagOption): option is NewAgent => 'start' in option;

export function newAgent(start: NewAgent['start']): NewAgent {
  const { agent, folder, at, home, asleep } = start;
  const label = `New ${agent.name}${folder.id === home ? '' : ` (${folder.name})`}${at > 1 ? ` ${at}` : ''}`;
  return {
    id: `new:${agent.agent}:${at}${folder.id === home ? '' : `:${folder.id}`}`,
    host: agent.agent, label, agent: agent.name, detail: `in ${folder.name}${asleep ? " · starts when it's back" : ''}`, group: '',
    owner: false, wakes: true, taggable: true, project: folder.name, start,
  };
}

/** One of the thread's agents has or had the name this one would have. */
export const nameShown = ({ label, start }: NewAgent): boolean => start.shown.has(startedName(label));

/**
 * What the list can start for this thread: each agent its computer starts, in the thread's folder (the kind last started
 * there first, then the thread's own), and one more of a kind for each already `picked`. One picked in another folder is there by its id.
 */
export function newAgents(block: InboxComposeLaunch | null | undefined, project: { id: string; root: string | null }, ownerHost: string | null, picked: readonly string[], asleep = false, shown: ReadonlySet<string> = NO_NAMES): NewAgent[] {
  if (!block) return [];
  const folders = block.projects.filter((p) => p.exists);
  const home = folders.find((p) => p.id === project.id || p.root === project.root);
  if (!home) return [];
  const first = (agent: string) => (agent === block.last_agent ? 2 : agent === ownerHost ? 1 : 0);
  const agents = [...block.agents].sort((a, b) => first(b.agent) - first(a.agent));
  const asked = picked.filter(isStartRow).map((id) => {
    const [, agent, at, folder = home.id] = id.split(':');
    return { agent, at: Number(at), folder };
  });
  return agents.flatMap((agent) => {
    const mine = asked.filter((one) => one.agent === agent.agent && one.at >= 1);
    const base = { agent, folders, home: home.id, asleep, shown };
    const ours = new Set(mine.filter((one) => one.folder === home.id).map((one) => one.at));
    const here: NewAgent[] = [];
    for (let at = 1, last = Math.max(0, ...ours); here.length === 0 || here.at(-1)!.start.at <= last; at++) {
      const one = newAgent({ ...base, folder: home, at });
      if (ours.has(at) || !nameShown(one)) here.push(one);
    }
    const away = mine.flatMap((one) => {
      const folder = one.folder === home.id ? undefined : folders.find((p) => p.id === one.folder);
      return folder ? [newAgent({ ...base, folder, at: one.at })] : [];
    });
    return [...here, ...away];
  });
}

/** The new agents among `ids`, or null when one can't be started here now: then nothing is sent. */
export function startsNamed(ids: readonly string[], options: readonly TagOption[]): StartToSend[] | null {
  const named = ids.filter(isStartRow);
  const starts = startsToSend(named, options);
  return starts.length < named.length ? null : starts;
}

/** The picked ones as the reply route takes them, in the order their words stand. Model and effort: that computer's last choice. */
export function startsToSend(ids: readonly string[], options: readonly TagOption[]): StartToSend[] {
  return ids.flatMap((id) => {
    const option = options.find((o) => o.id === id);
    if (!option || !isNewAgent(option)) return [];
    const { agent, folder } = option.start;
    const last = agent.choices?.last;
    return [{ id, label: option.label, launch: { agent: agent.agent, project_id: folder.id, ...(last?.model ? { model: last.model } : {}), ...(last?.effort ? { effort: last.effort } : {}), ...(last?.primary_agent ? { primary_agent: last.primary_agent } : {}) } }];
  });
}
