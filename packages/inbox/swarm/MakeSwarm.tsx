import { useEffect, useMemo, useRef, useState } from 'react';
import type { InboxThreadSwarm } from '@plannotator/core/inbox-swarm-types';
import type { TagMode } from '../api';
import { useSwarmSwitch } from './swarmOn';
import { swarmApi } from './swarmApi';

/**
 * Make this a swarm (docs/agent-guides/inbox-swarm.md, "Turning a thread into a swarm"): a thread under way with two or
 * more agents becomes a swarm, with no plan step (`POST threads/:id/swarm/start`, inbox-swarm-convert.ts). Two places
 * offer it, only while Swarm is on and the thread is not a swarm: the foot of the opened "N sessions" list
 * (`MakeSwarmFoot`), and the reply box's line that adds an agent ("Adds Pi to this thread · … · Make this a swarm",
 * `useSwarmAddLink`), where Send then adds the agent and makes the swarm. No confirmation, no shortcut. Once it is a
 * swarm, the summary row and the Ghost button take over, as for any swarm.
 */

/** The words of the one quiet link, in both places. */
export const MAKE_SWARM_WORDS = 'Make this a swarm';
/** The add line once the link is pressed: "Adds Pi to this thread and makes it a swarm · Ask instead · Just add". */
export const SWARM_ADD_AFTER = ' and makes it a swarm';
export const SWARM_ADD_UNDO = 'Just add';

/** The add line's state: whether Send makes the swarm too, and the agents the thread holds now. */
export interface SwarmAddLink {
  armed: boolean;
  toggle: () => void;
  /** The thread's agents now: with the agents being added, two or more offer the link. */
  agents: readonly string[];
}

/** Whether a thread with `agents` that adds `adding` reaches the two agents a swarm needs. */
export function swarmAddReaches(agents: readonly string[], adding: readonly string[]): boolean {
  return new Set([...agents, ...adding]).size >= 2;
}

/**
 * The reply box's add line's link (Thread's composer): `link` while Swarm is on and the thread is not a swarm, else
 * undefined (the line is main's). `sent(mode)`, after a Send has landed: when the link was pressed and that Send added
 * the agents, the thread becomes a swarm, then `changed` reads it again.
 */
export function useSwarmAddLink(
  thread: { thread_id: string; swarm?: InboxThreadSwarm },
  participants: readonly { session: string }[],
  changed: () => unknown,
  failed: (message: string) => void,
): { link: SwarmAddLink | undefined; sent: (mode: TagMode) => Promise<void> } {
  const on = useSwarmSwitch();
  const [armed, setArmed] = useState(false);
  const threadId = thread.thread_id;
  useEffect(() => setArmed(false), [threadId]);
  const shown = on && !thread.swarm;
  const armedRef = useRef(armed);
  armedRef.current = armed && shown;
  const agentsKey = participants.map((p) => p.session).join('\n');
  // Kept while nothing it says changes: Thread's composer memo lists it.
  const link = useMemo<SwarmAddLink | undefined>(() => (shown ? { armed, toggle: () => setArmed((was) => !was), agents: agentsKey ? agentsKey.split('\n') : [] } : undefined), [shown, armed, agentsKey]);
  const sent = async (mode: TagMode) => {
    if (!armedRef.current || mode !== 'add') return;
    setArmed(false);
    try {
      await swarmApi.start(threadId);
      await changed();
    } catch (cause) {
      failed(cause instanceof Error ? cause.message : String(cause));
    }
  };
  return { link, sent };
}

/** The opened "N sessions" list's foot: one quiet line. Its press makes the swarm, then the thread is read again. */
export function MakeSwarmFoot({ threadId, changed }: { threadId: string; changed?: () => unknown }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const press = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      await swarmApi.start(threadId);
      await changed?.();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ib-ss-foot" data-make-swarm="">
      <button
        type="button"
        className="ib-ss-make"
        aria-disabled={busy || undefined}
        onClick={(event) => {
          // The list's own click closes it: this press is the button's.
          event.stopPropagation();
          void press();
        }}
      >
        {MAKE_SWARM_WORDS}
      </button>
      {error && (
        <span className="ib-ss-make-err" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
