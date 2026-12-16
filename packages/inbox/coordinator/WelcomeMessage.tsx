/**
 * A coordinator's first message (docs/agent-guides/inbox-coordinator.md, "The first message"): the Inbox draws it, the
 * same for every agent, with no model turn. It is answered as a question card in the chat is: change it, and the
 * chat's one Send sends it. Left alone, the defaults hold and the next Send settles it.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { automaticTot, pickedTot } from '../../shared/inbox/coordinator-tot';
import { whenTime } from '../format';
import { CoordinatorWelcome } from './CoordinatorWelcome';
import { coordinatorWrites } from './coordinatorStore';
import { useCoordinatorComputers } from './coordinatorComputers';
import { pendingWelcome, welcomeOf, type WelcomeValue } from './welcomeValue';
import { pickedWorkers, workerChoices } from './workerChoices';

export function WelcomeMessage({ coordinator, host, name, goal }: { coordinator: InboxCoordinator; host: string | null; name: string; goal: boolean }) {
  const asked = coordinator.welcome === 'pending';
  const [changing, setChanging] = useState(false);
  const [draft, setDraft] = useState<{ before: WelcomeValue; value: WelcomeValue } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const open = asked || changing;
  const computers = useCoordinatorComputers(true, coordinator.machine ?? null);
  const before = draft?.before ?? welcomeOf(coordinator);
  const value = draft?.value ?? before;
  const ready = workerChoices(computers, false).filter((worker) => !worker.problem);
  const said = (() => {
    if (!draft) return null;
    const lines: string[] = [];
    if (value.workers !== before.workers) {
      const picked = pickedWorkers(ready, value.workers);
      const names = [...new Set(ready.filter((worker) => picked.has(worker)).map((worker) => worker.name))];
      if (names.length) lines.push(`Use ${names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0]}.`);
    }
    if ((value.instructions ?? '') !== (before.instructions ?? '') && value.instructions?.trim()) lines.push(value.instructions.trim());
    return lines.length ? lines.join('\n\n') : null;
  })();
  const save = () => {
    if (saving.current) return saving.current;
    setError(null);
    saving.current = coordinatorWrites.welcome(coordinator.id, before, value, true)
      .then(() => { setDraft(null); setChanging(false); })
      .catch((e) => {
        setError(e instanceof Error ? e.message : 'Could not save these choices.');
        throw e;
      })
      .finally(() => { saving.current = null; });
    return saving.current;
  };
  useLayoutEffect(() => {
    const thread = coordinator.thread_id;
    if (!open) return;
    pendingWelcome.set(thread, { save, words: said });
  });
  useLayoutEffect(() => () => pendingWelcome.delete(coordinator.thread_id), [coordinator.thread_id, open]);

  return (
    <article className="ib-message" data-author="agent" data-co-reply="" data-co-first="" aria-label={name}>
      <div className="ib-co-byline"><bdi aria-hidden="true">{name}</bdi><span>{whenTime(coordinator.created_at)}</span></div>
      <div className="ib-msg">
        <div className="ib-body">
          <CoordinatorWelcome
            machine={coordinator.machine} computers={computers} tot={pickedTot(coordinator) ?? automaticTot(coordinator.thread_id, host)}
            value={value} onChange={(next) => setDraft({ before, value: next })} error={error}
            goal={goal} settled={!open} onEdit={() => setChanging(true)}
          />
        </div>
      </div>
    </article>
  );
}
