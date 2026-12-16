import type { InboxRun } from '@plannotator/core/inbox-types';
import { inboxLaunchedSession } from '@plannotator/core/inbox-run-line';

/**
 * Whether the thread's run line speaks: it speaks for the session the launch started. Words "your reply starts it
 * again" and "your reply is waiting" are not about a reply waiting on another session, or a root that moved: that
 * reply's own line says. An own start's line (`run.own`) always speaks: its thread has one agent.
 */
export function runLineSpeaks(run: InboxRun | null | undefined, replySession: string | null, launchedAt: Parameters<typeof inboxLaunchedSession>[0]): boolean {
  if (!run || run.own) return true;
  if (run.state !== 'stopped' && run.state !== 'missing') return true;
  return replySession === inboxLaunchedSession(launchedAt);
}
