/**
 * A linked machine's thread read through the forward (`/api/inbox/m/<machine>/threads/:id`, inbox-machines.ts):
 *  - while the link is marked offline it is answered at once (`503 machine_offline`), as the linked-reads routes are,
 *    never after a wait to the request's limit on a link that swallows packets; and the link dials again now, as a
 *    write to that machine makes it, so a computer that just woke opens its threads on the window's next read;
 *  - otherwise its headers wait the forward's limit (`PEER_LINK_TIMINGS.requestMs`), and its body is given up once
 *    `MACHINE_THREAD_SILENCE_MS` pass with no byte from that machine between its chunks (before, a stall mid-body held
 *    the read for good).
 */

/** This long with no byte from that machine between a forwarded thread read's chunks and the read is given up. */
export const MACHINE_THREAD_SILENCE_MS = 30_000;

/** The forwarded route that is a thread read: `threads/:id` (not the archived list, not a thread's other reads). */
const MACHINE_THREAD_READ_ROUTE = /^threads\/(?!archived$)[^/]+$/;

export const isMachineThreadRead = (route: string): boolean => MACHINE_THREAD_READ_ROUTE.test(route);

/** The link to a machine as the forward's away answer uses it. */
export interface AwayPeer {
  readonly state: string;
  /** Dial again now instead of waiting out the backoff (`PeerLink.poke`). */
  poke(): void;
}

/**
 * Whether a forwarded read is answered `machine_offline` at once: a GET of a thread or of a linked-reads route
 * (`linkedReads`) while that machine is marked offline. When it is, the link is poked first, as a write to an offline
 * machine pokes it (a read that went to the network would have poked it too, `PeerLink.request`).
 */
export function answersAwayAtOnce(peer: AwayPeer, method: string, route: string, linkedReads: readonly RegExp[]): boolean {
  if (method !== "GET" || peer.state !== "offline") return false;
  if (!isMachineThreadRead(route) && !linkedReads.some((read) => read.test(route))) return false;
  peer.poke();
  return true;
}

/** The timers the silence limit runs on (tests give their own clock). */
export interface SilenceTimers {
  set(fire: () => void, ms: number): unknown;
  clear(timer: unknown): void;
}

const REAL_TIMERS: SilenceTimers = {
  set: (fire, ms) => setTimeout(fire, ms),
  clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
};

/**
 * `response` whose body is given up (`abort`) once `ms` pass with no chunk from that machine. Only a read waiting on the
 * far side counts: the time this side's reader (the window, on its own slow link) takes between reads never does. The
 * answer's status and headers are as they came. With no body, the answer as it is.
 */
export function silenceLimited(response: Response, ms: number, abort: () => void, timers: SilenceTimers = REAL_TIMERS): Response {
  const body = response.body;
  if (!body) return response;
  const reader = body.getReader();
  let silent = false;
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const timer = timers.set(() => {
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
        timers.clear(timer);
      }
    },
    cancel(reason) {
      return reader.cancel(reason);
    },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}
