/**
 * "Claude cloud" in New message's "Starts in": a Claude Code session on claude.ai/code, for a project folder. The
 * computer's launch block says whether it can start one and through which pairing (`start_in.claude_cloud`); with no
 * pairing yet, choosing it opens the one setup sheet (ClaudeCloudSetup.tsx).
 */
import { INBOX_START_IN_CLAUDE_CLOUD, type InboxComposeClaudeCloud, type InboxComposeStartIn, type InboxDraft, type InboxStartIn } from '@plannotator/core/inbox-types';
import type { InboxCloudSetup } from '@plannotator/core/inbox-cloud';
import { machineOf } from '../inboxUrl';

export const CLAUDE_CLOUD = INBOX_START_IN_CLAUDE_CLOUD;

/** What New message can start in: the settings' places, and Claude cloud, which is only ever a pick. */
export type ComposeStartIn = InboxStartIn | typeof CLAUDE_CLOUD;
export type ClaudeCloudPairing = InboxComposeClaudeCloud['pairings'][number];

/**
 * The block as this message can use it: Claude cloud works on a project's folder, and only a computer can set it up.
 * `made`: the pairing the setup sheet just made, until the computer's next read lists it.
 */
export function startInBlockFor(block: InboxComposeStartIn | undefined, at: { listable: boolean; phone: boolean; made: ClaudeCloudPairing | null }): InboxComposeStartIn | undefined {
  const cloud = block?.claude_cloud;
  if (!block || !cloud) return block;
  const pairings = at.made && !cloud.pairings.some((p) => p.session === at.made!.session) ? [...cloud.pairings, at.made] : cloud.pairings;
  const blocked = !cloud.ready ? (cloud.blocked ?? 'It can’t start there now') : !at.listable ? 'Needs a project folder' : at.phone && pairings.length === 0 ? 'Set it up on a computer first' : null;
  return { ...block, claude_cloud: { agents: cloud.agents, pairings, ready: blocked === null, ...(blocked ? { blocked: blocked.replace(/\.$/, '') } : {}) } };
}

export const cloudFor = (block: InboxComposeStartIn | undefined, agent: string): InboxComposeClaudeCloud | null => ((block?.claude_cloud?.agents as readonly string[] | undefined)?.includes(agent) ? block!.claude_cloud! : null);

/** The pairing a start goes through: the pick while it is there, else one already proven, else the first. */
export const cloudPairing = (cloud: InboxComposeClaudeCloud | null, picked: string | null): ClaudeCloudPairing | null =>
  cloud?.pairings.find((p) => p.session === picked) ?? cloud?.pairings.find((p) => p.connected) ?? cloud?.pairings[0] ?? null;

export const CLAUDE_CLOUD_PAGE = 'https://claude.ai/code';
export type ClaudeCloudSteps = Extract<InboxCloudSetup, { kind: 'steps' }>['steps'];

/** What a draft of a Claude cloud start (Take back's, or a saved one) was starting: only Claude Code runs there. */
export function claudeCloudDraftStart(draft: Pick<InboxDraft, 'start_in' | 'project'> | null | undefined): { agent: string; projectId: string; machine: string | null } | null {
  const project = draft?.start_in === CLAUDE_CLOUD ? draft.project?.id : null;
  return project ? { agent: 'claude-code', projectId: project, machine: machineOf(project) } : null;
}
