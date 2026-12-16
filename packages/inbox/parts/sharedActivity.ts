import type { InboxSubagentView } from '@plannotator/core/inbox-subagents';
import type { InboxRunStep } from '@plannotator/core/inbox-run-steps';
import { runAction } from './runAction';

export const isWorking = (one: InboxSubagentView) => one.state === 'working' || one.state === 'waiting';

export interface Activity {
  key: string;
  name: string;
  words: string;
  at: number;
  step: number;
}

/** Only the newest step per worker crosses the wire. A changed count gives an
 * observation time on older hosts, where the step has no clock of its own.
 * Never treat a detail update or an unchanged poll as a new action. */
export function activities(all: readonly InboxSubagentView[], previous: ReadonlyMap<string, Activity>, now: number) {
  const next = new Map<string, Activity>();
  const names = new Map<string, number>();
  for (const one of all) {
    if (!isWorking(one)) continue;
    const num = (names.get(one.name) ?? 0) + 1;
    names.set(one.name, num);
    const before = previous.get(one.key);
    const words = one.state === 'waiting' ? 'Waiting' : one.doing ? runAction(one.doing) : 'Working';
    const stamp = one.doing && 'at' in one.doing && typeof one.doing.at === 'number' ? one.doing.at : null;
    const at = stamp ?? (!before ? one.started_at : before.step === one.steps && before.words === words ? before.at : now);
    next.set(one.key, { key: one.key, name: num > 1 ? `${one.name} (${num})` : one.name, words, at, step: one.steps });
  }
  return next;
}

/** Break a tie in a single snapshot by the least recently displayed worker.
 * The same snapshot never rotates by itself. */
export function newestAction(workers: ReadonlyMap<string, Activity>, parent: InboxRunStep | undefined, shown: ReadonlyMap<string, number>) {
  let latest: Activity | undefined;
  for (const one of workers.values()) {
    if (!latest || one.at > latest.at) latest = one;
    else if (one.at === latest.at) {
      // A batch often arrives together. Prefer a concrete step to a placeholder.
      if (!!one.step !== !!latest.step) {
        if (one.step) latest = one;
      } else if ((shown.get(one.key) ?? 0) < (shown.get(latest.key) ?? 0)) latest = one;
    }
  }
  return latest && (!parent || latest.at >= parent.at) ? latest : undefined;
}
