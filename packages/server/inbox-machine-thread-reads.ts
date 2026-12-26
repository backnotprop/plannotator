/**
 * A linked machine's thread read through the forward (`/api/inbox/m/<machine>/threads/:id`, inbox-machines.ts):
 *  - it always goes to that machine, on its own request (`PeerLink.request`, a fetch of its own, never the link's dial),
 *    so a computer that just woke opens the thread at once, as before;
 *  - while the link is marked offline its answer has `MACHINE_AWAY_THREAD_WAIT_MS` to start, then, if the link is
 *    still marked offline, it is `503 machine_offline` (else it runs on to the forward's 15 s): within the window's own waits, so the pane says that machine is asleep and a
 *    Send's fresh read in Decision mode is held for it (`awayThreadRead`); and the link is poked to dial again now, as
 *    a write to that machine pokes it;
 *  - otherwise its headers wait the forward's limit (`PEER_LINK_TIMINGS.requestMs`);
 *  - its body is given up once `MACHINE_THREAD_SILENCE_MS` pass with no byte from that machine between its chunks
 *    (before, a stall mid-body held the read for good).
 */

/** This long with no byte from that machine between a forwarded thread read's chunks and the read is given up. */
export const MACHINE_THREAD_SILENCE_MS = 30_000;

/**
 * A thread read of a machine marked offline: this long for its answer to start, then `machine_offline` if the link is
 * still marked offline (one that came back online meanwhile runs on to the forward's 15 s, as before).
 * Shorter than the window's first wait for a thread (THREAD_READ_TIMEOUT_MS, 8 s, packages/inbox/app/constants.ts) and
 * a Send's fresh read (SEND_READ_MS, 10 s, packages/inbox/apiWrite.ts), so they get that answer, not their own timeout.
 * Longer than a machine that is up can take to start its answer: its thread read sends headers once the JSON is built
 * (`windowThreadRead`, inbox.ts), which may first wait up to 3 s for git on a project it has not read yet
 * (INBOX_REPO_GIT_TIMEOUT_MS, inbox-repos.ts) and 250 ms for a launched thread's run line (RUN_FIRST_READ_WAIT_MS,
 * inbox-launch.ts), plus building a large thread's JSON; and over a slow tailnet (300 ms round trips) a fresh TLS
 * connection and the request take about four round trips (1.2 s). About 4.5 s at worst: 5 s.
 */
export const MACHINE_AWAY_THREAD_WAIT_MS = 5_000;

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
 * Whether a forwarded linked-reads read (`linkedReads`) is answered `machine_offline` at once: a GET while that machine
 * is marked offline. When it is, the link is poked first, as a write to an offline machine pokes it.
 */
export function answersAwayAtOnce(peer: AwayPeer, method: string, route: string, linkedReads: readonly RegExp[]): boolean {
  if (method !== "GET" || peer.state !== "offline" || !linkedReads.some((read) => read.test(route))) return false;
  peer.poke();
  return true;
}

/** A line that drops and comes straight back ends no read: still offline this long after it left, and they end. */
export const MACHINE_LEFT_GRACE_MS = 1_000;

/**
 * Any other read of a machine marked offline: this long, then `machine_offline` if it still is. The link dials again as
 * the read goes, so a computer that just woke is online by then: a fresh TLS connection over a slow tailnet takes 1.2 s.
 */
export const MACHINE_AWAY_READ_WAIT_MS = 2_000;

/**
 * The signal of a forwarded read: it ends once the machine is marked offline, before the read's own limit. A frozen
 * computer is marked only after 20 s of silence, and a window has six connections in all: reads left open there kept a
 * Save waiting in the browser for 5 to 16 s. `started`: its answer began, which this never ends.
 */
export function untilAway(peer: AwayPeer & { whenAway(listener: () => void): () => void }, route: string, outer: AbortSignal, timers: SilenceTimers = REAL_TIMERS): { signal: AbortSignal; started: () => void } {
  const away = new AbortController();
  const endIn = (ms: number) => timers.set(() => peer.state === "offline" && away.abort(), ms);
  const offline = peer.state === "offline" && !isMachineThreadRead(route);
  if (offline) peer.poke();
  let timer: unknown = offline ? endIn(MACHINE_AWAY_READ_WAIT_MS) : null;
  const forget = peer.whenAway(() => (timer ??= endIn(MACHINE_LEFT_GRACE_MS)));
  return {
    signal: AbortSignal.any([outer, away.signal]),
    started: () => {
      forget();
      if (timer !== null) timers.clear(timer);
    },
  };
}

/** The link to a machine as a forwarded thread read uses it (`PeerLink`). */
export interface ThreadReadPeer extends AwayPeer {
  request(route: string, search: string, init: { method: "GET"; headers: Record<string, string>; signal?: AbortSignal; timeoutMs?: number }): Promise<Response>;
}

/**
 * A forwarded thread read (see the top of this file): that machine's answer, silence-limited, or null when none came
 * (the forward answers `machine_offline`).
 */
export async function forwardThreadRead(
  peer: ThreadReadPeer,
  route: string,
  search: string,
  headers: Record<string, string>,
  outer: AbortSignal,
  timers: SilenceTimers = REAL_TIMERS,
): Promise<Response | null> {
  const away = peer.state === "offline";
  if (away) peer.poke();
  const silence = new AbortController();
  // Still marked offline once the short wait is out (the poke's redial has not brought it online): given up. Back
  // online or connecting: the read runs on to the forward's limit, as it would have before.
  const giveUp = away ? timers.set(() => peer.state === "offline" && silence.abort(), MACHINE_AWAY_THREAD_WAIT_MS) : null;
  try {
    const answer = await peer.request(route, search, { method: "GET", headers, signal: AbortSignal.any([outer, silence.signal]) });
    return silenceLimited(answer, MACHINE_THREAD_SILENCE_MS, () => silence.abort(), timers);
  } catch {
    return null;
  } finally {
    if (giveUp !== null) timers.clear(giveUp);
  }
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
      return reader.cancel(reason).catch(() => {});
    },
  });
  return new Response(stream, { status: response.status, statusText: response.statusText, headers: response.headers });
}
