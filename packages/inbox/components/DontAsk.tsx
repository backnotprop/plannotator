/**
 * "Don't ask again" on an answered question card (core `InboxDontAsk`; server inbox-dont-ask.ts).
 *
 * After Skip, once the card is answered (a pick, an Other answer or a text answer, in the draft or sent): one quiet
 * "Don't ask again". One tap ticks it, another unticks it; the agent is asked for a rule with the Send, or by a note
 * at once when the answer already went. Ticked, it is one raised badge, "✓ Don't ask again" and a ⋯ ("Write it
 * yourself", its tooltip and name) that opens the card's own note-style field with a draft made from the card; Add
 * rule saves it straight into the person's rules, Cancel gives focus back to the ⋯. Once a
 * rule is in, "Added to your rules · Undo" ("Already in your rules", with no Undo, when the rules held the line
 * already), and the rule's one line under the foot (a tap shows it whole).
 *
 * Drawn through ui's QuestionFoot seam; Cancel and Add rule take the status's place at the foot's right
 * (`footerEnd`, through the card's renderFooter). A plain unanswered card looks exactly as before.
 */
import { createContext, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxDontAsk, InboxMessageWire, InboxQuestion } from '@plannotator/core/inbox-types';
import type { IndexedQuestion, QuestionAnswer } from '@plannotator/core/question-block';
import { QuestionFootProvider, type QuestionFootTools } from '@plannotator/ui/components/QuestionFoot';
import { inboxDontAskAnswered, inboxDontAskDraft } from '@plannotator/core/inbox-questions';
import { post } from '../api';
import { linkedMachineFacts, machineOf, messageUrl, selfMachineId } from '../inboxUrl';
import { INBOX_RULES_MARK } from '@plannotator/core/inbox-types';
import { Tip } from './Tip';
import { QuestionMessageContext } from '../questionUploads';

type Press = { on: boolean } | { rule: string } | { undo: true };

/** The window's press, on the machine that owns the message: the question as that Inbox now has it. */
export const pressDontAsk = (messageId: string, key: string, press: Press) =>
  post<{ question: InboxQuestion }>(messageUrl(messageId, `/questions/${encodeURIComponent(key)}/dont-ask`), press);

/** Whether the machine that owns this message takes "Don't ask again" (this one; a linked one once it says `rules`). */
export function dontAskServedFor(messageId: string): boolean {
  const machine = machineOf(messageId);
  if (!machine || machine === selfMachineId()) return true;
  return linkedMachineFacts(machine)?.marks.includes(INBOX_RULES_MARK) ?? false;
}

/** The note's field, as ui's card draws it. */
const FIELD =
  'annotation-exclude block min-h-[54px] w-full resize-y rounded-[7px] border border-border bg-background px-2.5 py-2 text-[13.5px] leading-normal text-foreground outline-none placeholder:text-muted-foreground/70 focus:border-ring focus:ring-1 focus:ring-ring';
/** The card's own Save answer. */
const ADD =
  'whitespace-nowrap rounded-md bg-primary px-2.5 py-[3px] text-[12.5px] font-medium text-primary-foreground hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-60';

/** Whether the card's answer is one a rule can be made from: the draft's while it is open, the sent one after. */
function answeredNow(wire: InboxQuestion, drawn: QuestionAnswer | undefined): boolean {
  if (wire.state === 'sent') return inboxDontAskAnswered(wire.answer);
  return (wire.state === 'open' || wire.state === 'picked') && inboxDontAskAnswered(drawn);
}

