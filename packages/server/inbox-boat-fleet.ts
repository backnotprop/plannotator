/**
 * The boat machines agents run on, one per agent, on the person's own account and with the sign-ins they set up there
 * (boat's default environment). The same cost here for one or a thousand:
 *
 * - boat sleeps a machine by itself. A working one has `WORKING_S` to go, renewed by one timer for all of them, so none
 *   runs on when this computer is off; when its agent's turn ends it has `IDLE_S`. A sleeping one keeps its disk.
 * - Starts go a few at a time, in order. When boat says wait (its starts a minute, its machines at once) they all wait
 *   as long as it asks, and then go on.
 * - Every machine that is starting is watched in one read, and nothing is read while none is.
 */
import { randomUUID } from "node:crypto";
import { INBOX_BOAT_LABEL } from "@plannotator/core/inbox-cloud-accounts";
import { BoatError, boatCall, type BoatFetch } from "./inbox-boat-machine";

const WORKING_S = 2 * 60 * 60;
const IDLE_S = 10 * 60;
const STARTS_AT_ONCE = 8;
const STARTING_MAX_MS = 5 * 60_000;
const UP = new Set(["ready", "idle", "running"]);
const DOWN = new Set(["error", "cancelled", "archiving", "archived"]);

export interface BoatFleet {
  /** A machine that takes commands: `id`'s, woken when it sleeps, else a new one (`id` is gone, or null). */
  up(id: string | null, name: string): Promise<string>;
  /** Its agent works: it stays up until `idle`. */
  working(id: string): void;
  idle(id: string): void;
  remove(id: string): Promise<void>;
  close(): void;
}

export function boatFleet(key: string, f: BoatFetch = fetch, options: { wait?: (ms: number) => Promise<void>; now?: () => number; renewMs?: number } = {}): BoatFleet {
  const wait = options.wait ?? ((ms: number) => Bun.sleep(ms));
  const now = options.now ?? Date.now;
  const call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => boatCall(f, key, method, path, body, headers);

  // Starts: in order, a few at once, all held while boat asks to wait.
  const queue: (() => Promise<void>)[] = [];
  let starting = 0;
  let notBefore = 0;
  const pump = () => {
    while (starting < STARTS_AT_ONCE && queue.length > 0) {
      const next = queue.shift()!;
      starting++;
      void next().finally(() => (starting--, pump()));
    }
  };
  const inTurn = <T>(start: () => Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      queue.push(async () => {
        for (let failures = 0; ; ) {
          while (notBefore > now()) await wait(notBefore - now());
          try {
            return resolve(await start());
          } catch (error) {
            if (error instanceof BoatError && error.status === 429) notBefore = Math.max(notBefore, now() + (error.retryAfterMs ?? 5_000));
            else if ((!(error instanceof BoatError) || error.status >= 500) && ++failures < 4) await wait(failures * 1_000);
            else return reject(error);
          }
        }
      });
      pump();
    });

  // The machines that are starting, each until it takes commands.
  const waiting = new Map<string, { since: number; resolve: () => void; reject: (error: Error) => void }>();
  let watching = false;
  const states = async (): Promise<Map<string, string>> => {
    const out = new Map<string, string>();
    if (waiting.size <= 3) {
      for (const id of [...waiting.keys()]) out.set(id, (await call("GET", `/sandboxes/${id}`)).sandbox?.state ?? "");
      return out;
    }
    const label = encodeURIComponent(`${INBOX_BOAT_LABEL.key}=${INBOX_BOAT_LABEL.value}`);
    for (let cursor = ""; ; ) {
      const page = await call("GET", `/sandboxes?limit=200&label=${label}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
      for (const s of page.sandboxes ?? []) out.set(s.id, s.state);
      if (!page.pageInfo?.hasMore || !page.pageInfo.nextCursor) return out;
      cursor = page.pageInfo.nextCursor;
    }
  };
  const watch = async () => {
    if (watching) return;
    watching = true;
    while (waiting.size > 0) {
      const read = await states().catch(() => null);
      for (const [id, w] of [...waiting]) {
        const state = read?.get(id) ?? "";
        if (UP.has(state)) w.resolve();
        else if (DOWN.has(state)) w.reject(new Error("boat: the machine stopped while it was starting."));
        else if (now() - w.since > STARTING_MAX_MS) w.reject(new Error("boat: the machine took too long to start."));
        else continue;
        waiting.delete(id);
      }
      if (waiting.size > 0) await wait(2_000);
    }
    watching = false;
  };
  const ready = (id: string) =>
    new Promise<void>((resolve, reject) => {
      waiting.set(id, { since: now(), resolve, reject });
      void watch();
    });

  const make = async (name: string): Promise<string> => {
    // The same key on a retry: a start whose answer was lost is found again, never made and paid for twice.
    const once = { "Idempotency-Key": randomUUID() };
    const made = await inTurn(() => call("POST", "/sandboxes", { name: name.slice(0, 120), ttlSeconds: WORKING_S, labels: { [INBOX_BOAT_LABEL.key]: INBOX_BOAT_LABEL.value } }, once));
    const id: string = made.sandbox.id;
    try {
      await ready(id);
    } catch (error) {
      await remove(id).catch(() => {});
      throw error;
    }
    return id;
  };

  const remove = async (id: string) => {
    busy.delete(id);
    await call("DELETE", `/sandboxes/${id}`, undefined, { "X-Ascii-Confirm-Delete": id }).catch((error) => {
      if (!(error instanceof BoatError) || error.status !== 404) throw error;
    });
  };

  const busy = new Set<string>();
  const live = (id: string, ttlSeconds: number) => void call("PATCH", `/sandboxes/${id}`, { ttlSeconds }).catch(() => {});
  let renew: ReturnType<typeof setInterval> | null = null;

  return {
    async up(id, name) {
      if (id === null) return make(name);
      let state = "";
      // One that is falling asleep wakes only once it is.
      for (const since = now(); ; await wait(1_000)) {
        try {
          state = (await call("GET", `/sandboxes/${id}`)).sandbox?.state ?? "";
        } catch (error) {
          if (error instanceof BoatError && error.status === 404) return make(name);
          throw error;
        }
        if (state !== "archiving") break;
        if (now() - since > STARTING_MAX_MS) throw new Error("boat: the machine took too long to sleep.");
      }
      if (UP.has(state)) return id;
      if (state === "error" || state === "cancelled") return make(name);
      if (state === "archived") await inTurn(() => call("POST", `/sandboxes/${id}/resume`, {}));
      await ready(id);
      return id;
    },
    working(id) {
      if (busy.has(id)) return;
      busy.add(id);
      live(id, WORKING_S);
      renew ??= setInterval(() => busy.forEach((b) => live(b, WORKING_S)), options.renewMs ?? (WORKING_S * 1000) / 2);
    },
    idle(id) {
      busy.delete(id);
      live(id, IDLE_S);
      if (busy.size === 0 && renew) renew = (clearInterval(renew), null);
    },
    remove,
    close() {
      if (renew) renew = (clearInterval(renew), null);
    },
  };
}
