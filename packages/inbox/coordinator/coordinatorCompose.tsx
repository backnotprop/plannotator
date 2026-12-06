/**
 * New coordinator (docs/agent-guides/inbox-coordinator.md), only while the `coordinator` switch is on: the sidebar's
 * entry opens New message with a new agent session in To and the Coordinator chip pressed (`openNewCoordinator`).
 * Send starts the thread as New message always does, then makes it a coordinator through the same call as the thread's
 * "…" → "Make this a coordinator" (`coordinatorWrites.make`), and opens its chat. A To that cannot give a coordinator's
 * chat (a running session, another computer's agent) is refused before anything is sent, in the rules' own words
 * (packages/shared/inbox/coordinator.ts `chatRefusal`). A make that fails leaves the thread as an ordinary one: it
 * opens, and the toast says why. Compose keeps no draft for it, as New review keeps none: Escape leaves nothing.
 */
import { useState } from 'react';
import { chatRefusal } from '../../shared/inbox/coordinator';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';
import { openComposer } from '../compose/openComposer';

export const NEW_COORDINATOR = 'New coordinator';
/** The thread "…" menu's own words, the chip's Tip and name. */
const MAKE_COORDINATOR = 'Make this a coordinator';

/** The sidebar's New coordinator: New message, a new session of the agent the person started last in To, the chip on. */
export const openNewCoordinator = (): void => openComposer({ body: '', to: 'new', coordinator: true });

/**
 * Why this Send cannot be made a coordinator (null: it can): its thread must be started with an agent the Inbox
 * launches (`start`) on this computer (`start.machine` null), as `chatRefusal` reads a chat's root.
 */
export function coordinatorSendRefusal(start: { machine: string | null } | null): string | null {
  if (start?.machine) return chatRefusal(null)?.message ?? null;
  return chatRefusal({ id: 'new', thread_id: 'new', started_by_person: true, ...(start ? { launch: true } : {}) })?.message ?? null;
}

/** Compose's side of it: the chip (only when opened as New coordinator) and the check its Send makes. */
export function useCoordinatorCompose(asked: boolean | undefined) {
  const [on, setOn] = useState(!!asked);
  return {
    on: !!asked && on,
    refusal: (start: { machine: string | null } | null) => (asked && on ? coordinatorSendRefusal(start) : null),
    chip: asked ? <CoordinatorChip on={on} onToggle={() => setOn(!on)} /> : null,
  };
}

/** The Board chip's look: pressed, Send makes the thread a coordinator; unpressed, it is an ordinary New message. */
function CoordinatorChip(props: { on: boolean; onToggle: () => void }) {
  return (
    <Tip content={MAKE_COORDINATOR}>
      <button type="button" className="ib-cp-board" aria-pressed={props.on} aria-label={MAKE_COORDINATOR} data-compose-coordinator="" onClick={props.onToggle}>
        <span className="ib-cp-board-box" aria-hidden="true">
          {props.on && <Icon name="check" size={11} />}
        </span>
        Coordinator
      </button>
    </Tip>
  );
}
