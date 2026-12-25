/**
 * A coordinator's first message (docs/agent-guides/inbox-coordinator.md, "The first message"): the Inbox draws it, the
 * same for every agent, with no model turn. It is answered as a question card in the chat is: change it, and the
 * chat's one Send sends it. Left alone, the defaults hold and the next Send settles it.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { useCloudAgentsOn } from '../cloud/cloudAgentsOn';
import { CoordinatorWelcome, type FirstGoal } from './CoordinatorWelcome';
import { coordinatorWrites } from './coordinatorStore';
import { chatFaceOf, CoordinatorPicture, showsPicture, StillFace, useChatAgent, useCoordinatorTot } from './CoordinatorStillFace';
import { useCoordinatorComputers } from './coordinatorComputers';
import { pendingWelcome, welcomeDrafts, welcomeOf, welcomeWords, type WelcomeDraft } from './welcomeValue';
import { workerChoices } from './workerChoices';

export function WelcomeMessage({ coordinator, host, name, goal }: { coordinator: InboxCoordinator; host: string | null; name: string; goal: FirstGoal }) {
  const [changing, setChanging] = useState(false);
  const [draft, setDraft] = useState<WelcomeDraft | null>(() => welcomeDrafts.get(coordinator.id) ?? null);
  const [error, setError] = useState<string | null>(null);
  const saving = useRef<Promise<void> | null>(null);
  const agent = chatFaceOf(useChatAgent(coordinator.thread_id), coordinator);
  const tot = useCoordinatorTot(coordinator.thread_id, coordinator, agent, host);
  const picture = showsPicture(coordinator);
  const computers = useCoordinatorComputers(true, coordinator.machine ?? null);
  const before = draft?.before ?? welcomeOf(coordinator);
  const value = draft?.value ?? before;
  // The same agents the card offers (WorkerPicker).
  const boat = useCloudAgentsOn() && (!value.cloud || value.cloud.providers.includes('boat'));
  const words = draft && welcomeWords(before, value, workerChoices(computers, boat).filter((worker) => !worker.problem));
  // Settled from another window while it is being changed here: it stays open with what the person wrote.
  const open = coordinator.welcome === 'pending' || changing || !!words;
  const keep = (next: WelcomeDraft | null) => {
    if (next) welcomeDrafts.set(coordinator.id, next);
    else welcomeDrafts.delete(coordinator.id);
    setDraft(next);
  };
  const save = () => {
    if (saving.current) return saving.current;
    setError(null);
    saving.current = coordinatorWrites.welcome(coordinator.id, before, value, true)
      .then(() => { keep(null); setChanging(false); })
      .catch((e) => {
        setError(e instanceof Error ? e.message : 'Could not save these choices.');
        throw e;
      })
      .finally(() => { saving.current = null; });
    return saving.current;
  };
  // Nothing changed: no save. The person's next message settles it where the chat lives (server inbox.ts).
  useLayoutEffect(() => {
    if (words) pendingWelcome.set(coordinator.thread_id, { save, words });
    else pendingWelcome.delete(coordinator.thread_id);
  });
  useLayoutEffect(() => () => pendingWelcome.delete(coordinator.thread_id), [coordinator.thread_id]);

  return (
    <article className="ib-message" data-author="agent" data-co-reply="" data-co-first="" aria-label={name}>
      <div className="ib-msg">
        <div className="ib-body">
          <CoordinatorWelcome
            machine={coordinator.machine} computers={computers} tot={tot ?? undefined}
            mark={picture ? <span className="ib-wc-mark ib-wc-pic"><CoordinatorPicture src={picture} size={44} /></span> : tot ? undefined : <span className="ib-wc-mark"><StillFace agent={agent} host={host} big /></span>}
            value={value} onChange={(next) => keep({ before, value: next })} error={error}
            goal={goal} settled={!open} onEdit={() => setChanging(true)}
          />
        </div>
      </div>
    </article>
  );
}
