import { useCallback, useEffect, useState, type SetStateAction } from 'react';
import { inboxSavedResume, type InboxDraft, type InboxMessageWire, type InboxReplyDraft, isPersonAuthor } from '@plannotator/core/inbox-types';
import { bringsBack } from './broughtBack';
import { InboxApiError, InboxHeldError, inboxApi } from './api';
import { useHeldWrite, type HeldScope } from './components/heldWrite';
import { linkedMachineFacts, onLinkedMachines } from './inboxUrl';
import { deliveredRefusal } from './machines';

export const TAKE_BACK_LABEL = 'Take back';
/** The same press where several messages wait together: it takes back the newest one. */
export const TAKE_BACK_LAST_LABEL = 'Take back last';

export interface TakeBackState {
  id: string;
  busy: boolean;
  line: string | null;
  note: string | null;
  /** The line says it cannot be taken back as it is now; `machine`: the linked computer that is away, when that is why. */
  cannot?: { machine: string | null };
}

/** `refusal`: the error, or a held take-back's answer from the thread's linked computer (`{ error, code, by }`). */
export function takeBackRefusal(refusal: unknown, name: string): string {
  // The agent has it (`agent_has_it`), or it was delivered (`already_delivered`): one truthful line for both.
  if (deliveredRefusal(refusal)) {
    return (refusal as { by?: unknown }).by === 'handing'
      ? `${name} is picking up its messages right now, so this can't be taken back. Try again in a few seconds.`
      : `${name} already has this message, so it can't be taken back. Reply below to change it.`;
  }
  const error = refusal;
  if (error instanceof InboxApiError && (error.code === 'cannot_take_back' || error.code === 'taken_back')) return error.message;
  return 'It was not taken back. Try again.';
}

/**
 * A reply that sent answers (to questions or action items) is taken back like words: its answers go back onto their
 * cards as unsent picks. One that sent review comments is not: the server refuses it.
 */
export function takeBackOffered(message: InboxMessageWire, only: boolean): boolean {
  // A saved reply's Resume not taken yet (starting, or failed) leaves it the saved reply it was: it can be taken back.
  if (!isPersonAuthor(message.author) || message.delivery || message.taken_back_at || message.t3_queued || message.tags?.some((tag) => tag.t3_queued && !tag.delivery) || message.read_by_agent || (message.launch && !inboxSavedResume(message.launch)) || message.handoff || message.review_verdict || message.plan_result) return false;
  if (message.ack_of || message.tidy || (message.set_aside?.length ?? 0) > 0 || (message.reopened?.length ?? 0) > 0 || (message.reask?.length ?? 0) > 0) return false;
  if (message.tags?.some((tag) => tag.delivery || tag.read_at) || message.started?.some((start) => start.has)) return false;
  if ((message.sent_annotations ?? 0) > 0) return false;
  return message.id !== message.thread_id || only;
}

/** How the server joins the taken-back words and the reply draft it kept (inbox-take-back.ts `joined`). */
const KEPT_AFTER = '\n\n';

/**
 * The taken-back words in `offered`, without a kept draft the server put after them that `fits` (the whole of
 * `offered`, or what follows one blank line), or null when none fits. The longest such draft is taken first.
 */
const takenBefore = (offered: string, fits: (kept: string) => boolean): string | null => {
  const starts = [0];
  for (let at = offered.indexOf(KEPT_AFTER); at !== -1; at = offered.indexOf(KEPT_AFTER, at + 1)) starts.push(at + KEPT_AFTER.length);
  const start = starts.find((at) => offered.slice(at).trim() !== '' && fits(offered.slice(at)));
  return start === undefined ? null : start === 0 ? '' : offered.slice(0, start - KEPT_AFTER.length);
};

/**
 * A take-back that landed after the box may have changed: the taken-back draft (`offered`) and the box's words now
 * (`typed`; `from` was the box at the press). The far draft the server joined after the taken-back words may hold the
 * box's words of the press, words typed since (their save landed first; the box may hold more by now), or nothing:
 * the box ends with the taken-back words, then the person's words now, once each.
 */
export function lateTakenBack(offered: string, from: string, typed: string): string {
  if (!typed.trim()) return offered;
  const taken = takenBefore(offered, (kept) => typed.startsWith(kept.trimEnd())) ?? takenBefore(offered, (kept) => kept === from) ?? offered;
  return taken.trim() ? `${taken}${KEPT_AFTER}${typed}` : typed;
}

export function useTakeBack(host: {
  threadId: string;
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
  const away = state?.cannot?.machine ?? null;
  useEffect(() => {
    if (away === null) return;
    const isAway = () => (linkedMachineFacts(away)?.state ?? 'online') !== 'online';
    // The refusal can come before this window hears the computer is away: only a return seen from here ends the line.
    let was = isAway();
    return onLinkedMachines(() => {
      const now = isAway();
      if (was && !now) setState((s) => (s?.cannot?.machine === away ? null : s));
      was = now;
    });
  }, [away, state?.id]);
  /** `from`: the box's words when Take back was pressed, for one that landed late (the box may hold more by now). */
  const took = async (id: string, name: string, answer: Awaited<ReturnType<typeof inboxApi.takeBack>>, from: string, heldWrite = true) => {
    if (answer.compose) {
      setState(null);
      host.compose(answer.compose);
      return;
    }
    const draft = (await host.reload()) ?? answer.draft;
    const typed = host.typed?.() ?? '';
    const late = heldWrite || typed !== from;
    if (draft) host.fill(late ? { ...draft, body: lateTakenBack(draft.body, from, typed) } : draft, late);
    setState({ id, busy: false, line: null, note: `Taken back. ${name} never got it. Send it again when it's ready.` });
    await host.changed();
  };
  const take = async (id: string, name: string) => {
    const from = host.typed?.() ?? '';
    setState({ id, busy: true, line: null, note: null });
    if (!(await host.settle())) {
      setState({ id, busy: false, line: 'Your reply is still saving. Try again in a moment.', note: null });
      return;
    }
    try {
      const answer = await bringsBack(host.threadId, inboxApi.takeBack(id));
      // An online response can also arrive after typing has resumed.
      await took(id, name, answer, from, false);
    } catch (error) {
      // Held for the thread's linked computer: nothing failed, and Take back stays busy (a second press would send it
      // again); once it confirms, taken back as above. Refused there: its words, and Take back again.
      if (error instanceof InboxHeldError) {
        setState({ id, busy: true, line: null, note: null });
        held.say(error, '', {
          delivered: (answer) => void took(id, name, (answer ?? {}) as Awaited<ReturnType<typeof inboxApi.takeBack>>, from),
          // Refused there because its agent has it: that line (no failure notice: machines.ts), and the thread read again.
          lost: (answer) => {
            const has = deliveredRefusal(answer);
            setState((s) => (s?.id === id ? { ...s, busy: false, ...(has ? { line: takeBackRefusal(answer, name) } : {}) } : s));
            if (has) host.changed().catch(() => undefined);
          },
        });
      } else {
        const cannot = error instanceof InboxApiError && error.code === 'cannot_take_back' ? { machine: error.machineId } : undefined;
        setState({ id, busy: false, line: takeBackRefusal(error, name), note: null, cannot });
        // The agent has it: the delivery line under the reply still says what it said before; read the thread again.
        if (deliveredRefusal(error)) host.changed().catch(() => undefined);
      }
    }
  };
  return { state, take, held, clear: () => setState(null) };
}
