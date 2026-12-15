/**
 * A coordinator's Tot picker (docs/agent-guides/inbox-coordinator.md, "Its Tot"; the owner, 2026-12-14: "Add a Tot
 * picker to the coordinator, so you choose which crew member it is"). The twelve crew members on a plate over
 * the face it opened on (Base UI's Popover, portaled, so nothing under it moves), each moving as the chat's own Tot does
 * (the agent marks' moving layer, still under reduced motion), the one shown marked with a dot (none while a face picked
 * for its agent shows instead). Choosing the automatic one keeps it too. A choice is drawn at
 * once on every face of the coordinator and saved on its record (`POST …/coordinators/:id/tot`), so every window, phone
 * and linked computer shows it; refused, the one before comes back. A labelled radio group: arrows move (four to a row),
 * Home and End go to the ends, Enter or Space chooses; Escape, a press outside or a choice closes it. No shortcut.
 */
import { Popover } from '@base-ui/react/popover';
import { useRef, type KeyboardEvent } from 'react';
import { COORDINATOR_TOTS, type CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorWrites } from './coordinatorStore';
import { MovingTot } from './CoordinatorPresence';
import { closeTotPicker } from './totPick';
import { TOT_NAMES } from './totman';

const COLUMNS = 4;

/** `shown`: the Tot its face draws now, null while the agent's own face shows. `touch`: a finger's sizes. `finger`: a finger opened it. */
export function TotPicker({ coordinator, name, anchor, shown, touch, finger }: { coordinator: InboxCoordinator; name: string; anchor: HTMLElement; shown: CoordinatorTot | null; touch: boolean; finger: boolean }) {
  // Where Tab and the first focus land: the one shown, else the first.
  const entry = shown ?? COORDINATOR_TOTS[0];
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const choose = (tot: CoordinatorTot) => {
    closeTotPicker();
    // Only a pick already kept is nothing to save: the automatic one, chosen, is kept from here on.
    if (tot !== coordinator.tot) void coordinatorWrites.tot(coordinator.id, tot).catch(() => {});
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = items.current.findIndex((el) => el === document.activeElement);
    if (at < 0) return;
    const last = COORDINATOR_TOTS.length - 1;
    const to = ({ ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + COLUMNS, ArrowUp: at - COLUMNS, Home: 0, End: last } as Record<string, number>)[event.key];
    if (to === undefined) return;
    event.preventDefault();
    items.current[Math.min(last, Math.max(0, to))]?.focus();
  };
  return (
    <Popover.Root
      open
      onOpenChange={(open, details) => {
        // The finger that held the entry or header lifts on it after the picker opened: that press is the hold's own
        // (as the agents' face picker keeps a press on its mark), never an outside press that closes it.
        const held = anchor.closest<HTMLElement>('[data-tot-hold]') ?? anchor;
        if (open || (details.reason === 'outside-press' && details.event.target instanceof Node && held.contains(details.event.target))) return;
        closeTotPicker();
      }}
      modal={false}
    >
      <Popover.Portal container={anchor.closest<HTMLElement>('.pn-inbox') ?? undefined}>
        <Popover.Positioner className="ib-totpick-pos" anchor={anchor} side="bottom" align="start" sideOffset={8} collisionPadding={8}>
          <Popover.Popup
            className="ib-totpick"
            data-touch={touch ? '' : undefined}
            data-tot-picker={coordinator.id}
            // A finger's open puts no ring on the face shown (its dot says it); a pointer's or keys' open focuses it.
            initialFocus={finger ? false : () => items.current[COORDINATOR_TOTS.indexOf(entry)] ?? true}
            finalFocus={false}
            // Drawn inside the face, which sits in the sidebar entry's or the header's button: React hands the popup's
            // events up to them through the portal, and a choice must neither open the chat nor its recap.
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <div role="radiogroup" aria-label={`Tot for ${name}`} className="ib-totpick-grid" onKeyDown={onKeyDown}>
              {COORDINATOR_TOTS.map((tot, i) => (
                <button
                  key={tot}
                  ref={(el) => void (items.current[i] = el)}
                  type="button"
                  role="radio"
                  aria-checked={tot === shown}
                  aria-label={TOT_NAMES[tot]}
                  tabIndex={tot === entry ? 0 : -1}
                  className="ib-totpick-one"
                  data-tot={tot}
                  onClick={() => choose(tot)}
                >
                  <MovingTot tot={tot} seed={`${coordinator.thread_id}:${tot}`} size={touch ? 36 : 30} />
                </button>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