export function useDontAsk(message: InboxMessageWire, on: boolean): { tools: QuestionFootTools | null; footerEnd: (key: string) => ReactNode | null } {
  // What a press answered, until the thread's next read says it (the read replaces it).
  const [told, setTold] = useState<ReadonlyMap<string, InboxDontAsk | null>>(new Map());
  const [editing, setEditing] = useState<{ key: string; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<{ key: string; text: string } | null>(null);
  const [whole, setWhole] = useState<string | null>(null);
  useEffect(() => setTold(new Map()), [message.questions]);

  const stateOf = (wire: InboxQuestion): InboxDontAsk | null => (told.has(wire.key) ? (told.get(wire.key) ?? null) : (wire.dont_ask ?? null));
  const wireOf = (key: string) => message.questions?.find((q) => q.key === key && q.kind !== 'action');

  const press = useCallback(
    async (key: string, body: Press) => {
      setBusy(key);
      setError(null);
      try {
        const { question } = await pressDontAsk(message.id, key, body);
        setTold((now) => new Map(now).set(key, question.dont_ask ?? null));
        return true;
      } catch (cause) {
        setError({ key, text: cause instanceof Error ? cause.message : 'Not saved.' });
        return false;
      } finally {
        setBusy(null);
      }
    },
    [message.id],
  );
  const pressRef = useRef(press);
  pressRef.current = press;
  // Each ticked card's ⋯, so Cancel gives it focus back.
  const moreRef = useRef(new Map<string, HTMLButtonElement>());

  const start = (question: IndexedQuestion, answer: QuestionAnswer | undefined): ReactNode => {
    const wire = wireOf(question.question.key);
    if (!wire) return null;
    const key = wire.key;
    const state = stateOf(wire);
    if (state?.rule) {
      // The rules already held the line (it went into no slot): Undo would take out nothing, so none is offered.
      if (state.rule.slots.length === 0) {
        return (
          <span className="ib-da-added" data-dont-ask-added="">
            Already in your rules
          </span>
        );
      }
      return (
        <span className="ib-da-added" data-dont-ask-added="">
          Added to your rules ·
          <button type="button" className="ib-da-b ib-da-undo" disabled={busy === key} onClick={() => void pressRef.current(key, { undo: true })}>
            Undo
          </button>
        </span>
      );
    }
    // A tick over a draft answer turned Skip shows nothing (the Inbox drops it when the answer saves, or on the Send).
    const unanswered = wire.state !== 'sent' && !!answer && !inboxDontAskAnswered(answer);
    if (state ? unanswered : !answeredNow(wire, answer)) return null;
    const writing = editing?.key === key;
    const tick = (
      <button
        type="button"
        className="ib-da-b"
        aria-pressed={!!state}
        // Not `disabled` while the press is out: a focused button that turns disabled loses focus.
        aria-disabled={busy === key || undefined}
        data-dont-ask=""
        onClick={() => {
          if (busy === key) return;
          if (state) setEditing(null);
          void pressRef.current(key, { on: !state });
        }}
      >
        {state && <span aria-hidden="true">✓ </span>}
        Don't ask again
      </button>
    );
    // Ticked: one raised badge, the tick and its ⋯ ("Write it yourself": the card's own draft rule, in its field).
    // Unticked, the same span draws nothing of its own (`display: contents`): one element in both states, so a
    // keyboard toggle keeps the focused button (a new wrapper would remount it and drop focus to the page).
    const more = state && (
      <Tip content="Write it yourself">
        <button
          type="button"
          className="ib-da-b ib-da-more"
          aria-label="Write it yourself"
          aria-expanded={writing}
          data-dont-ask-write=""
          ref={(button) => {
            if (button) moreRef.current.set(key, button);
            else moreRef.current.delete(key);
          }}
          onClick={() => setEditing(writing ? null : { key, text: inboxDontAskDraft(wire.prompt, wire.state === 'sent' ? wire.answer : answer) })}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" fill="currentColor">
            <circle cx="3.5" cy="8" r="1.4" />
            <circle cx="8" cy="8" r="1.4" />
            <circle cx="12.5" cy="8" r="1.4" />
          </svg>
        </button>
      </Tip>
    );
    return (
      <span className={state ? 'ib-da-badge' : 'ib-da-plain'} data-dont-ask-badge={state ? '' : undefined}>
        {tick}
        {more}
      </span>
    );
  };

  const above = (question: IndexedQuestion): ReactNode => {
    if (editing?.key !== question.question.key) return null;
    return (
      <div className="mt-2" data-dont-ask-field="">
        <textarea
          ref={(field) => {
            if (field && !field.dataset.daFocused) {
              field.dataset.daFocused = '1';
              field.focus();
            }
          }}
          className={FIELD}
          aria-label="Rule for your agents"
          value={editing.text}
          onChange={(event) => setEditing({ key: editing.key, text: event.target.value })}
        />
      </div>
    );
  };

  const below = (question: IndexedQuestion): ReactNode => {
    const key = question.question.key;
    const wire = wireOf(key);
    const rule = wire ? stateOf(wire)?.rule : null;
    if (error?.key === key) {
      return (
        <p className="ib-da-err" role="alert">
          {error.text}
        </p>
      );
    }
    if (!rule) return null;
    const open = whole === key;
    return (
      <button type="button" className="ib-da-rule" aria-expanded={open} data-open={open || undefined} data-dont-ask-rule="" onClick={() => setWhole(open ? null : key)}>
        {rule.text}
      </button>
    );
  };

  const tools = useMemo<QuestionFootTools | null>(
    () => (on && message.author.kind === 'agent' && (message.questions?.length ?? 0) > 0 ? { start, above, below } : null),
    // Every state the three draw from: a new value redraws the cards (the context reaches them past ui's memo).
    [on, message, told, editing, busy, error, whole],
  );

  const footerEnd = (key: string): ReactNode | null => {
    if (!tools || editing?.key !== key) return null;
    const text = editing.text;
    return (
      <>
        <button
          type="button"
          className="ib-da-b"
          onClick={() => {
            setEditing(null);
            // Back to the ⋯ that opened the field.
            moreRef.current.get(key)?.focus();
          }}
          data-dont-ask-cancel=""
        >
          Cancel
        </button>
        <button
          type="button"
          className={ADD}
          disabled={busy === key || text.trim() === ''}
          data-dont-ask-add=""
          onClick={() => {
            void pressRef.current(key, { rule: text }).then((saved) => {
              if (saved) setEditing(null);
            });
          }}
        >
          Add rule
        </button>
      </>
    );
  };
  return { tools, footerEnd };
}

/** Cancel and Add rule at the foot's right, for the card's renderFooter (parts/MessageBody/useQuestionCards). */
export const DontAskFooterEnd = createContext<((key: string) => ReactNode | null) | null>(null);

/**
 * One message's cards with "Don't ask again" (a thread and decision mode; not the tour, not an archived thread). On a
 * linked computer's thread the press goes to that computer, whose rules are the same list (core mark `rules`).
 */
export function DontAskCards({ message, on, children }: { message: InboxMessageWire; on: boolean; children: ReactNode }) {
  const { tools, footerEnd } = useDontAsk(message, on && dontAskServedFor(message.id));
  // Which message the cards are (a picture still uploading into one of them: questionUploads.ts).
  const card = useMemo(() => ({ id: message.id, thread_id: message.thread_id }), [message.id, message.thread_id]);
  return (
    <QuestionFootProvider value={tools}>
      <DontAskFooterEnd.Provider value={tools ? footerEnd : null}>
        <QuestionMessageContext.Provider value={card}>{children}</QuestionMessageContext.Provider>
      </DontAskFooterEnd.Provider>
    </QuestionFootProvider>
  );
}
