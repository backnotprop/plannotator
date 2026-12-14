import { InboxApiError } from '../apiError';

export function cardTryRefused(cause: unknown): boolean {
  return cause instanceof InboxApiError && cause.status >= 400 && cause.status < 500 && cause.status !== 408 && cause.status !== 429;
}

/**
 * Run one New card try kept in `held` (the dialog's last try, replayed under its key when its answer was lost). A
 * refusal (a 4xx other than a timeout or "busy") is the Inbox's answer and made nothing, so the try is forgotten: the
 * next Add sends what the dialog says now, a fixed link for one (issue #4153). No answer, a timeout, "busy" or a 5xx
 * may have made the card, so that try is kept and replayed as it was.
 */
export async function runCardTry<T>(held: { current: unknown }, run: () => Promise<T>): Promise<T> {
  // The try this run belongs to: a dialog closed and opened again meanwhile holds another one, which stays.
  const mine = held.current;
  try {
    return await run();
  } catch (cause) {
    const refused = cardTryRefused(cause);
    if (refused && held.current === mine) held.current = null;
    throw cause;
  }
}
