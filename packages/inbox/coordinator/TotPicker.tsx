/** One radio group across two grids. Picking even the automatic Tot keeps it through agent switches. */
import { Popover } from '@base-ui/react/popover';
import { useRef, useState, type KeyboardEvent } from 'react';
import { AGENT_TOTS, ORIGINAL_TOTS, COORDINATOR_TOTS, type CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorWrites } from './coordinatorStore';
import { closeTotPicker } from './totPick';
import { TotRig } from './TotRig';
import { TOT_ART, TOT_NAMES } from './totman';

const groups = [
  { label: 'Agents', tots: AGENT_TOTS },
  { label: 'Originals', tots: ORIGINAL_TOTS },
] as const;

/** `shown`: the Tot its face draws now, null while the agent's own face shows. `touch`: a finger's sizes. `finger`: a finger opened it. */
export function TotPicker({ coordinator, name, anchor, shown, touch, finger }: { coordinator: InboxCoordinator; name: string; anchor: HTMLElement; shown: CoordinatorTot | null; touch: boolean; finger: boolean }) {
  // Where Tab and the first focus land: the one shown, else the first.
  const [active, setActive] = useState<CoordinatorTot | null>(null);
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
    // Each group starts a fresh row. Clamp to the last icon of a short row.
    const vertical = (step: number) => {
      const columns = Number(getComputedStyle(event.currentTarget).getPropertyValue('--tot-columns')) || 6;
      const rows = groups.flatMap(({ tots }) => {
        const result: CoordinatorTot[][] = [];
        for (let i = 0; i < tots.length; i += columns) result.push(tots.slice(i, i + columns));
        return result;
      });
      const current = COORDINATOR_TOTS[at]!;
      const row = rows.findIndex((r) => r.includes(current));
      const next = rows[row + step];
      if (!next) return step > 0 ? last : 0;
      return COORDINATOR_TOTS.indexOf(next[Math.min(rows[row]!.indexOf(current), next.length - 1)]!);
    };
    const to = event.key === 'ArrowDown' ? vertical(1) : event.key === 'ArrowUp' ? vertical(-1)
      : ({ ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: last } as Record<string, number>)[event.key];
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
            // events up to them through the portal, and a choice must not open the chat.
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <div role="radiogroup" aria-label={`Tot for ${name}`} onKeyDown={onKeyDown}>
              {groups.map(({ label, tots }) => (
                <div key={label} role="group" aria-label={label}>
                  <div className="ib-totpick-label" aria-hidden="true">{label}</div>
                  <div className="ib-totpick-grid">
                    {tots.map((tot) => (
                      <button
                        key={tot}
                        ref={(el) => void (items.current[COORDINATOR_TOTS.indexOf(tot)] = el)}
                        type="button"
                        role="radio"
                        aria-checked={tot === shown}
                        aria-label={TOT_NAMES[tot]}
                        title={TOT_NAMES[tot]}
                        tabIndex={tot === entry ? 0 : -1}
                        className="ib-totpick-one"
                        data-tot={tot}
                        onPointerEnter={() => setActive(tot)}
                        onPointerDown={() => setActive(tot)}
                        onPointerCancel={() => setActive(null)}
                        onPointerLeave={() => setActive(null)}
                        onFocus={e => { if (e.currentTarget.matches(':focus-visible')) setActive(tot); }}
                        onBlur={() => setActive(current => current === tot ? null : current)}
                        onClick={() => choose(tot)}
                      >
                        {active === tot ? <TotRig tot={tot} preview /> : <img alt="" draggable={false} src={TOT_ART[tot]} />}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
