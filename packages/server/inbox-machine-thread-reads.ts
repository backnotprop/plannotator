/**
 * A linked machine's thread read through the forward (`/api/inbox/m/<machine>/threads/:id`, inbox-machines.ts):
 *  - it gives up only after `MACHINE_THREAD_SILENCE_MS` with no byte from that machine, while waiting for the answer's
 *    headers or between its chunks, never after the forward's 15 s to the headers alone
 *    (`PEER_LINK_TIMINGS.requestMs`), so a long thread on a slow link that is still arriving is not said to be on a
 *    machine that cannot be reached;
 *  - while the link is marked offline it is answered at once (`503 machine_offline`), as the linked-reads routes are,
 *    never after a wait to the request's limit on a link that swallows packets.
 */

/** This long with no byte from that machine and a forwarded thread read is given up. */
export const MACHINE_THREAD_SILENCE_MS = 30_000;

/** The forwarded route that is a thread read: `threads/:id` (not the archived list, not a thread's other reads). */
const MACHINE_THREAD_READ_ROUTE = /^threads\/(?!archived$)[^/]+$/;

export const isMachineThreadRead = (route: string): boolean => MACHINE_THREAD_READ_ROUTE.test(route);

/**
 * `response` whose body is given up (`abort`) once `ms` pass with no chunk from that machine. Only a read waiting on the
 * far side counts: the time this side's reader (the window, on its own slow link) takes between reads never does. The
 * answer's status and headers are as they came. With no body, the answer as it is.
 */
export function silenceLimited(response: Response, ms: number, abort: () => void): Response {
  const body = response.body;
  if (!body) return response;
  const reader = body.getReader();
  let silent = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const timer = setTimeout(() => {
        silent = true;
        try {
          controller.error(new Error(`no byte from that machine in ${Math.round(ms / 1000)} s`));
        } catch {
          // Already closed.
        }
        void reader.cancel().catch(() => {});
        abort();
      }, ms);
      try {
        const { done, value } = await reader.read();
        if (silent) return;
        if (done) controller.close();
        else controller.enqueue(value);
      } catch (error) {
        if (!silent) controller.error(error);
      } finally {
        clearTimeout(timer);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}
