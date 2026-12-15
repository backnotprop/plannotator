/**
 * A coordinator's presence (docs/agent-guides/inbox-coordinator.md; owner's pick "presence 2", 2026-12-03), in the
 * coordinator's chunk:
 * - `CoordinatorFace`: a Totman in the sidebar and header unless the person picked a face. The 48 px recap
 *   keeps the agent's own animated mark and picker. While a pass runs, the working arc turns round the face.
 *   Its agent's status mark (working, waiting on the person, stopped…) sits on its corner, here and in the header,
 *   not on its messages' marks (statusOnTop.ts).
 * - `CoordinatorPresence`: the recap's greeting, pass state and clearable summary.
 * - `CoordinatorTitle`: the identity that stays in the pane header while reading the chat.
 */
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorPassState } from '../../shared/inbox/coordinator-fields';
import { Icon } from '../icons';
import { shortTime } from '../format';
import { useAgentFace } from '../agents/agentFaces';
import { TOT_ART } from './totman';
import { automaticTot, pickedTot, type CoordinatorTot } from '../../shared/inbox/coordinator-tot';
import { coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { closeTotPickerOn, dropTotPicker, openTotPicker, useTotPicker, type TotPlace } from './totPick';
import { useHoldPress } from '../holdPress';
import { TotPicker } from './TotPicker';
import { usePhone } from '../phone';
import { AgentMark } from '../agents/AgentMark';
import { mountAgentMark, unmountAgentMark } from '../agents/motion';
import { RexMark, useRexMarkOf } from '../agents/rexMark';
import { chatAgentHost, StillFace, useChatAgent } from './CoordinatorStillFace';
import { presenceGreeting, presenceStateWords } from './presenceWords';
import { useMinuteClock, type CoordinatorLines } from './useCoordinatorLines';
import { summaryLinesShown } from '../../shared/inbox/coordinator-cleared';
import { PresenceLines, type CoordinatorToast } from './PresenceLines';

type Open = (thread: string) => void;

export { useChatAgent };

/**
 * Its name, wherever it shows (the presence, the header, the sidebar entry, its page): the person's, else the chat's
 * thread name, else its subject; blank ones skipped. `chat`: the chat's thread or its list row (none: '' until read).
 */
export const coordinatorName = (coordinator: InboxCoordinator, chat: { thread_name?: string | null; subject?: string | null } | null | undefined): string =>
  coordinator.name?.trim() || chat?.thread_name?.trim() || chat?.subject?.trim() || '';

/**
 * The face at 48 (alive, its picker on it), 30 or 20 px (still). `host`: the chat's agent's host until the agents are
 * read. `checking`: the working arc turns round it. `status`: its agent's status mark on its corner, the one its
 * messages' marks carry elsewhere (agents/rexMark.tsx; statusOnTop.ts).
 */
/** A Tot in the agent marks' moving layer (motion.ts): it moves as a whole, like a host's plain mark; still under reduced motion. */
export function MovingTot({ tot, seed, size = 24 }: { tot: CoordinatorTot; seed: string; size?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [plain, setPlain] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPlain(mountAgentMark(el, { rig: null, face: 'agent', size, seed }));
    return () => {
      setPlain(null);
      unmountAgentMark(el);
    };
  }, [seed, size]);
  return (
    <>
      <span ref={ref} className="am" aria-hidden="true" data-co-moving="" />
      {plain && createPortal(<img className="ib-co-totman" alt="" draggable={false} src={TOT_ART[tot]} />, plain)}
    </>
  );
}

/**
 * `moving`: the face itself moves (the chat's foot while it works), so no arc goes round it. `place`: this face is where
 * the Tot picker opens for its coordinator (the sidebar entry's or the header's; totPick.ts).
 */
export function CoordinatorFace({ chat, host, name, size, checking = false, moving = false, status, place }: { chat: string; host: string | null; name: string; size: 48 | 30 | 20; checking?: boolean; moving?: boolean; status?: boolean; place?: TotPlace }) {
  const agent = useChatAgent(chat);
  const picked = useAgentFace(agent?.id);
  const mark = useRexMarkOf(status && agent ? agent.id : null);
  const coordinator = coordinatorOfChat(useCoordinators(), chat);
  const face = useRef<HTMLSpanElement>(null);
  const picking = useTotPicker(chat, place);
  useEffect(() => (picking ? () => dropTotPicker(picking) : undefined), [picking]);
  const touch = usePhone() || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  // The person's pick of the crew is theirs for this coordinator: it shows over a face picked for its agent.
  const own = pickedTot(coordinator);
  const tot = own ?? automaticTot(chat);
  const showTot = !!own || picked === 'agent';
  const picker = picking && coordinator && face.current ? <TotPicker coordinator={coordinator} name={name} anchor={face.current} shown={showTot ? tot : null} touch={touch} finger={picking.finger} /> : null;
  if (moving) {
    return (
      <span ref={face} className="ib-co-face" data-size={size} data-co-face={agent?.id ?? ''} data-co-tot={tot} data-moving="">
        {showTot || !agent ? <MovingTot tot={tot} seed={chat} /> : <AgentMark id={agent.id} host={agent.host} name={name} agent={agent} />}
        {picker}
      </span>
    );
  }
  return (
    <span ref={face} className="ib-co-face" data-size={size} data-co-face={agent?.id ?? ''} data-co-tot={showTot ? tot : undefined} data-checking={checking ? '' : undefined}>
      {(size !== 48 || own) && showTot ? (
        <img className="ib-co-totman" alt="" draggable={false} src={TOT_ART[tot]} />
      ) : size === 48 && agent ? (
        <AgentMark id={agent.id} host={agent.host} name={name} agent={agent} size={44} />
      ) : (
        <StillFace agent={agent} host={host} />
      )}
      {checking && (
        <svg className="ib-co-arc" viewBox="0 0 100 100" aria-hidden="true">
          <circle cx="50" cy="50" r="47" />
        </svg>
      )}
      {mark && agent && <RexMark mark={mark} seed={agent.id} size={30} />}
      {picker}
    </span>
  );
}

