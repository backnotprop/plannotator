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
import { useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorPassState } from '../../shared/inbox/coordinator-fields';
import { Icon } from '../icons';
import { shortTime } from '../format';
import { useAgentFace } from '../agents/agentFaces';
import { totmanForChat } from './totman';
import { coordinatorName, coordinatorOfChat, useCoordinators } from './coordinatorStore';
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

export { coordinatorName };

/**
 * The face at 48 (alive, its picker on it), 30 or 20 px (still). `host`: the chat's agent's host until the agents are
 * read. `checking`: the working arc turns round it. `status`: its agent's status mark on its corner, the one its
 * messages' marks carry elsewhere (agents/rexMark.tsx; statusOnTop.ts).
 */
/** The Tot the coordinator of this chat wears: the person's pick (its "…" menu's Change Tot…), else its chat's own. */
export function useTotmanOf(chat: string): string {
  return totmanForChat(chat, coordinatorOfChat(useCoordinators(), chat)?.totman);
}

/**
 * A Tot in the agent marks' moving layer (motion.ts): it moves as a whole, like a host's plain mark. `chat`: whose Tot,
 * and what its moves are picked by; `src`: another Tot (the picker draws each one).
 */
export function MovingTotman({ chat, src }: { chat: string; src?: string }) {
  const own = useTotmanOf(chat);
  const ref = useRef<HTMLSpanElement>(null);
  const [plain, setPlain] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setPlain(mountAgentMark(el, { rig: null, face: 'agent', size: 24, seed: chat }));
    return () => {
      setPlain(null);
      unmountAgentMark(el);
    };
  }, [chat]);
  return (
    <>
      <span ref={ref} className="am" aria-hidden="true" data-co-moving="" />
      {plain && createPortal(<img className="ib-co-totman" alt="" draggable={false} src={src ?? own} />, plain)}
    </>
  );
}

/** `moving`: the face itself moves (the chat's foot while it works), so no arc goes round it. */
export function CoordinatorFace({ chat, host, name, size, checking = false, moving = false, status }: { chat: string; host: string | null; name: string; size: 48 | 30 | 20; checking?: boolean; moving?: boolean; status?: boolean }) {
  const agent = useChatAgent(chat);
  const picked = useAgentFace(agent?.id);
  const mark = useRexMarkOf(status && agent ? agent.id : null);
  const totman = useTotmanOf(chat);
  if (moving) {
    return (
      <span className="ib-co-face" data-size={size} data-co-face={agent?.id ?? ''} data-moving="">
        {picked === 'agent' || !agent ? <MovingTotman chat={chat} /> : <AgentMark id={agent.id} host={agent.host} name={name} agent={agent} />}
      </span>
    );
  }
  return (
    <span className="ib-co-face" data-size={size} data-co-face={agent?.id ?? ''} data-checking={checking ? '' : undefined}>
      {size !== 48 && picked === 'agent' ? (
        <img className="ib-co-totman" alt="" draggable={false} src={totman} />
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
  const identity = (
    <>
      <CoordinatorFace chat={coordinator.thread_id} host={chatAgentHost(coordinator, thread.messages[0])} name={name} size={30} checking={checkingNow(coordinator, now)} status />
      <span className="ib-co-head-name" dir="auto">{name}</span>
    </>
  );
  if (onRecap) return (
    <button type="button" className="ib-co-head" data-co-head="" data-fit-subject="128" aria-label={`Recap for ${name}`} aria-haspopup="dialog" onClick={onRecap}>
      {identity}<Icon name="chevD" size={12} />
    </button>
  );
  return <div className="ib-co-head" data-co-head="" data-fit-subject="">{identity}</div>;
}
