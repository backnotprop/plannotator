import { useCallback, useState, type SetStateAction } from 'react';
import { inboxApi } from './api';
import { useHeldWrite, type HeldScope } from './components/heldWrite';
import { deliveredRefusal } from './machines';

const NOT_SENT = 'It was not sent now. Try again.';
/** The refusal's own words, for when the thread could not be read again. */
const refusalWords = (cause: unknown) => (cause instanceof Error && cause.message ? cause.message : NOT_SENT);

/**
 * Send now, for the thread's last reply and for one tagged session. A press held for the thread's linked computer
 * (`scope`) is on its way, not failed: its line is a status (`held.now` / `held.tag`) until that computer confirms.
 */
export function useSendNow(lastId: string, changed: () => Promise<void>, reloadLive: () => unknown, reloadTags: () => unknown, scope?: HeldScope) {
  const [sendNowState, setSendNowState] = useState<{ id: string; busy: boolean; error: string | null } | null>(null);
  const [tagSendNow, setTagSendNow] = useState<{ id: string; session: string; busy: boolean; error: string | null } | null>(null);
  const setNowError = useCallback((next: SetStateAction<string | null>) => setSendNowState((s) => s && { ...s, error: typeof next === 'function' ? next(s.error) : next }), []);
  const setTagError = useCallback((next: SetStateAction<string | null>) => setTagSendNow((s) => s && { ...s, error: typeof next === 'function' ? next(s.error) : next }), []);
  const heldNow = useHeldWrite(setNowError, scope);
  const heldTag = useHeldWrite(setTagError, scope);
  // Refused on the linked computer because its session already took it: no notice (machines.ts outboxLine), the thread
  // read again so its line says Delivered; that read failing, the refusal's own words, never nothing.
  const lost = (setError: typeof setNowError) => (answer: unknown) => {
    if (!deliveredRefusal(answer)) return;
    const why = (answer as { error?: unknown }).error;
    changed().catch(() => setError(typeof why === 'string' && why ? why : NOT_SENT));
  };
  const sendNow = async () => {
    setSendNowState({ id: lastId, busy: true, error: null });
    try {
      await inboxApi.sendNow(lastId);
      setSendNowState({ id: lastId, busy: false, error: null });
      await changed();
    } catch (cause) {
      setSendNowState({ id: lastId, busy: false, error: null });
      // Already delivered (an older Inbox refuses such a press): done, not a failure. The thread is read again, so its line says so.
      if (deliveredRefusal(cause)) changed().catch(() => setNowError(refusalWords(cause)));
      else heldNow.say(cause, NOT_SENT, { delivered: () => void changed().finally(reloadLive), lost: lost(setNowError) });
    }
    void reloadLive();
  };
  const sendTagNow = async (session: string) => {
    setTagSendNow({ id: lastId, session, busy: true, error: null });
    try {
      await inboxApi.sendNow(lastId, session);
      setTagSendNow({ id: lastId, session, busy: false, error: null });
      await changed();
    } catch (cause) {
      setTagSendNow({ id: lastId, session, busy: false, error: null });
      if (deliveredRefusal(cause)) changed().catch(() => setTagError(refusalWords(cause)));
      else heldTag.say(cause, NOT_SENT, { delivered: () => void changed().finally(reloadTags), lost: lost(setTagError) });
    }
    void reloadTags();
  };
  const sendNowError = sendNowState?.id === lastId ? sendNowState.error : null;
  return { sendNowState, sendNow, sendNowError, tagSendNow, sendTagNow, held: { now: heldNow, tag: heldTag } };
}
