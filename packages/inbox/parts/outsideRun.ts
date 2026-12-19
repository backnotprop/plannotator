import { useMemo } from 'react';
import type { InboxLaunchAgent, InboxMessageWire, InboxRun } from '@plannotator/core/inbox-types';
import { useOutsideTurn } from '../data/runSteps';

/**
 * The run a thread's work line draws for an agent the Inbox did not start (server inbox-outside-steps.ts): at work since
 * its turn began, its steps under the thread's id. It is no launch: no Stop, no Try again, no command to attach.
 */
function outsideRunOf(threadId: string, agent: InboxLaunchAgent, turnAt: number): InboxRun {
  return {
    state: 'working',
    launch_id: threadId,
    agent,
    project: '',
    folder: '',
    since: new Date(turnAt).toISOString(),
    again: false,
    stopped_by_person: false,
    cause: null,
    untrusted: false,
    attach_command: null,
  };
}

/** The hosts whose agents' steps reach the Inbox, and the agent each runs: Claude Code (as itself, or as the T3 Code thread it runs in), Pi, OpenCode, Codex (from its rollout file), Antigravity (through its hooks). */
const STEP_HOSTS: ReadonlyMap<string, InboxLaunchAgent> = new Map([['claude-code', 'claude-code'], ['t3', 'claude-code'], ['pi', 'pi'], ['opencode', 'opencode'], ['codex', 'codex'], ['antigravity', 'antigravity']]);

/** The newest agent in the thread that sends its steps: only with one is this computer or a linked one asked for them. */
function stepsAgentOf(messages: readonly InboxMessageWire[]): InboxLaunchAgent | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    const agent = (m.author.kind === 'agent' && STEP_HOSTS.get(m.author.host ?? '')) || (m.to && STEP_HOSTS.get(m.to.host));
    if (agent) return agent;
  }
  return null;
}

/** That run while its agent works; null: none, or `on` is off (a launch's own line speaks, or the thread is out of sight). */
export function useOutsideRun(on: boolean, threadId: string, machine: string | null, feed: readonly InboxMessageWire[]): InboxRun | null {
  const agent = useMemo(() => (on ? stepsAgentOf(feed) : null), [on, feed]);
  const turnAt = useOutsideTurn(agent ? threadId : null, machine);
  return useMemo(() => (turnAt === null || !agent ? null : outsideRunOf(threadId, agent, turnAt)), [threadId, agent, turnAt]);
}
