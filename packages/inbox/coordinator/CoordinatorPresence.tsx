/**
 * A coordinator's presence (docs/agent-guides/inbox-coordinator.md; owner's pick "presence 2", 2026-12-03), in the
 * coordinator's chunk:
 * - `CoordinatorFace`: the same face in the sidebar and header. The header carries its status.
 * - `CoordinatorPresence`: the recap's greeting, pass state and clearable summary.
 * - `CoordinatorTitle`: the identity that stays in the pane header while reading the chat.
 */
import { AgentPlaceBadge, agentPlaceOf } from '../agents/placeMark';
import { useEffect, useRef, type MouseEvent } from 'react';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorPassState } from '../../shared/inbox/coordinator-fields';
import { Icon } from '../icons';
import { shortTime } from '../format';
import { useCoveredMarks, watchRing } from '../agents/motion';
import { TotRig } from './TotRig';
import { totMood } from './totMood';
import { coordinatorName, coordinatorOfChat, useCoordinators } from './coordinatorStore';
import { closeTotPickerOn, dropTotPicker, openTotPicker, useTotPicker, type TotPlace } from './totPick';
import { useHoldPress } from '../holdPress';
import { TotPicker } from './TotPicker';
import { usePhone } from '../phone';
import { RexMark, useRexMarkOf } from '../agents/rexMark';
import { chatAgentHost, StillFace, useChatAgent, useCoordinatorTot } from './CoordinatorStillFace';
import { presenceGreeting, presenceStateWords } from './presenceWords';
import { useMinuteClock, type CoordinatorLines } from './useCoordinatorLines';
import { summaryLinesShown } from '../../shared/inbox/coordinator-cleared';
import { RecapThreads } from './RecapThreads';
import { PresenceLines, type CoordinatorToast } from './PresenceLines';

type Open = (thread: string) => void;

export { useChatAgent };

export { coordinatorName };

/** The header and sidebar are also the anchors for the Tot picker. */
export function CoordinatorFace({ chat, host, name, size, checking = false, turn, asking, status, place }: { chat: string; host: string | null; name: string; size: 30 | 20; checking?: boolean; turn?: 'working' | 'done'; asking?: boolean; status?: boolean; place?: TotPlace }) {
  const agent = useChatAgent(chat);
  const agentMark = useRexMarkOf(status && agent ? agent.id : null);
  const mark = agentMark ?? (place !== 'nav' && turn ? { state: turn } : null);
  // Working is the ring round the whole face: the corner's small ring was too faint to see at a glance.
  const working = mark?.state === 'working';
  const coordinator = coordinatorOfChat(useCoordinators(), chat);
  const face = useRef<HTMLSpanElement>(null);
  const picking = useTotPicker(chat, place);
  useEffect(() => (picking ? () => dropTotPicker(picking) : undefined), [picking]);
  const touch = usePhone() || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const tot = useCoordinatorTot(chat, coordinator, agent, host);
  const picker = picking && coordinator && face.current ? <TotPicker coordinator={coordinator} name={name} anchor={face.current} shown={tot} touch={touch} finger={picking.finger} /> : null;
  const badge = agentPlaceOf(agent);
  const state = mark && !working ? <RexMark mark={mark} seed={agent?.id ?? chat} size={30} /> : null;
  return (
    <span ref={face} className="ib-co-face" data-size={size} data-co-face={agent?.id ?? ''} data-co-tot={tot ?? undefined} data-checking={checking ? '' : undefined}>
      {tot ? <TotRig key={chat} tot={tot} signal={totMood(agent, turn, asking)} /> : <StillFace agent={agent} host={host} />}
      {(checking || working) && (
        <svg ref={watchRing} className="ib-co-arc" viewBox="0 0 100 100" {...(working ? { role: 'img', 'aria-label': 'Working', 'data-co-working': '' } : { 'aria-hidden': true })}>
          {working && <circle className="ib-co-arc-track" cx="50" cy="50" r="47" />}
          <circle cx="50" cy="50" r="47" />
        </svg>
      )}
      <AgentPlaceBadge place={badge}>{state}</AgentPlaceBadge>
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
      {state.kind === 'checking' ? <span ref={watchRing} className="ib-co-ring" aria-hidden="true" /> : <Icon name="check" size={13} />}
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
  const block = useRef<HTMLElement>(null);
  const name = coordinatorName(coordinator, thread);
  const count = (group: string) => lines.groups.find((g) => g.group === group)?.lines.length ?? 0;
  const shown = summaryLinesShown(coordinator.summary, coordinator.cleared);
  const summary = shown.length ? coordinator.summary : null;
  return (
    <section className="ib-co-pres" aria-label={name} data-coordinator-since="" data-co-presence="" ref={block}>
      <PassState coordinator={coordinator} />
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
      {!lines.pending && <RecapThreads key={coordinator.id} id={coordinator.id} groups={lines.groups} onOpen={onOpen} />}
    </section>
  );
}

export function CoordinatorTitle({ coordinator, thread, turn, prompt, obscured }: { obscured?: boolean; prompt?: boolean; turn?: 'working' | 'done'; coordinator: InboxCoordinator; thread: InboxThread }) {
  const head = useRef<HTMLDivElement>(null);
  useCoveredMarks(head, !!obscured);
  const now = useMinuteClock();
  const name = coordinatorName(coordinator, thread);
  const chat = coordinator.thread_id;
  // A finger held on it opens the Tot picker on its face (the agents' face picker's long press).
  const hold = useHoldPress(true, () => openTotPicker(chat, 'head', document.querySelector<HTMLElement>(`section.ib-pane[data-thread-id="${CSS.escape(chat)}"] [data-thread-more]`), true));
  // The click that ends the hold does nothing; a later tap on the header closes the open picker. The picker's own
  // clicks come through here too (React's portal): only one on the header itself counts.
  const press = (e: MouseEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.target as Node)) return;
    if (hold.swallowClick() || closeTotPickerOn(chat)) e.stopPropagation();
  };
  const asking = prompt || thread.messages.some(m => m.questions?.some(q => q.state === 'open' && q.kind !== 'action'));
  // Its least room on a phone (headFit.ts): the face and about eight letters, so a 360 px bar keeps every button.
  return (
    <div className="ib-co-head" ref={head} data-co-head="" data-fit-subject="100" data-tot-hold="" {...hold.props} onClickCapture={press}>
      <CoordinatorFace chat={chat} host={chatAgentHost(coordinator, thread.messages[0])} name={name} size={30} checking={checkingNow(coordinator, now)} turn={turn} asking={asking} status place="head" />
      <span className="ib-co-head-name" dir="auto">{name}</span>
    </div>
  );
}
