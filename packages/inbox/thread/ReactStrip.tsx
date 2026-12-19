/**
 * The small parts of reactions on every agent message (approval "inbox-reactions-every-message", items 3, 4, 5, 6, 9):
 * - `ReactFace`: each agent message's face in its head's buttons (parts/MessageHead.tsx). Shown by CSS alone
 *   (hover or focus inside the message, `inbox.css` `.ib-rface`), so a message adds no listener that measures and no
 *   layout read; React's own delegated handlers tell the one shared host which face the pointer reached. Tab reaches
 *   it after Reply; Enter opens the strip with focus on 👍, and a pick or Escape gives focus back to the face.
 * - `FaceStrip`: what the face opens into once the pointer rests on it (`faceHover`): 👍, the person's saved emoji, then the face
 *   again, which opens the full tray. Drawn by the host into the face's own slot (a portal); CSS opens it under the head.
 * - `MenuEmojiRow`: the same emoji as the first row of the message's menu; on a phone a skill emoji has its name under it.
 * - `SkillMark`: the small "/" at a skill emoji's lower right.
 */
import { useEffect, useRef, type FocusEvent, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxMessageWire, InboxReaction } from '@plannotator/core/inbox-types';
import { useSavedReactions } from '../reactions';
import { machineOf } from '../inboxUrl';
import { sameReaction } from '../components/ReactionTray';
import { faceHover, faceStrip, hasSkill, skillPreview, skillSaid, skillTip, useFaceStrip, type MessageReactApi } from './messageReact';

const LOOKS_GOOD = 'Looks good';

export function FaceIcon({ size = 18 }: { size?: number }) {
  return (
    <svg className="ib-ic" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="12" cy="12" r="9.25" />
      <path d="M8.5 14.25s1.3 1.75 3.5 1.75 3.5-1.75 3.5-1.75" />
      <path d="M9.25 9.5h.01M14.75 9.5h.01" strokeWidth={2.4} />
    </svg>
  );
}

export function SkillMark() {
  return (
    <span className="ib-skillmark" aria-hidden="true">
      /
    </span>
  );
}

/** One emoji's name, tooltip and accessible name: 👍 Looks good, a saved one's name, or its skill. */
function cellWords(reaction: InboxReaction | null): { tip: string | undefined; said: string } {
  if (!reaction) return { tip: LOOKS_GOOD, said: `👍 ${LOOKS_GOOD}` };
  if (hasSkill(reaction)) return { tip: skillTip(reaction), said: `${reaction.emoji} ${skillSaid(reaction)}` };
  return { tip: reaction.label || undefined, said: reaction.label ? `${reaction.emoji} ${reaction.label}` : reaction.emoji };
}

/** The handlers that show a skill emoji's card beside `container` (its top in line with theirs), and hide it. */
export function previewHandlers(
  reaction: InboxReaction | null,
  agent: string,
  container: () => Element | null,
  /** The message it reacts to: a linked machine's thread reads a skill this computer lacks from that machine. */
  messageId?: string,
): { onPointerEnter: (e: ReactPointerEvent) => void; onPointerLeave?: () => void; onFocus?: (e: FocusEvent) => void; onBlur?: () => void } {
  if (!hasSkill(reaction)) return { onPointerEnter: () => skillPreview.set(null) };
  const show = () => {
    const anchor = container();
    if (anchor) skillPreview.set({ reaction, agent, anchor, machine: machineOf(messageId) });
  };
  const hide = () => skillPreview.get()?.reaction === reaction && skillPreview.set(null);
  return {
    onPointerEnter: (e: ReactPointerEvent) => e.pointerType === 'mouse' && show(),
    onPointerLeave: hide,
    onFocus: (e: FocusEvent) => e.currentTarget.matches(':focus-visible, [data-highlighted]') && show(),
    onBlur: hide,
  };
}

/**
 * The emoji a message offers now: 👍 and every saved one; only the skill ones while a question or action item in the
 * thread waits (`plain` false: a skill emoji is a reply, a plain one would read as "go").
 */
export const offeredCells = (saved: readonly InboxReaction[], plain: boolean): (InboxReaction | null)[] => (plain ? [null, ...saved] : saved.filter(hasSkill));

/**
 * The face's place in a message head, between Reply and ⋯, kept on every agent's message (empty when it offers none), so
 * nothing in the head moves. The face: hidden at rest, shown by CSS on hover; the pointer resting
 * on it opens it (no click needed). `skills` (a question waits): drawn only when a saved emoji carries a skill.
 */
export function ReactFace({ messageId, face }: { messageId: string; face: 'plain' | 'skills' | null }) {
  return (
    <span className="ib-rface-slot" data-react-face-slot={messageId}>
      {face === 'plain' ? <FaceButton messageId={messageId} /> : face === 'skills' && <SkillsOnlyFace messageId={messageId} />}
    </span>
  );
}

function SkillsOnlyFace({ messageId }: { messageId: string }) {
  const saved = useSavedReactions();
  return saved.some(hasSkill) ? <FaceButton messageId={messageId} /> : null;
}

