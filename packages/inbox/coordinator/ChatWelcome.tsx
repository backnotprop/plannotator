import { SetupComputers } from './InitialSetup';
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { automaticTot, pickedTot } from '../../shared/inbox/coordinator-tot';
import { CoordinatorWelcome } from './CoordinatorWelcome';
import { coordinatorWrites } from './coordinatorStore';
import { pendingWelcome, welcomeOf, type WelcomeValue } from './welcomeValue';

export function ChatWelcome({ coordinator, host, setup = false }: {
  coordinator: InboxCoordinator;
  host: string | null;
  setup?: boolean;
}) {
  const computers = useContext(SetupComputers);
  const pending = !setup && coordinator.welcome === 'pending';
  const [draft, setDraft] = useState<{ before: WelcomeValue; value: WelcomeValue } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const saving = useRef<Promise<void> | null>(null);
  const close = () => {
    setDraft(null);
    setError(null);
    requestAnimationFrame(() => button.current?.focus({ preventScroll: true }));
  };
  const save = () => {
    if (saving.current) return saving.current;
    const before = draft?.before ?? welcomeOf(coordinator);
    setBusy(true);
    setError(null);
    saving.current = coordinatorWrites.welcome(coordinator.id, before, draft?.value ?? before, !!coordinator.welcome)
      .then(close)
      .catch((e) => {
        setError(e instanceof Error ? e.message : 'Could not save these choices.');
        throw e;
      })
      .finally(() => { saving.current = null; setBusy(false); });
    return saving.current;
  };
  useLayoutEffect(() => {
    if (!pending || !draft) return;
    const thread = coordinator.thread_id;
    pendingWelcome.set(thread, save);
    return () => { if (pendingWelcome.get(thread) === save) pendingWelcome.delete(thread); };
  });
  if (!setup && !coordinator.welcome) return null;
  if (!pending && !draft) {
    return (
      <button ref={button} type="button" className={setup ? 'ib-co-btn' : 'ib-co-fold'} data-welcome-open="" aria-expanded="false"
        onClick={() => { const before = welcomeOf(coordinator); setDraft({ before, value: before }); }}>
        {setup ? 'Open welcome card' : 'Coordinator setup · Edit'}
      </button>
    );
  }
  const before = draft?.before ?? welcomeOf(coordinator);
  return (
    <CoordinatorWelcome
      computers={pending ? computers : undefined} machine={coordinator.machine} tot={pickedTot(coordinator) ?? automaticTot(coordinator.thread_id, host)}
      value={draft?.value ?? before} onChange={(value) => setDraft({ before, value })}
      onBegin={() => void save().catch(() => {})} onCancel={close} editing={!pending} busy={busy} error={error}
    />
  );
}
