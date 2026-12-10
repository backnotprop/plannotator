import { useState } from 'react';
import { InboxApiError, inboxApi } from './api';

const NOT_SENT = 'It was not sent now. Try again.';

/** The session already took it (an older Inbox still refuses such a press): done, not a failure. */
const alreadyTaken = (cause: unknown) => cause instanceof InboxApiError && cause.code === 'already_delivered';

export function useSendNow(lastId: string, changed: () => Promise<void>, reloadLive: () => unknown, reloadTags: () => unknown) {
  const [sendNowState, setSendNowState] = useState<{ id: string; busy: boolean; error: string | null } | null>(null);
  const [tagSendNow, setTagSendNow] = useState<{ id: string; session: string; busy: boolean; error: string | null } | null>(null);
  const sendNow = async () => {
    setSendNowState({ id: lastId, busy: true, error: null });
    try {
      await inboxApi.sendNow(lastId);
      setSendNowState({ id: lastId, busy: false, error: null });
      await changed();
    } catch (cause) {
      const taken = alreadyTaken(cause);
      setSendNowState({ id: lastId, busy: false, error: taken ? null : cause instanceof InboxApiError ? cause.message : NOT_SENT });
      if (taken) await changed();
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
      const taken = alreadyTaken(cause);
      setTagSendNow({ id: lastId, session, busy: false, error: taken ? null : cause instanceof InboxApiError ? cause.message : NOT_SENT });
      if (taken) await changed();
    }
    void reloadTags();
  };
  const sendNowError = sendNowState?.id === lastId ? sendNowState.error : null;
  return { sendNowState, sendNow, sendNowError, tagSendNow, sendTagNow };
}
