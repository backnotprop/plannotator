/**
 * A coordinator's presence (docs/agent-guides/inbox-coordinator.md; owner's pick "presence 2", 2026-12-03), in the
 * coordinator's chunk:
 * - `CoordinatorFace`: the same face in the sidebar and header. The header carries its status.
 * - `CoordinatorTitle`: the identity that stays in the pane header while reading the chat.
 */
import { AgentPlaceBadge, agentPlaceOf } from '../agents/placeMark';
import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { createPortal } from 'react-dom';
import type { AgentIconPlace } from '../agents/AgentIconDialog';
import { AgentIconDialog } from '../agents/agentIconDialogLazy';
import { useShownAgentFace } from '../agents/projectFace';
import { AGENT_FACE_PICK, isCoordinatorEmoji, pickedEmoji } from '../../shared/inbox/coordinator-tot';
import type { InboxThread } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { coordinatorPassState } from '../../shared/inbox/coordinator-fields';
import { useCoveredMarks, watchRing } from '../agents/motion';
import { TotRig } from './TotRig';
import { totMood } from './totMood';
import { coordinatorName, coordinatorOfChat, coordinatorWrites, useCoordinators } from './coordinatorStore';
import { closeTotPickerOn, dropTotPicker, openTotPicker, useTotPicker, type TotPlace } from './totPick';
import { useHoldPress } from '../holdPress';
import { TotPicker } from './TotPicker';
import { EmojiPicker } from '../components/EmojiPicker';
import { usePhone } from '../phone';
import { RexMark, useRexMarkOf } from '../agents/rexMark';
import { chatAgentHost, chatFaceOf, StillFace, useChatAgent, useCoordinatorTot } from './CoordinatorStillFace';
import { useMinuteClock } from './useCoordinatorLines';

export { useChatAgent };

export { coordinatorName };

/** The header and sidebar are also the anchors for the Tot picker. */
export function CoordinatorFace({ chat, host, name, size, checking = false, turn, asking, prompt, status, place }: { chat: string; host: string | null; name: string; size: 30 | 20; checking?: boolean; turn?: 'working' | 'done'; asking?: boolean; prompt?: boolean; status?: boolean; place?: TotPlace }) {
  const agent = useChatAgent(chat);
  const agentMark = useRexMarkOf(status && agent ? agent.id : null);
  const mark = agentMark ?? (place !== 'nav' && turn ? { state: turn } : null);
  // Working is the ring round the whole face: the corner's small ring was too faint to see at a glance.
  const working = mark?.state === 'working';
  const coordinator = coordinatorOfChat(useCoordinators(), chat);
  const face = useRef<HTMLSpanElement>(null);
  const picking = useTotPicker(chat, place);
  useEffect(() => (picking ? () => dropTotPicker(picking) : undefined), [picking]);
  const phone = usePhone();
  const touch = phone || (typeof matchMedia === 'function' && matchMedia('(pointer: coarse)').matches);
  const faceOf = chatFaceOf(agent, coordinator);
  const tot = useCoordinatorTot(chat, coordinator, faceOf, host);
  // "Your own…" and "Sets" open the agents' icon dialog; an icon kept there is the one the coordinator shows.
  const [icons, setIcons] = useState<AgentIconPlace | null>(null);
  // "Emoji" opens the reactions' emoji picker in the Tot picker's place. Focus then goes back where the Tot picker's would.
  const [emojis, setEmojis] = useState(false);
  const emojiBack = useRef<HTMLElement | null>(null);
  const shownFace = useShownAgentFace(faceOf?.id ?? null);
  const picker = picking && coordinator && face.current ? <TotPicker coordinator={coordinator} name={name} anchor={face.current} shown={tot} agent={faceOf} host={host} onIcons={setIcons} onEmoji={(back) => { emojiBack.current = back; setEmojis(true); }} touch={touch} finger={picking.finger} /> : null;
  // Portaled out of the entry's or header's button; React still hands its events up the tree, so they stop here.
  const stop = (e: { stopPropagation: () => void }) => e.stopPropagation();
  const dialog = icons && faceOf && coordinator && face.current ? createPortal(
    <span onClick={stop} onPointerDown={stop} onKeyDown={stop}>
      <AgentIconDialog place={icons} agent={faceOf} host={faceOf.host ?? host} name={name} face={shownFace} shared={!!coordinator.machine} onUsed={() => {
        if (coordinator.tot !== AGENT_FACE_PICK) void coordinatorWrites.tot(coordinator.id, AGENT_FACE_PICK).catch(() => {});
      }} onClose={() => setIcons(null)} />
    </span>,
    face.current.closest<HTMLElement>('.pn-inbox') ?? document.body,
  ) : null;
  const emojiPicker = coordinator && place ? (
    <span style={{ position: 'absolute' }} onClick={stop} onPointerDown={stop} onKeyDown={stop}>
      <EmojiPicker
        open={emojis}
        onOpenChange={setEmojis}
        anchor={face}
        container={face.current?.closest<HTMLElement>('.pn-inbox')}
        returnTo={() => (emojiBack.current?.isConnected ? emojiBack.current : false)}
        phone={phone}
        label={`Emoji for ${name}`}
        idle="Pick one as its icon"
        says={(row) => `Use ${row[0]} as its icon`}
        onPick={([emoji]) => {
          setEmojis(false);
          if (isCoordinatorEmoji(emoji) && emoji !== coordinator.tot) void coordinatorWrites.tot(coordinator.id, emoji).catch(() => {});
        }}
      />
    </span>
  ) : null;
  const badge = agentPlaceOf(agent);
  const state = mark && !working ? <RexMark mark={mark} seed={agent?.id ?? chat} size={30} /> : null;
  return (
    <span ref={face} className="ib-co-face" data-size={size} data-co-face={agent?.id ?? ''} data-co-tot={tot ?? undefined} data-checking={checking ? '' : undefined}>
      {tot ? <TotRig key={chat} tot={tot} calm signal={totMood(agent, turn, { prompt, open: asking })} /> : <StillFace agent={faceOf} host={host} emoji={pickedEmoji(coordinator)} />}
      {(checking || working) && (
        <svg ref={watchRing} className="ib-co-arc" viewBox="0 0 100 100" {...(working ? { role: 'img', 'aria-label': 'Working', 'data-co-working': '' } : { 'aria-hidden': true })}>
          {working && <circle className="ib-co-arc-track" cx="50" cy="50" r="47" />}
          <circle cx="50" cy="50" r="47" />
        </svg>
      )}
      <AgentPlaceBadge place={badge}>{state}</AgentPlaceBadge>
      {picker}
      {dialog}
      {emojiPicker}
    </span>
  );
}

const checkingNow = (coordinator: InboxCoordinator, now: number) => coordinatorPassState(coordinator.pass, now)?.kind === 'checking';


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
  const asking = thread.messages.some(m => m.questions?.some(q => q.state === 'open' && q.kind !== 'action'));
  // Its least room on a phone (headFit.ts): the face and about eight letters, so a 360 px bar keeps every button.
  return (
    <div className="ib-co-head" ref={head} data-co-head="" data-fit-subject="100" data-tot-hold="" {...hold.props} onClickCapture={press}>
      <CoordinatorFace chat={chat} host={chatAgentHost(coordinator, thread.messages[0])} name={name} size={30} checking={checkingNow(coordinator, now)} turn={turn} asking={asking} prompt={prompt} status place="head" />
      <span className="ib-co-head-name" dir="auto">{name}</span>
    </div>
  );
}
