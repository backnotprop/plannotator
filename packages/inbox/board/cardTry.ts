import { InboxApiError } from '../apiError';

/**
 * Run one New card try kept in `held` (the dialog's last try, replayed under its key when its answer was lost). A
 * refusal (a 4xx other than a timeout or "busy") is the Inbox's answer and made nothing, so the try is forgotten: the
 * next Add sends what the dialog says now, a fixed link for one (issue #4153). No answer, a timeout, "busy" or a 5xx
 * may have made the card, so that try is kept and replayed as it was.
 */
export async function runCardTry<T>(held: { current: unknown }, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (cause) {
    if (cause instanceof InboxApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408 && cause.status !== 429) held.current = null;
    throw cause;
  }
}