function FaceButton({ messageId }: { messageId: string }) {
  const at = (slot: HTMLElement | null, keys = false) => (slot ? { messageId, slot, keys } : null);
  const open = useFaceStrip()?.messageId === messageId;
  return (
    <button
      type="button"
      className="ib-rface"
      aria-label="React"
      aria-expanded={open}
      data-react-face={messageId}
      onPointerEnter={(e) => {
        const where = e.pointerType === 'mouse' ? at(e.currentTarget.parentElement) : null;
        if (where) faceHover.enter(where);
      }}
      onPointerLeave={(e) => e.pointerType === 'mouse' && faceHover.leave()}
      onClick={(e) => {
        if (open && e.detail === 0) return faceHover.close();
        const where = at(e.currentTarget.parentElement, e.detail === 0);
        if (where) faceHover.openNow(where);
      }}
    >
      <FaceIcon />
    </button>
  );
}

/** The face opened: the person's emoji, then the face that opens the full tray. The pointer on neither closes it. */
export function FaceStrip({ message, api }: { message: InboxMessageWire; api: MessageReactApi }) {
  const saved = useSavedReactions();
  const ref = useRef<HTMLDivElement>(null);
  const agent = api.agentOf(message);
  const close = (keys: boolean) => {
    const face = keys ? ref.current?.parentElement?.querySelector<HTMLElement>('[data-react-face]') : null;
    faceHover.close();
    face?.focus();
  };
  const plain = api.plain();
  const cells = offeredCells(saved, plain);
  useEffect(() => {
    if (faceStrip.get()?.keys) ref.current?.querySelector<HTMLElement>('button')?.focus();
  }, []);
  const arrows = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    const all = [...(ref.current?.querySelectorAll<HTMLElement>('button') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    if (!step || i < 0) return;
    e.preventDefault();
    all[(i + step + all.length) % all.length]?.focus();
  };
  return (
    <div
      ref={ref}
      className="ib-rstrip"
      role="toolbar"
      aria-label={`React to ${agent}'s message`}
      data-react-strip={message.id}
      onKeyDown={arrows}
      onPointerEnter={(e) => e.pointerType === 'mouse' && faceHover.enter({ messageId: message.id, slot: e.currentTarget.parentElement! })}
      onPointerLeave={(e) => e.pointerType === 'mouse' && faceHover.leave()}
    >
      {cells.map((reaction, i) => {
        const { tip, said } = cellWords(reaction);
        return (
          <button
            key={reaction?.emoji ?? 'looks-good'}
            type="button"
            className="ib-rstrip-c"
            style={{ ['--i' as string]: i }}
            data-tip={hasSkill(reaction) ? undefined : tip}
            data-skill={hasSkill(reaction) ? reaction.skill : undefined}
            aria-label={said}
            aria-pressed={hasSkill(reaction) ? undefined : !!message.ack && sameReaction(message.ack.reaction ?? null, reaction)}
            {...previewHandlers(reaction, agent, () => ref.current, message.id)}
            onClick={(e) => {
              close(e.detail === 0);
              api.react(message, reaction, e.currentTarget.querySelector('.ib-react-e'));
            }}
          >
            <span className="ib-react-e">{reaction?.emoji ?? '👍'}</span>
            {hasSkill(reaction) && <SkillMark />}
          </button>
        );
      })}
      {plain && (
        <button
          type="button"
          className="ib-rstrip-c ib-rstrip-face"
          aria-label="All reactions"
          data-react-all=""
          onPointerEnter={() => skillPreview.set(null)}
          onClick={() => {
            close(false);
            api.openTray(message);
          }}
        >
          <FaceIcon />
        </button>
      )}
    </div>
  );
}

/**
 * The menu's first row: the same emoji, ending in the face. Arrow keys move along it (Base UI's menu items). While a
 * question waits: the skill emoji alone (the menu draws no row when none has a skill).
 */
export function MenuEmojiRow({ message, api, phone }: { message: InboxMessageWire; api: MessageReactApi; phone: boolean }) {
  const saved = useSavedReactions();
  const ref = useRef<HTMLDivElement>(null);
  const agent = api.agentOf(message);
  const container = () => ref.current?.closest('.ib-pm') ?? ref.current;
  useEffect(() => () => skillPreview.set(null), []);
  const plain = api.plain();
  const cells = offeredCells(saved, plain);
  return (
    <div ref={ref} className="ib-emrow" role="group" aria-label="Reactions" data-menu-reactions="" data-skills-only={plain ? undefined : ''}>
      {cells.map((reaction) => {
        const { tip, said } = cellWords(reaction);
        return (
          <Menu.Item
            key={reaction?.emoji ?? 'looks-good'}
            className="ib-emrow-c"
            label={said}
            aria-label={said}
            title={!phone && !hasSkill(reaction) ? tip : undefined}
            data-menu-reaction={reaction?.emoji ?? '👍'}
            {...previewHandlers(reaction, agent, container, message.id)}
            onClick={(e) => api.react(message, reaction, e.currentTarget.querySelector('.ib-react-e'))}
          >
            <span className="ib-emrow-e">
              <span className="ib-react-e">{reaction?.emoji ?? '👍'}</span>
              {hasSkill(reaction) && <SkillMark />}
            </span>
            {phone && hasSkill(reaction) && <span className="ib-emrow-skill">/{reaction.skill}</span>}
          </Menu.Item>
        );
      })}
      {plain && (
        <Menu.Item className="ib-emrow-c" label="All reactions" aria-label="All reactions" data-menu-reaction="all" onClick={() => api.openTray(message)}>
          <span className="ib-emrow-e">
            <FaceIcon size={20} />
          </span>
        </Menu.Item>
      )}
    </div>
  );
}