/** Its state: a pass running, or how long ago the last one ended. Nothing before its first pass. */
function PassState({ coordinator }: { coordinator: InboxCoordinator }) {
  const now = useMinuteClock();
  const state = coordinatorPassState(coordinator.pass, now);
  if (!state) return null;
  return (
    <span className="ib-co-state" data-co-state={state.kind}>
      {state.kind === 'checking' ? <span className="ib-co-ring" aria-hidden="true" /> : <Icon name="check" size={13} />}
      {presenceStateWords(state, now)}
    </span>
  );
}

/** No line left after a press that had focus: the block takes it (focusable only from then), not the page. */
function focusBlock(el: HTMLElement | null) {
  if (!el) return;
  el.tabIndex = -1;
  el.focus({ preventScroll: true });
}

const checkingNow = (coordinator: InboxCoordinator, now: number) => coordinatorPassState(coordinator.pass, now)?.kind === 'checking';

export function CoordinatorPresence({ coordinator, thread, lines, onOpen, phone = false, onToast }: { coordinator: InboxCoordinator; thread: InboxThread; lines: CoordinatorLines; onOpen: Open; phone?: boolean; onToast?: CoordinatorToast }) {
  const now = useMinuteClock();
  const block = useRef<HTMLElement>(null);
  const chat = coordinator.thread_id;
  const name = coordinatorName(coordinator, thread);
  const count = (group: string) => lines.groups.find((g) => g.group === group)?.lines.length ?? 0;
  const shown = summaryLinesShown(coordinator.summary, coordinator.cleared);
  // Every line cleared: the block is the face, the name and the greeting, without "Since you were last here".
  const summary = shown.length ? coordinator.summary : null;
  const host = chatAgentHost(coordinator, thread.messages[0]);
  return (
    <section className="ib-co-pres" aria-label={name} data-coordinator-since="" data-co-presence="" ref={block}>
      <CoordinatorFace chat={chat} host={host} name={name} size={48} checking={checkingNow(coordinator, now)} status />
      <div className="ib-co-pres-l1">
        <h3 className="ib-co-pres-name" dir="auto">
          {name}
        </h3>
        <PassState coordinator={coordinator} />
      </div>
      {/* No greeting until its threads are counted (the list read): never "Nothing needs you" before. */}
      {(!lines.pending || summary) && (
        <p className="ib-co-greet" data-co-greeting="">
          {!lines.pending && <b>{presenceGreeting(count('needs_you'), count('stuck'))}</b>}
          {summary && (
            <>
              {lines.pending ? 'Since you were last here, ' : ' Since you were last here, '}
              <time dateTime={summary.at}>{shortTime(summary.at)}</time>:
            </>
          )}
        </p>
      )}
      {coordinator.summary && (
        <PresenceLines coordinator={coordinator} shown={shown} lines={lines} onOpen={onOpen} phone={phone} onToast={onToast} onEmptied={() => focusBlock(block.current)} />
      )}
    </section>
  );
}

export function CoordinatorTitle({ coordinator, thread, onRecap }: { coordinator: InboxCoordinator; thread: InboxThread; onRecap?: () => void }) {
  const now = useMinuteClock();
  const name = coordinatorName(coordinator, thread);
  const chat = coordinator.thread_id;
  // A finger held on it opens the Tot picker on its face (the agents' face picker's long press); a tap still opens the recap.
  const hold = useHoldPress(true, () => openTotPicker(chat, 'head', document.querySelector<HTMLElement>(`section.ib-pane[data-thread-id="${CSS.escape(chat)}"] [data-thread-more]`), true));
  const identity = (
    <>
      <CoordinatorFace chat={chat} host={chatAgentHost(coordinator, thread.messages[0])} name={name} size={30} checking={checkingNow(coordinator, now)} status place="head" />
      <span className="ib-co-head-name" dir="auto">{name}</span>
    </>
  );
  if (onRecap) return (
    <button type="button" className="ib-co-head" data-co-head="" data-fit-subject="128" aria-label={`Recap for ${name}`} aria-haspopup="dialog" data-tot-hold="" {...hold.props}
      onClick={() => {
        if (!hold.swallowClick() && !closeTotPickerOn(chat)) onRecap();
      }}>
      {identity}<Icon name="chevD" size={12} />
    </button>
  );
  // The picker's own clicks come through here too (React's portal): only one on the header itself ends the hold.
  const endHold = (e: MouseEvent<HTMLElement>) => {
    if (e.currentTarget.contains(e.target as Node) && hold.swallowClick()) e.stopPropagation();
  };
  return <div className="ib-co-head" data-co-head="" data-fit-subject="" data-tot-hold="" {...hold.props} onClickCapture={endHold}>{identity}</div>;
}
