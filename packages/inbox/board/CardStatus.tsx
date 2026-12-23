import { useState, type ReactNode } from 'react';
import { inboxAgentName, type InboxCardWire } from '@plannotator/core/inbox-types';
import { AuthorMark, Icon } from '../icons';
import { cardAge } from './model';
import { StateSign } from './BoardCard';
import { cardHolder, stateWords, type CardState } from './cardState';

/** "Give to an agent", where the agent's name goes; the name, once one has the card. Both open the same list. */
export function GiveButton({ words, open, onToggle, className = '' }: { words: string; open: boolean; onToggle: () => void; className?: string }) {
  return (
    <button type="button" className={`ib-btn ib-give-b ${className}`} aria-haspopup="listbox" aria-expanded={open} data-card-give="" data-compose-to="" onClick={onToggle}>
      {words}
      <Icon name="chevD" size={14} />
    </button>
  );
}

export function CardHolderName({ card, name, gives, open, onToggle }: { card: InboxCardWire; name: string | null; gives: boolean; open: boolean; onToggle: () => void }) {
  const holder = cardHolder(card);
  if (!holder) return null;
  const inner = (
    <>
      <AuthorMark author={holder} tip={false} />
      <b>{inboxAgentName(holder)}</b>
      {name && (
        <span className="ib-crdp-sn" dir="auto">
          {name}
        </span>
      )}
    </>
  );
  if (!gives)
    return (
      <span className="ib-crdp-ag" data-card-holder="">
        {inner}
      </span>
    );
  return (
    <button type="button" className="ib-crdp-ag" aria-haspopup="listbox" aria-expanded={open} aria-label={`${[inboxAgentName(holder), name].filter(Boolean).join(', ')}. Give to another agent`} data-card-holder="" data-card-give="" data-compose-to="" onClick={onToggle}>
      {inner}
      <Icon name="chevD" size={14} />
    </button>
  );
}

/** How the opened card stands with its agent, with the one thing to do about it at the line's end. */
export function CardStatus({
  card,
  state,
  now,
  text,
  id,
  onAnswer,
  onTakeBack,
  onAsk,
  onTryAgain,
}: {
  card: InboxCardWire;
  state: CardState;
  now: number;
  text: (words: string) => ReactNode;
  id: string;
  onAnswer: (() => void) | null;
  onTakeBack: (() => Promise<void>) | null;
  onAsk: (() => Promise<void>) | null;
  onTryAgain: () => void;
}) {
  if (state.kind === 'none') return null;
  if (state.kind === 'needs')
    return (
      <div className="ib-crdp-you" data-card-needs-you="" id={id}>
        <span dir="auto">
          <b>Needs you:</b> {text(state.text)}
        </span>
        {onAnswer && (
          <button type="button" className="ib-btn ib-sm ib-crdp-ans" onClick={onAnswer} data-card-answer="">
            Answer
            <Icon name="arrowUpRight" size={13} />
          </button>
        )}
      </div>
    );
  const who = card.agent?.kind === 'agent' ? inboxAgentName(card.agent) : 'Its agent';
  const said = card.said && <>Last word: “{text(card.said)}”</>;
  return (
    <div className="ib-crdp-st" data-card-state={state.kind} id={id}>
      <StateSign state={state} />
      <span className="ib-crdp-stt" dir="auto">
        {state.kind === 'giving' && 'Sending…'}
        {state.kind === 'waiting' && 'Sent, not picked up yet'}
        {state.kind === 'unsent' && <>Could not be sent.{state.why && ` ${state.why}`}</>}
        {state.kind === 'ended' && (
          <>
            {who} ended before it was done. {said}
          </>
        )}
        {state.kind === 'stopped' && (
          <>
            {stateWords(state, null)}. {said}
          </>
        )}
        {state.kind === 'working' && (
          <>
            {card.said ? text(card.said) : 'Picked up'}
            {card.said && <span className="ib-crdp-stat"> {cardAge(card.heard_at, now).short}</span>}
          </>
        )}
      </span>
      {state.kind === 'waiting' && onTakeBack && <LineAction words="Take back" mark="take-back" run={onTakeBack} />}
      {state.kind === 'working' && onAsk && <LineAction words="Ask for an update" mark="ask" run={onAsk} />}
      {state.kind === 'unsent' && (
        <button type="button" className="ib-cst-do" onClick={onTryAgain} data-card-try-again="">
          Try again
        </button>
      )}
    </div>
  );
}

function LineAction({ words, mark, run }: { words: string; mark: string; run: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className="ib-cst-do"
      aria-disabled={busy}
      data-card-line={mark}
      onClick={async () => {
        if (busy) return;
        setBusy(true);
        await run();
        setBusy(false);
      }}
    >
      {words}
    </button>
  );
}
