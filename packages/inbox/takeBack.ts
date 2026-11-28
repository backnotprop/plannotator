import { useCallback, useState, type SetStateAction } from 'react';
import type { InboxDraft, InboxMessageWire, InboxReplyDraft } from '@plannotator/core/inbox-types';
import { InboxApiError, InboxHeldError, inboxApi } from './api';
import { useHeldWrite, type HeldScope } from './components/heldWrite';
import { offeredWithTyped } from './thread/draftTakes';

export const TAKE_BACK_LABEL = 'Take back';

export interface TakeBackState {
  id: string;
  busy: boolean;
  line: string | null;
  note: string | null;
}

export function takeBackRefusal(error: unknown, name: string): string {
  if (error instanceof InboxApiError && error.code === 'agent_has_it') {
    return error.by === 'handing'
      ? `${name} is picking up its messages right now, so this can't be taken back. Try again in a few seconds.`
      : `${name} already has this message, so it can't be taken back. Reply below to change it.`;
  }
  if (error instanceof InboxApiError && (error.code === 'cannot_take_back' || error.code === 'taken_back')) return error.message;
  return 'It was not taken back. Try again.';
}

/** A reply that sent answers (to questions or action items) is never taken back: the server refuses it. */
export const carriesAnswers = (message: InboxMessageWire, messages: readonly InboxMessageWire[]): boolean =>
  messages.some((m) => [...(m.questions ?? []), ...(m.actions ?? [])].some((q) => q.sent_reply_id === message.id));

export function takeBackOffered(message: InboxMessageWire, only: boolean, messages: readonly InboxMessageWire[]): boolean {
  if (message.author.kind !== 'person' || message.delivery || message.taken_back_at || message.read_by_agent || message.launch || message.handoff || message.review_verdict) return false;
  if (message.ack_of || message.tidy || (message.set_aside?.length ?? 0) > 0 || (message.reopened?.length ?? 0) > 0 || (message.reask?.length ?? 0) > 0) return false;
  if (message.tags?.some((tag) => tag.delivery || tag.read_at)) return false;
  if ((message.sent_annotations ?? 0) > 0 || carriesAnswers(message, messages)) return false;
  return message.id !== message.thread_id || only;
}

/**
 * A take-back that landed after the person typed in the reply box: the taken-back draft (`offered`, which holds the
 * box's words of the press, `from`, after its own) and what was typed since, nothing replaced (as Restore draft joins
 * them, offeredWithTyped).
 */
export function lateTakenBack(offered: string, from: string, typed: string): string {
  if (typed === from) return offered;
  if (from.trim() !== '' && offered.endsWith(from) && typed.startsWith(from)) return offered + typed.slice(from.length);
  return offeredWithTyped(offered, '', typed).text;
}

export function useTakeBack(host: {
  settle: () => Promise<boolean>;
  reload: () => Promise<InboxReplyDraft | null | undefined>;
  /** `late`: it landed after the box may have changed (files attached meanwhile stay, as Restore draft keeps them). */
  fill: (draft: InboxReplyDraft, late: boolean) => void;
  compose: (draft: InboxDraft) => void;
  changed: () => Promise<void>;
  /** The thread's held writes (its pane's): a take-back held for its linked computer is a status until it confirms. */
  scope?: HeldScope;
  /** The reply box's words now (none when it is shut): a take-back that lands late keeps what was typed meanwhile. */
  typed?: () => string;
}) {
  const [state, setState] = useState<TakeBackState | null>(null);
  const setLine = useCallback((next: SetStateAction<string | null>) => setState((s) => (s ? { ...s, line: typeof next === 'function' ? next(s.line) : next } : s)), []);
  const held = useHeldWrite(setLine, host.scope);
  /** `from`: the box's words when Take back was pressed, for one that landed late (the box may hold more by now). */
  const took = async (id: string, name: string, answer: Awaited<ReturnType<typeof inboxApi.takeBack>>, from: string | null = null) => {
    if (answer.compose) {
      setState(null);
      host.compose(answer.compose);
      return;
    }
    const draft = (await host.reload()) ?? answer.draft;
    if (draft) host.fill(from === null ? draft : { ...draft, body: lateTakenBack(draft.body, from, host.typed?.() ?? '') }, from !== null);
    setState({ id, busy: false, line: null, note: `Taken back. ${name} never got it. Send it again when it's ready.` });
    await host.changed();
  };
  const take = async (id: string, name: string) => {
    setState({ id, busy: true, line: null, note: null });
    if (!(await host.settle())) {
      setState({ id, busy: false, line: 'Your reply is still saving. Try again in a moment.', note: null });
      return;
    }
    const from = host.typed?.() ?? '';
    try {
      await took(id, name, await inboxApi.takeBack(id));
    } catch (error) {
      // Held for the thread's linked computer: nothing failed, and Take back stays busy (a second press would send it
      // again); once it confirms, taken back as above. Refused there: its words, and Take back again.
      if (error instanceof InboxHeldError) {
        setState({ id, busy: true, line: null, note: null });
        held.say(error, '', {
          delivered: (answer) => void took(id, name, (answer ?? {}) as Awaited<ReturnType<typeof inboxApi.takeBack>>, from),
          lost: () => setState((s) => (s?.id === id ? { ...s, busy: false } : s)),
        });
      } else setState({ id, busy: false, line: takeBackRefusal(error, name), note: null });
    }
  };
  return { state, take, held, clear: () => setState(null) };
}
