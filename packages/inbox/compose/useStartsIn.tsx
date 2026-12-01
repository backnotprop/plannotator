import { useCallback, useEffect, useState } from 'react';
import type { InboxComposeStartIn, InboxStartIn } from '@plannotator/core/inbox-types';
import { startInDefault, startInOffered, startInPlace, startInRows, startInUsable } from './startIn';
import { RunsInWords, StartsInButton, StartsInMenu } from './StartsIn';

/**
 * New message's "Starts in" (startIn.ts). `start`: the new session To names (its agent, the computer's launch block's
 * `start_in`, that computer's name when it is a linked one, the project and that computer's home), null for a running
 * session or none. `kept`: the draft's own pick. A pick holds while the agent and computer in To can use it; once they
 * can't, it is dropped and the computer's setting stands again, with nothing asked. `running`: To names a running
 * session; the pick is dropped then too (a new session picked after it starts at the setting).
 */
export function useStartsIn(
  start: { agent: string; block: InboxComposeStartIn | undefined; machineName: string | null; project: { name: string; root: string }; home: string | null } | null,
  kept: InboxStartIn | null | undefined,
  phone: boolean,
  running = false,
) {
  const [picked, setPicked] = useState<InboxStartIn | null>(kept ?? null);
  const [open, setOpen] = useState(false);
  const offered = !!start && startInOffered(start.block, start.agent);
  const usable = !!start && !!picked && startInUsable(start.block, start.agent, picked);
  // The agent or computer changed to one that can't use the pick (its block read), or To is a running session now:
  // the setting stands again.
  useEffect(() => {
    if (picked && ((!start && running) || (start?.block && !startInUsable(start.block, start.agent, picked)))) setPicked(null);
  }, [start?.agent, start?.block, picked, running, !start]);
  const chosen: InboxStartIn = start && usable ? picked! : start ? startInDefault(start.block, start.agent) : 'inbox';
  const close = useCallback(() => setOpen(false), []);
  return {
    open: offered && open,
    close,
    /** The pick, for the draft (a pick the agent in To can't use is dropped as soon as the block says so). */
    kept: picked,
    /** `to.launch.start_in`: only a pick; none, and the computer's setting decides as before. */
    send: offered && usable ? { start_in: picked! } : {},
    button: (className: string) => (offered ? <StartsInButton id={chosen} open={open} className={className} onToggle={() => setOpen((was) => !was)} /> : null),
    menu: () =>
      offered && open && start?.block ? (
        <StartsInMenu rows={startInRows(start.block, start.agent, start.machineName)} chosen={chosen} place={startInPlace(chosen, start.project, start.home)} phone={phone} onPick={setPicked} onClose={close} />
      ) : null,
    /** A running session in To: where it runs, only when the Inbox knows (Rex's place line); nothing otherwise. */
    runsIn: (line: string | null | undefined) => (!start && line ? <RunsInWords line={line} /> : null),
  };
}
