/**
 * New message's "Starts in" (approval "new-message-starts-in", .product/approved/new-message-starts-in/): where a new
 * session starts, beside Send. With nothing picked it is the computer's own Settings → Agents' "Start new agents in";
 * a pick is for this message only (kept with its draft) and never writes the setting.
 *
 * The lists, from the computer's launch block (`InboxComposeLaunch.start_in`): "Runs in" offers the background and each
 * place that can start the agent, as Settings → Agents offers them (on that computer, or its setting; a place that is
 * its setting but not there now is listed and can't be picked; its setting not known yet is listed as there); a place
 * that can't start the agent is not listed. boat (a machine of the person's boat account) is listed while that computer
 * has it linked, for the agents it runs; an agent that can't start on that computer itself starts there only. Claude
 * cloud (claudeCloud.ts) is listed while that computer says so; when it can't start one, its row says why.
 */
import { inboxCloudWordsOn } from '@plannotator/core/inbox-cloud';
import { INBOX_START_IN_PLACES, type InboxComposeStartIn, type InboxStartIn, type InboxStartInPlace } from '@plannotator/core/inbox-types';
import { inboxOwnStartName, inboxOwnStartNothing, isInboxStartInOwn } from '@plannotator/core/inbox-types';
import { tildePath } from '../format';
import { CLAUDE_CLOUD, cloudFor, type ComposeStartIn } from './claudeCloud';

export const START_IN_NAMES: Readonly<Record<'inbox' | InboxStartInPlace | 'boat' | typeof CLAUDE_CLOUD, string>> = { inbox: 'In the background', orca: 'Orca', rex: 'Rex', t3: 'T3 Code', boat: 'boat', [CLAUDE_CLOUD]: 'Claude cloud' };

/** What New message calls `id`: a runtime's name, or a config.json start command's own name (`own:<name>`). */
export const startInName = (id: ComposeStartIn): string => (isInboxStartInOwn(id) ? inboxOwnStartName(id) : START_IN_NAMES[id]);

/** The runtime whose own places New message can list (null: the background, or a start command, with none). */
export const startInRuntime = (id: ComposeStartIn): InboxStartInPlace | null => (id === 'inbox' || id === 'boat' || id === CLAUDE_CLOUD || isInboxStartInOwn(id) ? null : id);

/** A coordinator runs on a computer, never on boat or Claude cloud; its workers may still start on boat. */
export const startInOnComputer = (block: InboxComposeStartIn | undefined): InboxComposeStartIn | undefined =>
  block?.boat || block?.claude_cloud ? { ...block, boat: undefined, claude_cloud: undefined } : block;

/** The rows for a start that has no setup sheet or pairing of its own (the Priority assistant's): never Claude cloud. */
export const startInRowsHere = (block: InboxComposeStartIn, agent: string): (StartInRow & { id: InboxStartIn })[] =>
  startInRows({ ...block, claude_cloud: undefined }, agent, null).filter((row): row is StartInRow & { id: InboxStartIn } => row.id !== CLAUDE_CLOUD);

/** boat runs `agent` there (that computer has boat linked). */
const onBoat = (block: InboxComposeStartIn | undefined, agent: string): boolean => !!block?.boat?.agents.includes(agent as never);
/** `agent` can't start on that computer itself, only on boat. */
const boatOnly = (block: InboxComposeStartIn | undefined, agent: string): boolean => onBoat(block, agent) && !!block?.boat?.only?.includes(agent as never);

/**
 * Whether `id` can start `agent` now on the computer whose block this is (the background always can). A place not
 * known yet (`here: null`: Rex not read since that Inbox started) counts as there when it is the setting, since a Send
 * to the setting tries it; otherwise it is not offered. A start command (config.json `inboxStarts`) takes any agent
 * while that computer lists it.
 */
export function startInUsable(block: InboxComposeStartIn | undefined, agent: string, id: ComposeStartIn): boolean {
  if (id === 'boat') return onBoat(block, agent);
  if (id === CLAUDE_CLOUD) {
    const cloud = cloudFor(block, agent);
    return !!cloud?.ready && cloud.pairings.length > 0;
  }
  if (boatOnly(block, agent)) return false;
  if (id === 'inbox') return true;
  if (isInboxStartInOwn(id)) return !!block?.own?.some((own) => own.id === id);
  const place = block?.places.find((p) => p.id === id);
  return !!place && there(place, block!) && takes(place, agent);
}

type Place = InboxComposeStartIn['places'][number];
const takes = (place: Place, agent: string) => (place.agents as readonly string[]).includes(agent);
const there = (place: Place, block: InboxComposeStartIn) => place.here === true || (place.here === null && block.default === place.id);

