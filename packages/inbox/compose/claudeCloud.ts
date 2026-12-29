/**
 * "Claude Code (Cloud)" in New thread's To: a new Claude Code session on claude.ai for a project's checkout, its own
 * row in "Start new" after Claude Code's. The computer's launch block says whether it can start one and through which
 * pairing (`start_in.claude_cloud`); with none set up yet, picking the row opens the one setup sheet
 * (useClaudeCloud.tsx). Where it can't start, the row says why and can't be picked.
 */
import { INBOX_CLOUD_PRESET_LABELS, inboxCloudWordsOn } from '@plannotator/core/inbox-cloud';
import { INBOX_START_IN_CLAUDE_CLOUD, type InboxCloudRepo, type InboxComposeClaudeCloud, type InboxComposeStartIn, type InboxDraft, type InboxStartIn } from '@plannotator/core/inbox-types';
import { machineOf } from '../inboxUrl';
import { cloudAt } from './cloudRepos';
import type { ComposeStart } from './model';

export const CLAUDE_CLOUD = INBOX_START_IN_CLAUDE_CLOUD;
/** Its name in To, the sidebar and the thread. */
export const CLAUDE_CLOUD_NAME = INBOX_CLOUD_PRESET_LABELS['claude-environment'];
/** What typing in To finds it by, besides its name. */
export const CLAUDE_CLOUD_WORDS = 'claude.ai/code';

/** What a new session starts in: the settings' places, and Claude cloud, which is only ever a pick in To. */
export type ComposeStartIn = InboxStartIn | typeof CLAUDE_CLOUD;
export type ClaudeCloudPairing = InboxComposeClaudeCloud['pairings'][number];

/** Claude cloud on one computer: the pairings a start can go through (none: not set up yet), and why it can't start. */
export interface ClaudeCloudOn {
  pairings: readonly ClaudeCloudPairing[];
  note: string | null;
  /** Where a session can start there (cloudRepos.ts). */
  repos?: readonly InboxCloudRepo[];
}

/** To's pick: the pairing it starts through (null: the computer's own). `last`: only the agent started last, so it gives way to Claude Code where the cloud can't start. */
export interface ClaudeCloudPick {
  pairing: string | null;
  /** The worktree picked for its branch; absent, the project's own folder. */
  checkout?: string;
  last?: true;
}

/**
 * Null: that computer never starts one. `made`: the pairing the setup sheet just made, until the computer's next read
 * lists it. `unfinished`: pairings whose setup was left before Done, which count as not set up.
 */
export function claudeCloudOn(block: InboxComposeStartIn | undefined, at: { phone: boolean; made: ClaudeCloudPairing | null; machineName: string | null; unfinished?: readonly string[] }): ClaudeCloudOn | null {
  const cloud = block?.claude_cloud;
  if (!cloud) return null;
  const listed = cloud.pairings.filter((p) => p.connected || !at.unfinished?.includes(p.session));
  const pairings = at.made && !listed.some((p) => p.session === at.made!.session) ? [...listed, at.made] : listed;
  const note = !cloud.ready ? inboxCloudWordsOn(cloud.blocked ?? 'It can’t start there now', at.machineName) : at.phone && pairings.length === 0 ? 'Set it up on a computer first' : null;
  return { pairings, note: note?.replace(/\.$/, '') ?? null };
}

/** The pairing a start goes through: the pick while it is there, else one already proven, else the first. */
export const cloudPairing = (pairings: readonly ClaudeCloudPairing[], picked: string | null): ClaudeCloudPairing | null =>
  pairings.find((p) => p.session === picked) ?? pairings.find((p) => p.connected) ?? pairings[0] ?? null;

/** To's rows on one computer: one, or one per environment when several are paired, each by its name. */
export function claudeCloudRows(on: ClaudeCloudOn): { name: string; pairing: string | null }[] {
  if (on.note !== null || on.pairings.length < 2) return [{ name: CLAUDE_CLOUD_NAME, pairing: on.pairings[0]?.session ?? null }];
  return on.pairings.map((p) => ({ name: p.name.startsWith('Claude Code') ? p.name : `${CLAUDE_CLOUD_NAME} · ${p.name}`, pairing: p.session }));
}

/** To's start with the pick on it, or as it is where that computer never starts one. */
export function claudeCloudStart<S extends ComposeStart>(start: S, pick: ClaudeCloudPick | undefined, on: ClaudeCloudOn | null): S {
  if (!pick || !on) return start;
  const pairing = cloudPairing(on.pairings, pick.pairing)?.session ?? null;
  const at = cloudAt(on.repos ?? [], start.project.id, pick.checkout);
  if (pick.last && (!pairing || on.note !== null || !at)) return start;
  return { ...start, name: claudeCloudRows(on).find((row) => row.pairing === pairing)?.name ?? CLAUDE_CLOUD_NAME, cloud: { pairing, ...(at?.checkout.folder ? { checkout: at.checkout.folder } : {}), at } };
}

/** The agent a "+" or Add agent asks for, as To's pick (`claude-cloud`: cloudSessions.ts `lastStartedAgent`); not one of `agents`: the first of them. */
export function claudeCloudAsked(asked: string | null, agents?: readonly { agent: string }[]): { agent: string; cloud?: ClaudeCloudPick } {
  const agent = asked === CLAUDE_CLOUD ? 'claude-code' : (asked ?? '');
  if (agents && !agents.some((a) => a.agent === agent)) return { agent: agents[0]!.agent };
  return asked === CLAUDE_CLOUD ? { agent, cloud: { pairing: null, last: true } } : { agent };
}

export const CLAUDE_CLOUD_PAGE = 'https://claude.ai/code';

/** What a draft of a Claude cloud start (Take back's, or a saved one) was starting: only Claude Code runs there. */
export function claudeCloudDraftStart(draft: Pick<InboxDraft, 'start_in' | 'project' | 'pairing' | 'checkout'> | null | undefined): { agent: string; projectId: string; machine: string | null; cloud: ClaudeCloudPick } | null {
  const project = draft?.start_in === CLAUDE_CLOUD ? draft.project?.id : null;
  return project ? { agent: 'claude-code', projectId: project, machine: machineOf(project), cloud: { pairing: draft!.pairing ?? null, ...(draft!.checkout ? { checkout: draft!.checkout } : {}) } } : null;
}
