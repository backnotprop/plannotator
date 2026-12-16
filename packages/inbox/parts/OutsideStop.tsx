import { useState } from 'react';
import { RunStop } from '../components/RunStop';
import { stopOutsideTurn } from '../data/runSteps';

const TIP = 'Stops what it is doing. The session stays open.';

/** Stop for a session the Inbox did not start: ends its turn and the command that turn runs. It goes with the line once the session says the turn ended. */
export function OutsideStop({ threadId, machine, onError }: { threadId: string; machine: string | null; onError: (words: string | null) => void }) {
  const [busy, setBusy] = useState(false);
  const stop = async () => {
    setBusy(true);
    onError(null);
    try {
      await stopOutsideTurn(threadId, machine);
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : 'It did not stop. Stop it in its terminal.');
    } finally {
      setBusy(false);
    }
  };
  return <RunStop tip={TIP} disabled={busy} onStop={() => void stop()} />;
}
