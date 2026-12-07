/**
 * One message's whole place in the thread pane (inside its `<article>`), drawn again only when what it shows changed.
 *
 * The pane draws on every change of the window: an agent's message in another thread (a list read), one arriving in this
 * thread, a Send. parts/MessageView.tsx already kept each message's head and body, but everything around them drew
 * again for every message of the thread on each of those: the arming scope, a folded message's line (its tips, mark,
 * snippet and chips), and an open message's foot (its delivered line, its reaction face, a combine note). On a long
 * thread at the owner's scale that was about 2,000 components per draw for nothing that changed.
 *
 * As in MessageView, `data` holds plain values and the pane's stable ref to its newest handlers (`acts`), compared field by
 * field (a plain object or an array by what it holds, one level down). What only some messages show (files, a guide
 * card, the thread's last message's delivery lines) comes in `slots`, drawn by the pane: null for most messages, so
 * those keep their last draw; a message with one draws again with the pane, as before.
 */
import { memo, type ReactNode } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { ArmScope, type MessageArms } from '../messageArming';
import { Tip } from '../components/Tip';
import { CombineLeftNote } from '../components/Tidy';
import { ReactFace } from '../thread/ReactStrip';
import type { FoldSnippet, Holding } from '../folding';
import type { InboxCombineLeft } from '@plannotator/core/inbox-types';
import { AckPill } from './AckPill';
import { labelledAuthorName } from './AuthorName';
import { DeliveredLine } from './EndedActions';
import { HoldingChips, SnippetText } from './FoldLine';
import { HeadMark } from './MessageHead';
import type { MessageActsRef } from './messageActs';
import { MessageView, sameMessageData, type MessageViewData } from './MessageView';
import type { RecipientConnection } from '../deliveryLine';

/** A plain object (not a React element: an element is compared by identity). */
const plain = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype && !('$$typeof' in value);

/** The same value: the same object, or an array or a plain object holding the same values (`depth` levels down). */
export function samePlain(a: unknown, b: unknown, depth = 3): boolean {
  if (Object.is(a, b)) return true;
  if (depth === 0) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => samePlain(x, b[i], depth - 1));
  if (plain(a) && plain(b)) {
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && samePlain(a[key], b[key], depth - 1));
  }
  return false;
}

export interface FoldedLineData {
  arms: MessageArms;
  acts: MessageActsRef;
  message: InboxMessageWire;
  label: string;
  isNew: boolean;
  name: string;
  named: boolean;
  nameTip: string;
  authorLabel: string | null;
  snippet: FoldSnippet;
  snippetWords: string;
  holdings: Holding[];
  time: string;
  fullWhen: string;
}

/** A folded message's one line (the button that opens it). */
export const FoldedLine = memo(
  function FoldedLine({ data }: { data: FoldedLineData }) {
    const { message, name, named, authorLabel, snippet } = data;
    return (
      <ArmScope arms={data.arms} id={message.id}>
        <button type="button" className={`ib-fline${data.isNew ? ' ib-fl-unread' : ''}`} data-fold-head="" aria-expanded={false} aria-label={data.label} onClick={() => data.acts.current.toggleMessage(message.id)}>
          <HeadMark message={message} />
          <Tip content={data.nameTip} cut={!authorLabel && !named}>
            {authorLabel ? (
              labelledAuthorName({ agent: name, label: authorLabel, hidden: true })
            ) : (
              <span className="ib-fl-nm" data-session-name={named ? '' : undefined}>
                {named ? <bdi>{name}</bdi> : name}
              </span>
            )}
          </Tip>
          {/* An answers snippet is shortened (each prompt cut at a word): its whole text always; words only while cut. */}
          <Tip content={data.snippetWords} cut={snippet.kind !== 'answers'}>
            <span className="ib-fl-sn" dir="auto" data-snippet={snippet.kind}>
              <SnippetText snippet={snippet} />
            </span>
          </Tip>
          <HoldingChips holdings={data.holdings} />
          <Tip content={data.fullWhen}>
            <span className="ib-fl-tm">
              {data.isNew && <span className="ib-newtag">New</span>}
              {data.time}
            </span>
          </Tip>
        </button>
      </ArmScope>
    );
  },
  (before, after) => sameFields(before.data as unknown as Record<string, unknown>, after.data as unknown as Record<string, unknown>),
);

/** What an open message draws only for some messages; the pane draws each (null where the message has none). */
export interface OpenMessageSlots {
  /** The header's band of attachments. */
  band: ReactNode;
  /** In the body's place (a re-ask's note), or before it (the review's ask, a sent reply's quote). */
  pre: ReactNode;
  /** Files and pictures. */
  files: ReactNode;
  /** A guide or review card. */
  guide: ReactNode;
  /** The thread's last message: what waits on it, its run and its sessions' lines. */
  last: ReactNode;
  /** The thread's last message: its delivery, after the delivered line. */
  delivery: ReactNode;
  /** A take-back's line, and the last message's saved and moved lines. */
  after: ReactNode;
}

export interface OpenMessageData {
  arms: MessageArms;
  id: string;
  revealed: boolean;
  /** The head's and the body's MessageView data and module-level draw (MessageHead.tsx, the pane's drawMessageBody). */
  head: MessageViewData;
  drawHead: (data: never) => ReactNode;
  /** Null when a re-ask's note takes the body's place. */
  body: MessageViewData | null;
  drawBody: (data: never) => ReactNode;
  /** The question cards' voice (the thread's Other fields): wraps the body. */
  wrapBody: (cards: ReactNode) => ReactNode;
  /** An agent's message: what a combine left out (CombineLeftNote draws nothing without it). */
  combineLeft: InboxCombineLeft | null;
  ack: { ack: NonNullable<InboxMessageWire['ack']>; agent: string; wakes: boolean; connection: RecipientConnection | null | undefined } | null;
  delivered: string | null;
  /** The reaction face (never on a phone). */
  react: { plain: boolean } | null;
  slots: OpenMessageSlots;
}

/** An open message: its head, body and foot. */
export const OpenMessage = memo(
  function OpenMessage({ data }: { data: OpenMessageData }) {
    const { slots, id } = data;
    return (
      <ArmScope arms={data.arms} id={id}>
        <MessageView data={data.head} draw={data.drawHead as Draw} />
        <div className="ib-msg" data-revealed={data.revealed ? '' : undefined}>
          {slots.band}
          {slots.pre}
          {data.body && data.wrapBody(<MessageView data={data.body} draw={data.drawBody as Draw} />)}
          {slots.files}
          {data.combineLeft !== null && <CombineLeftNote left={data.combineLeft} />}
          {slots.guide}
          {data.ack && <AckPill ack={data.ack.ack} agent={data.ack.agent} wakes={data.ack.wakes} connection={data.ack.connection} messageId={id} />}
          {slots.last}
          <DeliveredLine text={data.delivered} />
          {slots.delivery}
          {slots.after}
          {data.react && <ReactFace messageId={id} plain={data.react.plain} />}
        </div>
      </ArmScope>
    );
  },
  (before, after) => {
    const a = before.data, b = after.data;
    if (a.drawHead !== b.drawHead || a.drawBody !== b.drawBody || !sameMessageData(a.head, b.head)) return false;
    if (a.body !== b.body && !(a.body && b.body && sameMessageData(a.body, b.body))) return false;
    const { head: _h, body: _b, ...restA } = a;
    const { head: _h2, body: _b2, ...restB } = b;
    return sameFields(restA, restB);
  },
);

type Draw = (data: MessageViewData) => ReactNode;

function sameFields(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && samePlain(a[key], b[key]));
}
