/**
 * Requests the Inbox window sends on its own, whatever the person or the spec is doing: a spec that logs "what this
 * step wrote" leaves these out, so the log holds only what the step under test sent. Each lands by timing, not by the
 * step:
 *
 *  - `POST /api/inbox/window`: the window's presence report (notify.ts reportWindow), on each event-stream hello and
 *    each window focus.
 *  - `POST /api/inbox/usage/count`: the anonymous usage counter (packages/inbox/usageApi.ts countUsage), a batch sent
 *    five seconds after the list is shown or the window takes focus (windowUsage.ts: the list's view, "a person used
 *    the Inbox"). A local tally, not the person's data and not anything the step wrote.
 *
 * Nothing else belongs here: every other write must still show in the log.
 */
const HOUSEKEEPING = new Set(['/api/inbox/window', '/api/inbox/usage/count']);

/** Whether `pathname` is one of the window's own housekeeping requests (above). */
export function isWindowHousekeeping(pathname: string): boolean {
  return HOUSEKEEPING.has(pathname);
}
