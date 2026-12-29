import { useEffect, useMemo, useRef, useState } from 'react';
import type { InboxThreadSwarm } from '@plannotator/core/inbox-swarm-types';
import { InboxHeldError, type TagMode } from '../api';
import { effectiveTagMode, type TagOption } from '../tags';
import { isNewAgent } from '../thread/newAgents';
import { useHeldWrite } from '../components/heldWrite';
import { useSwarmSwitch } from './swarmOn';
import { swarmApi } from './swarmApi';
import { linkedMachineFacts, machineOf } from '../inboxUrl';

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
  /** Its computer makes a swarm with the agents the reply starts. */
  starts: boolean;
}

/** Whether a thread with `agents` that adds `adding` reaches the two agents a swarm needs. */
export function swarmAddReaches(agents: readonly string[], adding: readonly string[]): boolean {
  return new Set([...agents, ...adding]).size >= 2;
}

/** The link while the line under the box offers it for these agents, else null. Send asks it too, so it makes only what the line says. */
export function swarmAddOffer(link: SwarmAddLink | undefined, tagged: readonly TagOption[], mode: TagMode): SwarmAddLink | null {
  if (!link) return null;
  const adds = tagged.filter((t) => !isNewAgent(t));
  const reaches = adds.length > 0 ? effectiveTagMode(adds, mode) === 'add' : link.starts;
  return reaches && swarmAddReaches(link.agents, (adds.length > 0 ? adds : tagged).filter((t) => !t.owner).map((t) => t.id)) ? link : null;
}

/**
 * The reply box's add line's link (Thread's composer): `link` while Swarm is on and the thread is not a swarm, else
 * undefined (the line is main's). `sent(makes)`, after a Send has landed: when the line said that Send makes a swarm,
 * the thread becomes one, then `changed` reads it again.
 */
export function useSwarmAddLink(
  thread: { thread_id: string; swarm?: InboxThreadSwarm },
  participants: readonly { session: string }[],
  changed: () => unknown,
  failed: (message: string) => void,
): { link: SwarmAddLink | undefined; sent: (makes: boolean, started?: boolean) => Promise<void> } {
  const on = useSwarmSwitch();
  const [armed, setArmed] = useState(false);
  const threadId = thread.thread_id;
  useEffect(() => setArmed(false), [threadId]);
  const shown = on && !thread.swarm;
  const at = useRef(threadId);
  at.current = threadId;
  const machine = machineOf(threadId);
  const starts = !machine || !!linkedMachineFacts(machine)?.marks.includes('swarm-starts');
  const agentsKey = participants.map((p) => p.session).join('\n');
  // Kept while nothing it says changes: Thread's composer memo lists it.
  const link = useMemo<SwarmAddLink | undefined>(() => (shown ? { armed, toggle: () => setArmed((was) => !was), agents: agentsKey ? agentsKey.split('\n') : [], starts } : undefined), [shown, armed, agentsKey, starts]);
  /** `started`: the reply started new agents, and asked for the swarm itself where its computer takes that. */
  const sent = async (makes: boolean, started = false) => {
    if (!makes) return;
    if (at.current === threadId) setArmed(false);
    if (started && starts) return;
    try {
      await swarmApi.start(threadId).catch((cause: unknown) => {
        // Held for a linked computer that is away: on its way, not failed (as Swarm's Remove); it applies when that one is back.
        if (!(cause instanceof InboxHeldError)) throw cause;
      });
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
  // Held for the thread's linked computer while it is away: the held status ("Waiting for Laptop…"), not an error.
  const held = useHeldWrite(setError);
  const press = async () => {
    if (busy || held.waiting) return;
    setBusy(true);
    setError(null);
    try {
      await swarmApi.start(threadId);
      await changed?.();
    } catch (cause) {
      held.say(cause, cause instanceof Error ? cause.message : String(cause), { delivered: () => void changed?.() });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ib-ss-foot" data-make-swarm="">
      <button
        type="button"
        className="ib-ss-make"
        aria-disabled={busy || held.waiting || undefined}
        onClick={(event) => {
          // The list's own click closes it: this press is the button's.
          event.stopPropagation();
          void press();
        }}
      >
        {MAKE_SWARM_WORDS}
      </button>
      {held.view(error, (text) => (
        <span className="ib-ss-make-err" role="alert">
          {text}
        </span>
      ))}
    </div>
  );
}
