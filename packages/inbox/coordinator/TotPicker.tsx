/** One radio group across the grids: the agents' icons (the face picker's, FaceFan.tsx), then the Tots. Picking even the automatic Tot keeps it through agent switches. */
import { Popover } from '@base-ui/react/popover';
import { useRef, useState, type KeyboardEvent } from 'react';
import { inboxMarkFaceHost, isInboxMarkFace } from '@plannotator/core/inbox-types';
import { AGENT_FACE_PICK, AGENT_TOTS, ORIGINAL_TOTS, PICTURE_FACE_PICK, type CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { Tip } from '../components/Tip';
import { keepAgentFace, machineKeepsFaces, useAgentTakesTiles } from '../agents/agentFaces';
import { useAgentFaceSources } from '../agents/faceArtLoad';
import { GLASS_FACES } from '../agents/faceChoices';
import { FanFace, fanChoiceLabel, fanChoiceOf, fanKinds, OWN_CHOICE, SETS_CHOICE, type FanChoice } from '../agents/FaceFan';
import { keptAgentFace, useAgentProjectTile, useProjectDefault, useShownAgentFace } from '../agents/projectFace';
import type { ChatFace } from './CoordinatorStillFace';
import { coordinatorWrites } from './coordinatorStore';
import { coordinatorPictureSrc, showsPicture } from './CoordinatorStillFace';
import { pickPictureFile, squarePicture } from './squarePicture';
import { composerToast } from '../compose/openComposer';
import { errorToast } from '../toastError';
import { closeTotPicker } from './totPick';
import { TotRig } from './TotRig';
import { TOT_ART, TOT_NAMES } from './totman';

type Choice = { kind: 'face'; f: FanChoice } | { kind: 'tot'; tot: CoordinatorTot } | { kind: 'picture' } | { kind: 'upload' };
const keyOf = (c: Choice) => (c.kind === 'tot' ? `tot:${c.tot}` : c.kind === 'face' ? `face:${c.f}` : c.kind);
export const UPLOAD_LABEL = 'Upload a picture…';
export const PICTURE_LABEL = 'Your picture';
const tots = (list: readonly CoordinatorTot[]): Choice[] => list.map((tot) => ({ kind: 'tot', tot }));

export function totPickerGroups(picture: boolean, project: boolean, agent: boolean): { label: string; grids: Choice[][] }[] {
  return [
    { label: 'Yours', grids: [[...(picture ? [{ kind: 'picture' } as Choice] : []), { kind: 'upload' }]] },
    ...(agent ? [{ label: 'Icons', grids: [fanKinds(false, project).map((f): Choice => ({ kind: 'face', f })), GLASS_FACES.map((f): Choice => ({ kind: 'face', f }))] }] : []),
    { label: 'Agents', grids: [tots(AGENT_TOTS)] },
    { label: 'Originals', grids: [tots(ORIGINAL_TOTS)] },
  ];
}

function uploadPicture(id: string): void {
  pickPictureFile((file) => {
    void squarePicture(file)
      .then((picture) => coordinatorWrites.picture(id, picture))
      .catch((cause) => composerToast(errorToast(cause, 'The picture did not change.'), 7000));
  });
}

/**
 * `shown`: the Tot its face draws now, null while the agent's own icon shows. `agent`: the chat's agent, whose icon the
 * first group sets (agentFaces.ts, sent to the computer it runs on). `onIcons`: "Sets" opens the agents'
 * icon dialog. `touch`: a finger's sizes. `finger`: a finger opened it.
 */
export function TotPicker({ coordinator, name, anchor, shown, agent, host, onIcons, touch, finger }: { coordinator: InboxCoordinator; name: string; anchor: HTMLElement; shown: CoordinatorTot | null; agent: ChatFace | null; host: string | null; onIcons: (place: 'own' | 'sets') => void; touch: boolean; finger: boolean }) {
  const id = agent?.id ?? null;
  const agentFace = useShownAgentFace(id);
  const projectDefault = useProjectDefault(id);
  const takesTiles = useAgentTakesTiles(id);
  const project = useAgentProjectTile(id) !== null && takesTiles;
  const sources = useAgentFaceSources(!!agent);
  const linked = coordinator.machine ?? null;
  const groups = totPickerGroups(!!coordinator.picture, project, !!agent && (!linked || machineKeepsFaces(linked)));
  const pictureSrc = coordinatorPictureSrc(coordinator);
  const pictured = !!showsPicture(coordinator);
  const flat = groups.flatMap((g) => g.grids.flat());
  const drawn = agentFace === 'project' && !project ? 'agent' : agentFace;
  const markHost = isInboxMarkFace(drawn) ? inboxMarkFaceHost(drawn) : (agent?.host ?? host);
  const checked = (c: Choice) => (pictured ? c.kind === 'picture' : c.kind === 'tot' ? c.tot === shown : c.kind === 'face' && !shown && fanChoiceOf(drawn) === c.f);
  // Where Tab and the first focus land: the one shown, else the first.
  const entry = Math.max(0, flat.findIndex(checked));
  const [active, setActive] = useState<CoordinatorTot | null>(null);
  const items = useRef<(HTMLButtonElement | null)[]>([]);
  const choose = (c: Choice) => {
    closeTotPicker();
    if (c.kind === 'upload') return uploadPicture(coordinator.id);
    if (c.kind === 'picture') {
      if (coordinator.tot !== PICTURE_FACE_PICK) void coordinatorWrites.tot(coordinator.id, PICTURE_FACE_PICK).catch(() => {});
      return;
    }
    if (c.kind === 'tot') {
      // Only a pick already kept is nothing to save: the automatic one, chosen, is kept from here on.
      if (c.tot !== coordinator.tot) void coordinatorWrites.tot(coordinator.id, c.tot).catch(() => {});
      return;
    }
    if (c.f === OWN_CHOICE || c.f === SETS_CHOICE) return onIcons(c.f);
    if (!agent) return;
    keepAgentFace({ ...agent, ...(linked ? { machine: linked } : {}) }, keptAgentFace(c.f, projectDefault));
    if (coordinator.tot !== AGENT_FACE_PICK) void coordinatorWrites.tot(coordinator.id, AGENT_FACE_PICK).catch(() => {});
  };
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const at = items.current.findIndex((el) => el === document.activeElement);
    if (at < 0) return;
    const last = flat.length - 1;
    // Each grid starts a fresh row. Clamp to the last icon of a short row.
    const vertical = (step: number) => {
      const columns = Number(getComputedStyle(event.currentTarget).getPropertyValue('--tot-columns')) || 6;
      const rows: number[][] = [];
      let index = 0;
      for (const grid of groups.flatMap((g) => g.grids)) {
        for (let i = 0; i < grid.length; i += columns) rows.push(grid.slice(i, i + columns).map((_, j) => index + i + j));
        index += grid.length;
      }
      const row = rows.findIndex((r) => r.includes(at));
      const next = rows[row + step];
      if (!next) return step > 0 ? last : 0;
      return next[Math.min(rows[row]!.indexOf(at), next.length - 1)]!;
    };
    const to = event.key === 'ArrowDown' ? vertical(1) : event.key === 'ArrowUp' ? vertical(-1)
      : ({ ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: last } as Record<string, number>)[event.key];
    if (to === undefined) return;
    event.preventDefault();
    items.current[Math.min(last, Math.max(0, to))]?.focus();
  };
  const label = (c: Choice) => (c.kind === 'tot' ? TOT_NAMES[c.tot] : c.kind === 'face' ? fanChoiceLabel(c.f, markHost) : c.kind === 'picture' ? PICTURE_LABEL : UPLOAD_LABEL);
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
            initialFocus={finger ? false : () => items.current[entry] ?? true}
            finalFocus={false}
            // Drawn inside the face, which sits in the sidebar entry's or the header's button: React hands the popup's
            // events up to them through the portal, and a choice must not open the chat.
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <div role="radiogroup" aria-label={`Icon for ${name}`} onKeyDown={onKeyDown}>
              {groups.map(({ label: group, grids }) => (
                <div key={group} role="group" aria-label={group} data-tot-group={group}>
                  <div className="ib-totpick-label" aria-hidden="true">{group}</div>
                  {grids.map((grid, g) => (
                    <div key={g} className="ib-totpick-grid">
                      {grid.map((c) => {
                        const at = flat.indexOf(c);
                        const tot = c.kind === 'tot' ? c.tot : null;
                        return (
                          <Tip key={keyOf(c)} content={label(c)} wide={false}>
                            <button
                              ref={(el) => void (items.current[at] = el)}
                              type="button"
                              role="radio"
                              aria-checked={checked(c)}
                              aria-label={label(c)}
                              tabIndex={at === entry ? 0 : -1}
                              className="ib-totpick-one"
                              data-tot={tot ?? undefined}
                              data-face-choice={c.kind === 'face' ? c.f : c.kind === 'tot' ? undefined : c.kind}
                              onPointerEnter={tot ? () => setActive(tot) : undefined}
                              onPointerDown={tot ? () => setActive(tot) : undefined}
                              onPointerCancel={() => setActive(null)}
                              onPointerLeave={() => setActive(null)}
                              onFocus={(e) => { if (tot && e.currentTarget.matches(':focus-visible')) setActive(tot); }}
                              onBlur={() => setActive((current) => (current === tot ? null : current))}
                              onClick={() => choose(c)}
                            >
                              {c.kind === 'picture' ? (
                                pictureSrc && <img className="ib-co-pic" alt="" draggable={false} src={pictureSrc} />
                              ) : c.kind === 'upload' ? (
                                <span className="am-fan-f" data-kind="own" aria-hidden="true"><span className="am-own-add" /></span>
                              ) : c.kind === 'face' ? (
                                <FanFace f={c.f} host={markHost} agent={id ?? undefined} face={drawn} sources={sources} />
                              ) : active === c.tot ? (
                                <TotRig tot={c.tot} preview />
                              ) : (
                                <img alt="" draggable={false} src={TOT_ART[c.tot]} />
                              )}
                            </button>
                          </Tip>
                        );
                      })}
                    </div>
                  ))}
                </div>
              ))}
            </div>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
