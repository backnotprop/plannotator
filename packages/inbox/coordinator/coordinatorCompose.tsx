/**
 * New coordinator (docs/agent-guides/inbox-coordinator.md), only while the `coordinator` switch is on: the sidebar's
 * entry opens New message with a new agent session in To and the Coordinator chip pressed (`openNewCoordinator`).
 * Send starts the thread as New message always does, then makes it a coordinator through the same call as the thread's
 * "…" → "Make this a coordinator" (`coordinatorWrites.make`), and opens its chat. A To that cannot give a coordinator's
 * chat (a running session, another computer's agent) is refused before anything is sent, in the rules' own words
 * (packages/shared/inbox/coordinator.ts `chatRefusal`). A make that fails leaves the thread as an ordinary one: it
 * opens, and the toast says why. Its words are kept as a draft as New message's are (Escape keeps them), the chip
 * with them (`InboxDraft.coordinator`): reopened while the switch is on, the draft is New coordinator again, its Send
 * makes the coordinator; off, it is a plain draft that keeps the field. To starts on this computer by default while the
 * chip is pressed; turned off, To starts as New message's would. With it pressed, compose never offers "Send to that
 * thread" (an old thread could not be made a coordinator by this Send).
 */
import { useState } from 'react';
import { chatRefusal } from '../../shared/inbox/coordinator';
import { Tip } from '../components/Tip';
import { Icon } from '../icons';
import { composerToast, openComposer } from '../compose/openComposer';
import type { ComposeSent } from '../compose/ComposeDialog';
import { useCoordinators } from './coordinatorStore';
import { makeSentCoordinator } from './makeSentCoordinator';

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

/** Only this computer's projects (a linked machine's agent cannot be a coordinator's chat), while `on`. */
export function localStartsOf<L extends { projects: readonly object[] }>(launch: L | undefined, on: boolean): L | undefined {
  return on && launch ? ({ ...launch, projects: launch.projects.filter((p) => !(p as { machine?: string | null }).machine) } as L) : launch;
}

/**
 * Compose's side of it: the chip (only when opened as New coordinator, or reopening a draft kept with it while the
 * switch is on; turned off, compose is a plain New message beside it), the check its Send makes, To's default start on
 * this computer while it is pressed (`starts`), what the draft keeps (`kept`, `draft`), and the make after a kept
 * draft's Send (`onSent`; New coordinator's own request makes it, composeRequestOf).
 */
export function useCoordinatorCompose(asked: boolean | undefined, keptOnDraft = false) {
  const switchOn = useCoordinators().on;
  const fromDraft = !asked && keptOnDraft && switchOn;
  const shown = !!asked || fromDraft;
  const [on, setOn] = useState(true);
  const pressed = shown && on;
  // Off, the field is kept as the draft had it: the switch on again, the draft is New coordinator again.
  const kept = pressed || (keptOnDraft && !switchOn);
  return {
    on: pressed,
    kept,
    draft: kept ? { coordinator: true as const } : {},
    refusal: (start: { machine: string | null } | null) => (pressed ? coordinatorSendRefusal(start) : null),
    starts: <L extends { projects: readonly object[] }>(launch: L | undefined) => localStartsOf(launch, pressed),
    onSent: (sent: ComposeSent) => {
      if (fromDraft && sent.coordinator) void makeSentCoordinator(sent.threadId, composerToast);
    },
    chip: shown ? <CoordinatorChip on={on} onToggle={() => setOn(!on)} /> : null,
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
