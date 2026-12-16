import { useMemo } from 'react';
import type { InboxMessageWire, InboxRun } from '@plannotator/core/inbox-types';
import { useOutsideStops, useOutsideTurn } from '../data/runSteps';

/**
 * The run a thread's work line draws for an agent the Inbox did not start (server inbox-outside-steps.ts): at work since
 * its turn began, its steps under the thread's id. It is no launch: no Stop, no Try again, no command to attach.
 */
function outsideRunOf(threadId: string, turnAt: number): InboxRun {
  return {
    state: 'working',
    launch_id: threadId,
    agent: 'claude-code',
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

const CLAUDE_HOSTS = new Set(['claude-code', 't3']);

/** Whether a Claude Code agent (as itself, or as the T3 Code thread it runs in) has a part in the thread: only then is this computer or a linked one asked for its steps. */
const hasClaudeAgent = (messages: readonly InboxMessageWire[]): boolean =>
  messages.some((m) => (m.author.kind === 'agent' && CLAUDE_HOSTS.has(m.author.host ?? '')) || (m.to && CLAUDE_HOSTS.has(m.to.host)));

/** Whether that run's turn can be ended from here: its connection says so. */
export const useStoppable = (run: InboxRun | null, threadId: string, machine: string | null): boolean => useOutsideStops(threadId, machine) && run !== null;

/** That run while its agent works; null: none, or `on` is off (a launch's own line speaks, or the thread is out of sight). */
export function useOutsideRun(on: boolean, threadId: string, machine: string | null, feed: readonly InboxMessageWire[]): InboxRun | null {
  const turnAt = useOutsideTurn(on && hasClaudeAgent(feed) ? threadId : null, machine);
  return useMemo(() => (turnAt === null ? null : outsideRunOf(threadId, turnAt)), [threadId, turnAt]);
}
