/**
 * The reply box's + offers React (a proposal for the owner, 2026-12-18): one row that opens, in place, the reactions
 * for the agent's newest message, the way Send later opens its times: 👍 Looks good, then the saved emoji with their
 * names. A pick is the message's own reaction (MessageReactHost's `react`): the same ack, Undo window and words.
 */
import { createContext, useContext, useLayoutEffect, useMemo, useRef, type ReactNode } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxMessageWire, InboxReaction } from '@plannotator/core/inbox-types';
import { BackRow, focusAfterSwap } from '@plannotator/ui/components/inbox-thread/SnoozeMenu';
import { Icon } from '../icons';
import { emojiName } from '../components/ReactionTray';
import { useSavedReactions } from '../reactions';
import { FaceIcon } from './ReactStrip';
import { hasSkill, skillTip, type MessageReactApi } from './messageReact';

type Target = { message: InboxMessageWire; api: MessageReactApi } | null;
const PlusReactTarget = createContext<Target>(null);

/** Offers React in the + of the reply box inside it while `message` takes a plain reaction. */
export function PlusReact({ message, api, children }: { message: InboxMessageWire | null; api: MessageReactApi; children: ReactNode }) {
  const on = !!message && api.offered(message) && api.plain();
  const value = useMemo(() => (on ? { message: message!, api } : null), [on, message, api]);
  return <PlusReactTarget.Provider value={value}>{children}</PlusReactTarget.Provider>;
}

export const usePlusReact = () => useContext(PlusReactTarget);

const nameOf = (r: InboxReaction) => (hasSkill(r) ? skillTip(r) : r.label || emojiName(r.emoji).replace(/^./, (c) => c.toUpperCase()));

export function PlusReactRow({ onOpen }: { onOpen: () => void }) {
  return (
    <Menu.Item className="ib-pmi" label="React" closeOnClick={false} onClick={onOpen} data-reply-plus-item="react">
      <FaceIcon size={15} />
      React
      <span className="ib-zsub">
        <Icon name="chevR" size={13} />
      </span>
    </Menu.Item>
  );
}

export function PlusReactList({ target, onBack }: { target: NonNullable<Target>; onBack: () => void }) {
  const saved = useSavedReactions();
  const { message, api } = target;
  const body = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => focusAfterSwap(() => body.current?.querySelector<HTMLElement>('[data-plus-reaction]')), []);
  const row = (reaction: InboxReaction | null, emoji: string, name: string) => (
    <Menu.Item key={emoji} className="ib-pmi" label={name} data-plus-reaction={emoji} onClick={(e) => api.react(message, reaction, e.currentTarget.querySelector('.ib-react-e'))}>
      <span className="ib-react-e ib-plus-e" aria-hidden="true">{emoji}</span>
      {name}
    </Menu.Item>
  );
  return (
    <div ref={body} data-plus-react="">
      <BackRow label="React" onBack={onBack} />
      {row(null, '👍', 'Looks good')}
      {saved.map((r) => row(r, r.emoji, nameOf(r)))}
    </div>
  );
}
