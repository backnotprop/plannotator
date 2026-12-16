/** Decision mode's end screen, and what each agent's chip says of its reply (DecisionMode.tsx draws both). */
import { useEffect, useRef } from 'react';
import type { InboxDecision, InboxListRow } from '@plannotator/core/inbox-types';
import type { OutboxView } from '../api';
import { agentName, formatCount } from '../format';
import { HostMark, Icon } from '../icons';
import { heldSendLine } from './farThread';
import { AFTER_SEND_ORDER, AFTER_SEND_WORDS, afterSendOf, chipDomKey, failedWords, groupIds, sessionChips, type GroupSend, type QueueState, type SessionChip } from './model';

export function agentLabel(decision: InboxDecision): string {
  return agentName(decision.message.author);
}

/** What a chip says about its session's reply. */
export function chipSend(chip: SessionChip, sends: ReadonlyMap<string, GroupSend>, rows: ReadonlyMap<string, InboxListRow>, busy: ReadonlyMap<string, boolean>, queue: QueueState, outbox?: ReadonlyMap<string, OutboxView>):
  | { kind: 'none' }
  | { kind: 'draft'; key: string }
  | { kind: 'failed'; key: string; error: string; words: string }
  | { kind: 'words'; text: string; held?: boolean } {
  for (const key of chip.groups) {
    const state = sends.get(key);
    if (state?.kind === 'draft') return { kind: 'draft', key };
    if (state?.kind === 'failed') return { kind: 'failed', key, error: state.error, words: failedWords(state) };
  }
  // A reply held for the linked computer the thread lives on: "Will send when Laptop is back" until it lands there.
  for (const key of chip.groups) {
    const state = sends.get(key);
    const line = state?.kind === 'sent' ? heldSendLine(state.held, outbox) : null;
    if (line?.tone === 'failed') return { kind: 'failed', key, error: line.text, words: line.text };
    if (line) return { kind: 'words', text: line.text, held: true };
  }
  const sent = chip.groups.map((key) => ({ key, state: sends.get(key) })).filter((g) => g.state?.kind === 'sent' || g.state?.kind === 'sending');
  if (sent.length === 0) return { kind: 'none' };
  if (sent.some((g) => g.state!.kind === 'sending')) return { kind: 'words', text: 'Sending' };
  const stages = sent.map((g) => {
    const first = groupIds(queue, g.key).map((id) => queue.cache.get(id)).find(Boolean);
    return afterSendOf(first ? rows.get(first.thread.id) : undefined, (g.state as { at: string }).at, busy.get(g.key) ?? null);
  });
  const least = stages.reduce((a, b) => (AFTER_SEND_ORDER.indexOf(a) <= AFTER_SEND_ORDER.indexOf(b) ? a : b));
  return { kind: 'words', text: AFTER_SEND_WORDS[least] };
}

/**
 * The end. `sent`: the last answer went: it says so and closes by itself, so nothing here is left to press. Else what
 * each agent did with its reply, and while answers still wait for Send, that they do. The check is for what is done: it
 * never shows over answers that have not gone, nor while one is held for a computer that is away (`waiting`).
 */
export function EndScreen(props: { queue: QueueState; sends: ReadonlyMap<string, GroupSend>; rows: ReadonlyMap<string, InboxListRow>; busy: ReadonlyMap<string, boolean>; outbox?: ReadonlyMap<string, OutboxView>; unsent: number; sent?: boolean; waiting?: boolean; onClose: () => void }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus({ preventScroll: true }), []);
  const chips = props.queue.globalQueue ? [] : sessionChips(props.queue);
  const handled = props.queue.order.filter((id) => {
    const reason = props.queue.gone.get(id);
    return reason !== 'replaced' && reason !== 'closed';
  }).length;
  return (
    <div className="ib-dm-end" data-decision-end="">
      {(props.sent || (props.unsent === 0 && !props.waiting)) && (
        <span className="ib-dm-endmark" data-decision-end-check="" aria-hidden="true">
          <Icon name="check" size={28} />
        </span>
      )}
      <h2 ref={ref} tabIndex={-1}>
        {props.sent ? 'Sent' : props.unsent > 0 ? `${formatCount(props.unsent)} ${props.unsent === 1 ? 'answer' : 'answers'} ready to send` : 'Nothing waits on you'}
      </h2>
      {!props.sent && (
        <p>
          {props.unsent > 0 ? 'Nothing has gone out yet.' : `${formatCount(handled)} ${handled === 1 ? 'decision' : 'decisions'}.`}
          {!props.queue.globalQueue && ' Each agent gets one reply per thread.'}
        </p>
      )}
      {chips.length > 0 && (
        <ul className="ib-dm-endlist">
          {chips.map((chip) => {
            const send = chipSend(chip, props.sends, props.rows, props.busy, props.queue, props.outbox);
            const words =
              send.kind === 'words'
                ? send.text
                : send.kind === 'draft'
                  ? 'Send it from the thread (draft reply)'
                  : send.kind === 'failed'
                    ? send.words
                    : chip.dots.some((d) => d.state === 'done')
                      ? 'Draft, not sent'
                      : 'Nothing to send';
            return (
              <li key={chip.key} data-decision-end-row={chipDomKey(chip.key)}>
                <HostMark host={chip.host} agent={chip.session} />
                <span>
                  <b>{chip.name}</b> · {chip.label}
                </span>
                <span className="ib-dm-endstate">{words}</span>
              </li>
            );
          })}
        </ul>
      )}
      {!props.sent && (
        // While answers wait, the one filled button is the foot's Send.
        <button type="button" className={props.unsent > 0 ? 'ib-btn' : 'ib-btn ib-pri'} data-decision-back="" onClick={props.onClose}>
          Back to the Inbox
        </button>
      )}
    </div>
  );
}
