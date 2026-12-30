import { memo, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type PointerEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { inboxMarkFaceHost, isInboxMarkFace, type InboxAgent } from '@plannotator/core/inbox-types';
import { HostMark } from '../icons';
import { keepAgentFace, useAgentFace } from './agentFaces';
import { agentFaceSources, loadAgentFaceArt } from './faceArtLoad';
import type { AgentFace } from './faceChoices';
import { FAN_DWELL_MS, FAN_PRESS_MS, FaceFan, type FaceSources, type FanOpenedBy } from './FaceFan';
import type { AgentIconPlace } from './AgentIconDialog';
import { AgentIconDialog } from './agentIconDialogLazy';
import { agentFaceArtReady, agentRigOf, mountAgentMark, showAgentFace, unmountAgentMark } from './motion';
import { ProjectTile, keptAgentFace, shownAgentFace, useAgentProjectTile, useProjectDefault } from './projectFace';
import { RexMark, useRexMarkOf, type ShownMark } from './rexMark';
import { AgentPlaceBadge, placeSuffix, type AgentPlace } from './placeMark';
import { useKeyboardOn } from '../components/keyboardOn';
import { useMarkHost } from './ohMyPiMark';

export { loadAgentFaceArt } from './faceArtLoad';

/**
 * An agent's animated mark (motion.ts), 24 px, with no tile: always alive, the same whatever the agent is doing, its
 * own life seeded by the agent's id. It is a button of its own beside the row's (the row's click opens the thread;
 * this one never does): a click, a tap, the pointer resting on it, Enter or Space, or a long press on a touch screen
 * opens the picker (FaceFan.tsx) with every face, the Glass colours among them. A click never changes the face; a
 * second click on the mark closes the picker.
 * The face is kept for that agent until changed (agentFaces.ts), and every other icon of it shows it too. A host
 * with no rig shows its plain mark, moved as a whole, and has the same faces. `agent`: the sessions it is (absent:
 * only its id), so its threads' icons find the face.
 *
 * `picks` (approval "inbox-linked-marks"): `shared` for a linked machine's agent, whose face lives there: the
 * built-in faces and every set (where that machine keeps no copy of a fetched set, the face draws as the agent's own
 * mark there), never "Your own…" (its picture stays on this computer); `none` for one
 * whose machine takes no face from here: the mark alone, and a press on it is the row's.
 */
export type AgentMarkPicks = 'all' | 'shared' | 'none';

/**
 * The mark's size on the marks' scale (inbox.css `--ib-mark-N`): 24 everywhere, 44 on the list's Agents view
 * (agentsView/). The same mark at either size: the same rig, faces, motion and picker, every place in step through
 * the kept face (agentFaces.ts); the picker's plate grows with it (FaceFan.tsx).
 */
export type AgentMarkSize = 24 | 44;

const onStatusMark = (event: PointerEvent) => event.target instanceof Element && event.target.closest('.ib-rxm') !== null;

/** The sidebar's status mark: its words show while its face button has keyboard focus too (keyboardOn.ts). */
function SideRexMark({ mark, seed, button }: { mark: ShownMark; seed: string; button: RefObject<HTMLButtonElement | null> }) {
  return <RexMark mark={mark} seed={seed} size={24} side open={useKeyboardOn(button)} />;
}

export const AgentMark = memo(function AgentMark({
  id,
  host: ownHost,
  name,
  agent,
  picks = 'all',
  statusMarks = false,
  size = 24,
  place,
}: {
  id: string;
  host: string | null;
  name: string;
  agent?: Pick<InboxAgent, 'id' | 'session' | 'continues'>;
  picks?: AgentMarkPicks;
  /** The sidebar's Agents list alone: its status mark (the "Agent status" ones while the setting is on, rexMark.tsx `useRexMarkOf`). */
  statusMarks?: boolean;
  size?: AgentMarkSize;
  /** The place badge on the corner takes turns with the status. */
  place?: AgentPlace | null;
}) {
  const ref = useRef<HTMLSpanElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const [plain, setPlain] = useState<HTMLElement | null>(null);
  const kept = useAgentFace(id);
  // Started in Rex: its pane's status on the mark's corner (rexMark.tsx); any other agent: none.
  const rexMark = useRexMarkOf(statusMarks ? (agent?.session ?? id) : null, true);
  // Its corner mark is drawn for the 24 px mark only.
  const status = rexMark && size === 24 ? <SideRexMark mark={rexMark} seed={id} button={button} /> : null;
  const corner = <AgentPlaceBadge place={place}>{status}</AgentPlaceBadge>;
  // Agent icons "From the project name" (Settings → Rows): no face picked draws the project's tile (projectFace.tsx).
  const projectDefault = useProjectDefault(id);
  const shown = shownAgentFace(kept, projectDefault);
  // Another host's mark (`mark:<host>`): drawn as that host's own mark, its rig and all, here and in the picker.
  // An Oh My Pi session (host `pi`): Oh My Pi's own mark, which has no rig, so it moves as a whole (ohMyPiMark.ts).
  const markHost = useMarkHost(ownHost, id) ?? null;
  const host = isInboxMarkFace(shown) ? inboxMarkFaceHost(shown) : markHost;
  const face = isInboxMarkFace(shown) ? 'agent' : shown;
  // The project's tile is a still in the mark's place; with nothing to draw, the agent's own mark, alive as ever.
  const project = useAgentProjectTile(face === 'project' ? id : null);
  const tiled = face === 'project' && project !== null;
  // What the mark draws: under the setting, an agent whose project has nothing to draw shows (and the picker checks) its own mark.
  const drawn = face === 'project' && !tiled ? 'agent' : face;
  const moving = face === 'project' || face === 'mark' ? 'agent' : face;
  const rig = agentRigOf(host);
  const clicked = useRef(false);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPlain(mountAgentMark(el, { rig, face: 'agent', size, seed: id }));
    return () => {
      setPlain(null);
      unmountAgentMark(el);
    };
  }, [rig, id, size]);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const withMotion = clicked.current;
    if (moving === 'agent' || moving.startsWith('own:') || moving.startsWith('set:') || agentFaceArtReady()) {
      showAgentFace(el, moving, withMotion);
      return;
    }
    let live = true;
    loadAgentFaceArt().then(
      () => {
        if (live) showAgentFace(el, moving, withMotion);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [moving, rig, id]);

  // The picker: opened by a rest of the pointer, a key or a long press; mounted from its first opening on.
  const [fan, setFan] = useState<{ open: boolean; by: FanOpenedBy } | null>(null);
  const [sources, setSources] = useState<FaceSources | null>(agentFaceSources);
  const dwell = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const pressed = useRef(false);
  // Just closed: the pointer resting where it was (the fan's plate gone from under it) opens nothing until it moves.
  const quiet = useRef(false);
  // Closed by a click on the mark: nothing opens again until the pointer leaves it.
  const held = useRef(false);
  // The fan was opened, or kept, by a click: the next click on the mark closes it. One opened by a rest of the pointer
  // is kept by a click (the click that the rest beat), not closed.
  const sticky = useRef(false);
  // The kind of pointer of the last press: a tap opens the finger's fan.
  const pointer = useRef<string>('mouse');
  useEffect(
    () => () => {
      clearTimeout(dwell.current);
      if (press.current) clearTimeout(press.current.timer);
    },
    [],
  );
  const openFan = (by: FanOpenedBy, byClick = false) => {
    clearTimeout(dwell.current);
    sticky.current = byClick;
    setFan({ open: true, by });
    if (agentFaceSources()) setSources(agentFaceSources());
    else
      loadAgentFaceArt().then(
        () => setSources(agentFaceSources()),
        () => {},
      );
  };
  const closeFan = (hold = false) => {
    quiet.current = true;
    sticky.current = false;
    if (hold) held.current = true;
    clearTimeout(dwell.current);
    setFan((was) => (was ? { ...was, open: false } : was));
  };
  // "Your own…" and "Sets": the fan's last two inner places open the agent icon dialog in the middle of the window
  // (AgentIconDialog.tsx). The face takes focus first, so the dialog gives it back when it closes.
  const [dialog, setDialog] = useState<AgentIconPlace | null>(null);
  const openDialog = (place: AgentIconPlace) => {
    closeFan();
    button.current?.focus({ preventScroll: true });
    setDialog(place);
  };
  const choose = (next: AgentFace) => {
    clicked.current = true;
    keepAgentFace(agent ?? id, keptAgentFace(next, projectDefault));
    closeFan();
  };
  const endPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };

  // A click on the mark (or on the fan's plate over it, FaceFan.tsx) opens the picker, or closes the one it opened.
  const toggle = (by: FanOpenedBy) => {
    clearTimeout(dwell.current);
    if (!fan?.open) return openFan(by, true);
    if (sticky.current) return closeFan(true);
    sticky.current = true;
  };
  const onClick = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    // A long press opened the picker: its lift is not a click.
    if (pressed.current) {
      pressed.current = false;
      return;
    }
    toggle(event.detail === 0 ? 'keyboard' : pointer.current === 'touch' ? 'touch' : 'hover');
  };
  const rest = () => {
    clearTimeout(dwell.current);
    dwell.current = setTimeout(() => openFan('hover'), FAN_DWELL_MS);
  };
  // The pointer on the status mark (rexMark.tsx) reads its tooltip: no picker until it moves onto the face.
  const onMark = useRef(false);
  const onPointerEnter = (event: PointerEvent) => {
    onMark.current = onStatusMark(event);
    if (event.pointerType === 'touch' || fan?.open || dialog || quiet.current || onMark.current) return;
    rest();
  };
  const onPointerLeave = () => {
    quiet.current = false;
    held.current = false;
    clearTimeout(dwell.current);
  };
  const onPointerDown = (event: PointerEvent) => {
    clearTimeout(dwell.current);
    pressed.current = false;
    pointer.current = event.pointerType;
    if (event.pointerType !== 'touch') return;
    endPress();
    press.current = {
      x: event.clientX,
      y: event.clientY,
      timer: setTimeout(() => {
        press.current = null;
        pressed.current = true;
        openFan('touch');
      }, FAN_PRESS_MS),
    };
  };
  const onPointerMove = (event: PointerEvent) => {
    const mark = onStatusMark(event);
    if (mark !== onMark.current && event.pointerType !== 'touch') {
      onMark.current = mark;
      if (mark) clearTimeout(dwell.current);
      else if (!fan?.open && !dialog && !quiet.current) rest();
    }
    if (quiet.current && !held.current && event.pointerType !== 'touch' && !fan?.open && !dialog && !mark) {
      quiet.current = false;
      rest();
    }
    if (press.current && Math.hypot(event.clientX - press.current.x, event.clientY - press.current.y) > 8) endPress();
  };
  // Enter or Space opens the picker, focus in it (its own keys move in it).
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) openFan('keyboard');
  };
  const onKeyUp = (event: KeyboardEvent) => {
    if (event.key === ' ') event.preventDefault();
  };

  if (picks === 'none') {
    return (
      <>
        {/* Only its status mark takes the pointer (its tooltip, agents.css); a press on it is its row's, as anywhere else here. */}
        <span className="am-btn" data-agent-icon={id} data-picks="none" onClick={(event) => event.currentTarget.parentElement?.querySelector<HTMLElement>('.ib-proj')?.click()}>
          {/* The project's tile (projectFace.tsx) is a still beside the animated mark, which stays mounted (hidden) so
              its motion and the plain mark's portal are never torn out from under React. */}
          <span ref={ref} className="am" aria-hidden="true" data-agent-mark={id} data-rig={rig ?? 'plain'} data-size={size === 24 ? undefined : size} hidden={tiled} />
          {tiled && project && (
            <span className="am am-pf" aria-hidden="true" data-agent-tile={id} data-face="project" data-size={size === 24 ? undefined : size}>
              <ProjectTile tile={project} host={host} />
            </span>
          )}
          {corner}
        </span>
        {plain && createPortal(<HostMark host={host} />, plain)}
      </>
    );
  }
  return (
    <>
      <button
        ref={button}
        type="button"
        className="am-btn"
        aria-label={`${name}: icon${placeSuffix(place)}`}
        aria-haspopup="dialog"
        aria-expanded={fan?.open ?? false}
        data-agent-icon={id}
        data-fan-open={fan?.open ? '' : undefined}
        onClick={onClick}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={endPress}
        onPointerCancel={endPress}
        onContextMenu={(event) => {
          if (pressed.current || press.current) event.preventDefault();
        }}
        // A long press here opens the face picker, never the row's menu (its ContextMenu hears touches on the row).
        onTouchStart={(event) => event.stopPropagation()}
        onKeyDown={onKeyDown}
        onKeyUp={onKeyUp}
      >
        {/* The project's tile (projectFace.tsx) is a still beside the animated mark, which stays mounted (hidden) so
              its motion and the plain mark's portal are never torn out from under React. */}
          <span ref={ref} className="am" aria-hidden="true" data-agent-mark={id} data-rig={rig ?? 'plain'} data-size={size === 24 ? undefined : size} hidden={tiled} />
          {tiled && project && (
            <span className="am am-pf" aria-hidden="true" data-agent-tile={id} data-face="project" data-size={size === 24 ? undefined : size}>
              <ProjectTile tile={project} host={host} />
            </span>
          )}
          {corner}
          {/* Inside the button: a portal's events go up React's tree, so beside it the logo would be outside the button. */}
          {plain && createPortal(<HostMark host={host} />, plain)}
      </button>
      {fan && button.current && (
        <FaceFan anchor={button.current} open={fan.open} openedBy={fan.by} host={host} agent={id} name={name} face={drawn} sources={sources} onChoose={choose} onOwn={picks === 'all' ? () => openDialog('own') : undefined} onSets={() => openDialog('sets')} onMark={() => toggle(pointer.current === 'touch' ? 'touch' : 'hover')} onClose={() => closeFan()} />
      )}
      {dialog && (
        <AgentIconDialog
          place={dialog}
          agent={agent ?? id}
          host={host}
          name={name}
          face={drawn}
          shared={picks === 'shared'}
          onClose={() => {
            clicked.current = true;
            quiet.current = true;
            setDialog(null);
          }}
        />
      )}
    </>
  );
}, (a, b) => {
  // A poll replaces the agent object even when only its clock moved. The picker needs its
  // identity and earlier sessions. Its live face and status have their own subscriptions.
  const old = a.agent?.continues;
  const next = b.agent?.continues;
  return a.id === b.id && a.host === b.host && a.name === b.name &&
    a.picks === b.picks && a.statusMarks === b.statusMarks && a.size === b.size && a.place === b.place &&
    a.agent?.id === b.agent?.id && a.agent?.session === b.agent?.session &&
    (old === next || (!!old && old.length === next?.length && old.every((id, i) => id === next[i])));
});
