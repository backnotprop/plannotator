/**
 * Who a coordinator can be given to, for its Agent menu (CoordinatorAgent.tsx; docs/agent-guides/inbox-coordinator.md,
 * "Switching agents"): from the sessions read New message's To uses. The server checks each press again
 * (inbox-coordinator-switch.ts); these are the rows drawn. Pure.
 */
import { isInboxCloudHost } from '@plannotator/core/inbox-cloud';
import { isLiveEntry } from '../../shared/inbox/coordinator';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import type { ComposeSessionsModel } from '../api';
import { composeTargets, type ComposeTarget } from '../compose/model';

export interface RunningChoice {
  target: ComposeTarget;
  /** It works on one of this coordinator's threads (that thread's id): drawn, not to be picked, with the thread's name. */
  worksOn: string | null;
}

export type StartChoice = NonNullable<ComposeSessionsModel['launch']>['agents'][number];

/**
 * The running agents, in the read's order: not its own agent, another coordinator's or one at work for another, a cloud
 * agent, or one the Inbox cannot reach (its Inbox off). `live`: every coordinator not ended.
 */
export function runningChoices(model: Pick<ComposeSessionsModel, 'projects'>, coordinator: InboxCoordinator, live: readonly InboxCoordinator[]): RunningChoice[] {
  const others = live.filter((c) => c.id !== coordinator.id);
  const agents = new Set([coordinator.chat_agent?.session, ...others.map((c) => c.chat_agent?.session)]);
  const theirs = new Set(others.flatMap((c) => c.managed.filter(isLiveEntry).map((m) => m.thread_id)));
  const own = new Set(coordinator.managed.filter(isLiveEntry).map((m) => m.thread_id));
  return composeTargets(model.projects)
    .filter((t) => !agents.has(t.session) && !isInboxCloudHost(t.host) && !t.inbox_off && !t.started && !(t.last_thread && theirs.has(t.last_thread.id)))
    .map((target) => ({ target, worksOn: target.last_thread && own.has(target.last_thread.id) ? target.last_thread.id : null }));
}