/** Where it starts with nothing picked: the computer's setting when it can start this agent there now, else the background (where it starts then). */
export function startInDefault(block: InboxComposeStartIn | undefined, agent: string): InboxStartIn {
  if (boatOnly(block, agent)) return 'boat';
  return block && startInUsable(block, agent, block.default) ? block.default : 'inbox';
}

/** One "Runs in" row: `note` is "default" or why it can't be picked (`off`). */
export interface StartInRow {
  id: ComposeStartIn;
  name: string;
  note: string | null;
  off: boolean;
}

/** The "Runs in" rows for `agent` on that computer (`machineName`: a linked one's name; null: this computer). */
export function startInRows(block: InboxComposeStartIn, agent: string, machineName: string | null): StartInRow[] {
  const notHere = `Not on ${machineName ?? 'this computer'}`;
  const cloud = cloudFor(block, agent);
  // An agent that isn't on that computer starts on boat only: the background says so, and nothing else here is offered.
  if (boatOnly(block, agent)) {
    return [
      { id: 'inbox', name: START_IN_NAMES.inbox, note: notHere, off: true },
      { id: 'boat', name: START_IN_NAMES.boat, note: null, off: false },
    ];
  }
  const rows: StartInRow[] = [{ id: 'inbox', name: START_IN_NAMES.inbox, note: block.default === 'inbox' ? 'default' : null, off: false }];
  for (const id of INBOX_START_IN_PLACES) {
    const place = block.places.find((p) => p.id === id);
    if (!place || !takes(place, agent) || (!there(place, block) && block.default !== id)) continue;
    const off = !there(place, block);
    rows.push({ id, name: START_IN_NAMES[id], note: off ? notHere : block.default === id ? 'default' : null, off });
  }
  if (onBoat(block, agent)) rows.push({ id: 'boat', name: START_IN_NAMES.boat, note: block.default === 'boat' ? 'default' : null, off: false });
  if (cloud) rows.push({ id: CLAUDE_CLOUD, name: START_IN_NAMES[CLAUDE_CLOUD], note: cloud.ready ? null : (cloud.blocked ? inboxCloudWordsOn(cloud.blocked, machineName) : null), off: !cloud.ready });
  // The person's own start commands, in config.json's order, after the runtimes: never the setting, always there.
  for (const own of block.own ?? []) rows.push({ id: own.id, name: own.name, note: null, off: false });
  return rows;
}

/** The menu is offered: the computer says where it can start, and somewhere besides the background is listed for this agent. */
export const startInOffered = (block: InboxComposeStartIn | undefined, agent: string | null): block is InboxComposeStartIn =>
  !!block && agent !== null && startInRows(block, agent, null).length > 1;

/** The right list: the one place each runtime starts a new session in today (null: the background, nothing to pick). */
export function startInPlace(id: ComposeStartIn, project: { name: string; root: string }, home: string | null): { cap: string; name: string; sub: string } | null {
  if (id === 'orca') return { cap: 'New chat in', name: project.name, sub: 'the folder’s workspace' };
  if (id === 'rex') return { cap: 'New tab in', name: project.name, sub: 'the Inbox’s session' };
  if (id === 't3') return { cap: 'New thread in', name: project.name, sub: tildePath(project.root, home) };
  return null;
}

/** The right list when there is nothing to pick: the background's words, or a start command's (`inboxOwnStartNothing`). */
export const startInNothing = (id: ComposeStartIn, machineName: string | null = null): string => (id === CLAUDE_CLOUD ? startInClaudeCloud(machineName) : isInboxStartInOwn(id) ? inboxOwnStartNothing(inboxOwnStartName(id)) : id === 'boat' ? START_IN_NOTHING_WINDOWLESS : START_IN_NOTHING);

/** Claude cloud's: where it works, and what its messages wait on. */
const startInClaudeCloud = (machineName: string | null) => `It works on claude.ai, from the project’s GitHub repository. Messages pass both ways while ${machineName ?? 'this computer'} is on.`;
/** The background's right list: nothing to pick. */
export const START_IN_NOTHING = 'Nothing to pick. It runs with no window; its line offers Open in Terminal.';
/** On boat: the same, without Open in Terminal (no terminal here reaches its machine). */
const START_IN_NOTHING_WINDOWLESS = 'Nothing to pick. It runs with no window.';

/** The button's accessible name (`place`: the place picked in that runtime, approval "starts-in-places"). */
export const startInButtonName = (id: ComposeStartIn, place?: string | null): string =>
  `${id === 'inbox' ? 'Starts in the background' : `Starts in ${startInName(id)}${place ? `, ${place}` : ''}`}, change where it runs`;
