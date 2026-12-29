/**
 * The reply box's start row (approval "reply to a brand-new session", option A "A row in the list"): when the session
 * a reply would go to has ended, the recipient list offers one more row, "+ [mark] New Claude Code session in ledger".
 * The same agent as the ended session, on the same machine, in the same folder, when that machine can start it (its
 * launch block lists it); else the first agent that machine can start; none, no row. Model and effort are that
 * machine's last choice. Picked, the reply goes with `to: { launch }` and starts that session (inbox-reply-launch.ts);
 * never by default. A reply to a super thread's event has no agent to get it, so its list offers the row too
 * (`eventStartOf`). Pure, for the tests.
 */
import { inboxPullRepoKey } from '@plannotator/core/inbox-types';
import type { InboxComposeLaunch, InboxSuperEventMeta, InboxThread } from '@plannotator/core/inbox-types';
import type { AskingSession } from '../components/ReplyRoute';
import type { RecipientRow } from '../replyRecipients';

/** The start row's id in the recipient choice (a draft keeps it with its `recipients`): never a session's. */
const START_PREFIX = 'new:';

/** Whether a recipient id is a start row's. */
export const isStartRow = (id: string | null | undefined): boolean => !!id && id.startsWith(START_PREFIX);

export interface ReplyStart {
  /** The list's row: chosen like any agent's, drawn as New message's start row. */
  row: RecipientRow;
  /** The reply route's `to` when it is chosen. */
  to: { launch: { agent: string; project_id?: string; scratch?: true; model?: string; effort?: string; primary_agent?: string } };
}

/** The folder a start or the saved line's Resume runs in, of that machine's projects, or null. */
function placeOf(block: InboxComposeLaunch, thread: InboxThread, asking: AskingSession) {
  // The ended session's own folder when it wrote from another one, else the thread's project.
  const own = asking.message.from_project?.root ?? null;
  const there = block.projects.filter((p) => p.exists);
  return (own ? there.find((p) => p.root === own) : undefined) ?? there.find((p) => p.id === thread.project.id || p.root === thread.project.root) ?? null;
}

/**
 * The start row a thread offers, or null: the asking session has not ended, starting agents is off there (no block),
 * no agent can start, or the folder is not one of that machine's projects. `asleep`: the thread's machine is away; the
 * row says it starts when it's back.
 */
export function replyStartOf(block: InboxComposeLaunch | null | undefined, thread: InboxThread, asking: AskingSession | null, asleep = false): ReplyStart | null {
  if (!block || !asking) return null;
  const agent = block.agents.find((a) => a.agent === asking.host) ?? block.agents[0];
  if (!agent) return null;
  const project = placeOf(block, thread, asking);
  return project ? startOf(agent, project.name, { project_id: project.id }, asleep) : null;
}

/**
 * The start row for a reply to a super thread's event (`event`), or null: the first agent the thread's machine can
 * start, in the project on the event's repository (of several, the thread's own, else the one last active), else the
 * thread's own project, else a new scratch folder. Never another project. Null too while that machine's remotes are
 * unread, and from an older Inbox, which starts no agent for such a reply (no `repos`).
 */
export function eventStartOf(block: InboxComposeLaunch | null | undefined, thread: InboxThread, event: InboxSuperEventMeta | null | undefined, asleep = false): ReplyStart | null {
  const agent = block?.agents[0];
  if (!block?.repos || !agent || !event) return null;
  const there = block.projects.filter((p) => p.exists);
  const repo = eventRepo(event);
  const onRepo = repo && Object.hasOwn(block.repos, repo) ? block.repos[repo]! : [];
  const own = there.find((p) => p.id === thread.project.id || p.root === thread.project.root);
  const project = own && onRepo.includes(own.id) ? own : (there.find((p) => onRepo.includes(p.id)) ?? own);
  return project ? startOf(agent, project.name, { project_id: project.id }, asleep) : startOf(agent, 'scratch', { scratch: true }, asleep);
}

/** The repository an event is about, as the launch block's `repos` names it, or null (another app's event, a digest). */
function eventRepo(event: InboxSuperEventMeta): string | null {
  const name = /^gh:([\w.-]+\/[\w.-]+)/.exec(event.key)?.[1] ?? /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)/.exec(event.url ?? '')?.[1];
  return name ? inboxPullRepoKey('github.com', name) : null;
}

function startOf(agent: InboxComposeLaunch['agents'][number], place: string, where: { project_id: string } | { scratch: true }, asleep: boolean): ReplyStart {
  const last = agent.choices?.last;
  const label = `New ${agent.name} session`;
  return {
    row: { session: `${START_PREFIX}${agent.agent}`, host: agent.agent, label, short: label, state: 'live', start: { project: place, asleep } },
    to: { launch: { agent: agent.agent, ...where, ...(last?.model ? { model: last.model } : {}), ...(last?.effort ? { effort: last.effort } : {}), ...(last?.primary_agent ? { primary_agent: last.primary_agent } : {}) } },
  };
}

/**
 * Whether the saved line offers Resume (compose/ResumeSession.tsx): that machine's agent for the ended session resumes
 * a session the Inbox never started (`adopts`: OpenCode, where a process list can be read), in one of its projects.
 */
export function savedResumeThere(block: InboxComposeLaunch | null | undefined, thread: InboxThread, asking: AskingSession | null): boolean {
  const author = asking?.message.author;
  if (!block || !asking || author?.kind !== 'agent' || !author.session) return false;
  return block.agents.some((a) => a.agent === asking.host && a.adopts) && placeOf(block, thread, asking) !== null;
}

/** The reply list's start row (replyStartOf, or eventStartOf for the super thread's `event` the words answer), and whether the saved line offers Resume (savedResumeThere). */
export function replyStartsOf(block: InboxComposeLaunch | null | undefined, thread: InboxThread, asking: AskingSession | null, asleep = false, event?: InboxSuperEventMeta | null): { start: ReplyStart | null; resume: boolean } {
  return { start: replyStartOf(block, thread, asking, asleep) ?? eventStartOf(block, thread, event, asleep), resume: savedResumeThere(block, thread, asking) };
}

/** Who a pick on a super thread's event leaves: nobody need get it, so the one chosen, picked again, is taken off. */
export function pickedOnEvent(picked: readonly string[], chosen: readonly string[]): readonly string[] {
  return picked.length === 1 && chosen.length === 1 && picked[0] === chosen[0] ? [] : picked;
}
