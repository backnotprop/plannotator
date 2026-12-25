/**
 * The boat machines agents run on, one per agent, on the person's own account and with the sign-ins they set up there
 * (boat's default environment). The same cost here for one or a thousand:
 *
 * - boat sleeps a machine by itself. A working one has `WORKING_S` to go, renewed by one timer for all of them, so none
 *   runs on when this computer is off; when its agent's turn ends it has `IDLE_S`. A sleeping one keeps its disk.
 * - Starts all go at once, in order; none waits behind another's. When boat says wait (its starts a minute, its machines
 *   at once) they all wait as long as it asks, and then go on.
 * - Every machine that is starting is watched in one read, and nothing is read while none is.
 *
 * No machine is left that the Inbox doesn't know of: each costs the person money. A create is in the journal before it
 * is sent, under a label only that machine has, until its caller has the id (`known`); a delete is, until boat took it.
 * What stays there (an answer that never came, an Inbox that was killed) is looked up by its label and deleted, now and
 * after a restart.
 */
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { INBOX_BOAT_LABEL } from "@plannotator/core/inbox-cloud-accounts";
import { writeAgentFileAtomic } from "./agent-files";
import { BoatError, boatCall, type BoatFetch } from "./inbox-boat-machine";

const WORKING_S = 2 * 60 * 60;
const IDLE_S = 10 * 60;
const STARTING_MAX_MS = 5 * 60_000;
/**
 * A woken machine takes commands before boat has filled its home again (`hydrated`): then boat puts the filled one in
 * its place, and what started before keeps the old one (2026-12-17: three agents restarted at a wake wrote their Inbox
 * calls where the Inbox no longer read, and hung). How long a wake waits for it at most before it goes on all the same.
 */
const HYDRATING_MAX_MS = 3 * 60_000;
/** boat may say `hydrated` of the sleep before for a moment after a resume: its time tells (`hydratedAt`), this long. */
const HYDRATED_STALE_MS = 15_000;
/** A create without an answer has made its machine by now, or never will (boat lets its key go after 2 minutes). */
const UNANSWERED_MAX_MS = 10 * 60_000;
const RETRY_MS = [1_000, 2_000, 5_000, 15_000, 60_000];
const START_LABEL = "plannotator-start";
const UP = new Set(["ready", "idle", "running"]);
const DOWN = new Set(["error", "cancelled", "archiving", "archived"]);

export interface BoatFleet {
  /**
   * A machine that takes commands: `id`'s, woken when it sleeps, else a new one (`id` is gone, or null). `known` gets a
   * new one's id as soon as there is one, to keep: from then on the machine is the caller's to remove.
   */
  up(id: string | null, name: string, known?: (id: string) => void): Promise<string>;
  /** Whether this machine's home is known to have been filled since it last woke, or was new, when `up` last gave it. */
  filled(id: string): boolean;
  /** Its agent works: it stays up until `idle`. */
  working(id: string): void;
  idle(id: string): void;
  /** Gone for good, also when boat can't be reached now. */
  remove(id: string): Promise<void>;
  close(): void;
}

/** A create not yet answered (`start`), a machine to delete (`id`), or one being woken that must sleep again if that fails (`rest`). */
interface Owed {
  start?: string;
  id?: string;
  rest?: string;
  at: number;
}

export function boatFleet(
  key: string,
  f: BoatFetch = fetch,
  options: { /** The journal. Absent: in memory alone (tests). */ journal?: string; wait?: (ms: number) => Promise<void>; now?: () => number; renewMs?: number } = {},
): BoatFleet {
  const wait = options.wait ?? ((ms: number) => Bun.sleep(ms));
  const now = options.now ?? Date.now;
  const call = (method: string, path: string, body?: unknown, headers?: Record<string, string>) => boatCall(f, key, method, path, body, headers);
  const gone = (error: unknown) => error instanceof BoatError && error.status === 404;
  let closed = false;

  // Starts: all at once, none behind a number picked here. Once boat refuses one (429), all wait as long as it asks, and
  // until nothing waits, as many go at once as boat took in the window it refused: its own limit, learned, so a wait
  // costs a few refused calls and not one per start held. In order; one tried again goes first.
  let notBefore = 0;
  const queue: (() => void)[] = [];
  let out = 0;
  let room = Number.POSITIVE_INFINITY;
  let took = 0;
  const pump = () => {
    while (queue.length > 0 && out < room) {
      out++;
      queue.shift()!();
    }
    if (queue.length === 0 && out === 0) room = Number.POSITIVE_INFINITY;
  };
  const slot = (first: boolean) => new Promise<void>((go) => (first ? queue.unshift(go) : queue.push(go), pump()));
  const inTurn = async <T>(start: () => Promise<T>): Promise<T> => {
    for (let failures = 0, again = false; ; again = true) {
      await slot(again);
      try {
        while (notBefore > now()) await wait(notBefore - now());
        const done = await start();
        took++;
        // Each one boat takes makes room for one more: a window it refused whole, or after a few, is no limit for good.
        room++;
        return done;
      } catch (error) {
        if (error instanceof BoatError && error.status === 429) {
          // The first refusal of a window learns how many boat took in it.
          if (notBefore <= now()) (room = Math.max(1, took)), (took = 0);
          notBefore = Math.max(notBefore, now() + (error.retryAfterMs ?? 5_000));
        }
        // `idempotency_in_progress`: the first send of this create is still making the machine.
        else if ((!(error instanceof BoatError) || error.status >= 500 || error.code === "idempotency_in_progress") && ++failures < 4) await wait(failures * 1_000);
        else throw error;
      } finally {
        out--;
        pump();
      }
    }
  };

  // The journal, and the one loop that settles what is owed.
  const owed = new Set<Owed>(readJournal(options.journal));
  /**
   * Every change in one tick is one write: a thousand starts at once write the journal once, not a thousand times as
   * it grows. Resolves once what was owed until then is on disk.
   */
  let saving: Promise<void> | null = null;
  const save = (): Promise<void> =>
    (saving ??= Promise.resolve().then(() => {
      saving = null;
      if (options.journal) writeAgentFileAtomic(options.journal, JSON.stringify([...owed]), 0o600);
    }));
  /** In the journal before its call is sent; `held`: its caller's to settle (in `inHand`) from the start. */
  const owe = async (entry: Omit<Owed, "at">, held = false): Promise<Owed> => {
    const o = { ...entry, at: now() };
    owed.add(o);
    if (held) inHand.add(o);
    try {
      await save();
    } catch (error) {
      owed.delete(o);
      inHand.delete(o);
      throw error;
    }
    return o;
  };
  const paid = (o: Owed) => void (owed.delete(o) && save().catch(() => {}));
  const destroy = (id: string) =>
    call("DELETE", `/sandboxes/${id}`, undefined, { "X-Ascii-Confirm-Delete": id }).catch((error) => {
      if (!gone(error)) throw error;
    });
  /** Tries once; true when nothing is left of it. */
  const settle = async (o: Owed): Promise<boolean> => {
    try {
      if (o.id) await destroy(o.id);
      else {
        const found = (await call("GET", `/sandboxes?limit=200&label=${encodeURIComponent(`${START_LABEL}=${o.start}`)}`)).sandboxes ?? [];
        for (const s of found) await destroy(s.id);
        if (found.length === 0 && now() - o.at < UNANSWERED_MAX_MS) return false;
      }
    } catch {
      return false;
    }
    paid(o);
    return true;
  };
  /** Creates whose own call still runs: theirs to settle. */
  const inHand = new Set<Owed>();
  let settling = false;
  const settleAll = async () => {
    if (settling) return;
    settling = true;
    for (let tries = 0; !closed; tries++) {
      const left = [...owed].filter((o) => !inHand.has(o));
      if (left.length === 0) break;
      for (const o of left) if (!closed) await settle(o);
      if ([...owed].some((o) => !inHand.has(o))) await wait(RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]!);
    }
    settling = false;
  };
  for (const o of owed) if (o.rest) inHand.add(o);
  if (owed.size > 0) void settleAll();

  // The machines that are starting, each until it takes commands.
  const waiting = new Map<string, { since: number; resolve: () => void; reject: (error: Error) => void }>();
  let watching = false;
  /** The state of each that answered; null for one that is gone. One that can't be read says nothing of the others. */
  const states = async (): Promise<Map<string, string | null>> => {
    const out = new Map<string, string | null>();
    if (waiting.size > 3) {
      const label = encodeURIComponent(`${INBOX_BOAT_LABEL.key}=${INBOX_BOAT_LABEL.value}`);
      try {
        for (let cursor = ""; ; ) {
          const page = await call("GET", `/sandboxes?limit=200&label=${label}${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
          for (const s of page.sandboxes ?? []) out.set(s.id, s.state);
          if (!page.pageInfo?.hasMore || !page.pageInfo.nextCursor) break;
          cursor = page.pageInfo.nextCursor;
        }
      } catch {
        return out;
      }
    }
    await Promise.all(
      [...waiting.keys()]
        .filter((id) => !out.has(id))
        .map((id) =>
          call("GET", `/sandboxes/${id}`).then(
            (read) => out.set(id, read.sandbox?.state ?? ""),
            (error) => void (gone(error) && out.set(id, null)),
          ),
        ),
    );
    return out;
  };
  const watch = async () => {
    if (watching) return;
    watching = true;
    while (waiting.size > 0) {
      const read = await states();
      for (const [id, w] of [...waiting]) {
        const state = read.get(id);
        if (state && UP.has(state)) w.resolve();
        else if (state === null) w.reject(new Error("boat: the machine was deleted while it was starting."));
        else if (state && DOWN.has(state)) w.reject(new Error("boat: the machine stopped while it was starting."));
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

  const make = async (name: string, known?: (id: string) => void): Promise<string> => {
    const start = randomUUID();
    const o = await owe({ start }, true);
    let id: string;
    try {
      // The same key on a retry: a create whose answer was lost is found again, never made and paid for twice.
      const body = { name: name.slice(0, 120), ttlSeconds: WORKING_S, labels: { [INBOX_BOAT_LABEL.key]: INBOX_BOAT_LABEL.value, [START_LABEL]: start } };
      id = (await inTurn(() => call("POST", "/sandboxes", body, { "Idempotency-Key": start }))).sandbox.id;
      known?.(id);
    } catch (error) {
      inHand.delete(o);
      // Refused by boat: there is none. Else there may be one, and it goes.
      if (error instanceof BoatError && error.status < 500 && error.code !== "idempotency_in_progress") paid(o);
      else if (!(await settle(o))) void settleAll();
      throw error;
    }
    inHand.delete(o);
    paid(o);
    try {
      await ready(id);
    } catch (error) {
      await remove(id);
      throw error;
    }
    whole.add(id);
    awakeUntil.set(id, now() + WORKING_S * 1000);
    return id;
  };

  const whole = new Set<string>();
  /** Until when a machine up now cannot have slept again: the time this Inbox last gave it. */
  const awakeUntil = new Map<string, number>();
  /**
   * Until boat has filled its home again (`HYDRATING_MAX_MS` at most). `since`: when this Inbox woke it; a `hydratedAt`
   * from before then is the sleep before's, for `HYDRATED_STALE_MS`. A boat that says nothing of it is not waited for.
   * `whole` has it only when boat said so.
   */
  const hydrated = async (id: string, since: number | null): Promise<void> => {
    for (const start = now(); now() - start < HYDRATING_MAX_MS; await wait(1_000)) {
      let read: { hydrated?: unknown; hydratedAt?: unknown } | undefined;
      try {
        read = (await call("GET", `/sandboxes/${id}`)).sandbox;
      } catch (error) {
        if (gone(error)) return;
        continue;
      }
      if (read?.hydrated === false) continue;
      const at = typeof read?.hydratedAt === "string" ? Date.parse(read.hydratedAt) : Number.NaN;
      // A minute's room for the two clocks: the sleep before's was ten minutes before it slept at least (`IDLE_S`).
      if (read?.hydrated === true && (since === null || at >= since - 60_000)) return void whole.add(id);
      if (read?.hydrated !== true || !(at < since! - 60_000) || now() - start > HYDRATED_STALE_MS) return;
    }
  };

  const wake = async (id: string, name: string, known?: (id: string) => void): Promise<string> => {
    let state = "";
    let filled: unknown;
    // Up already, boat's `hydrated` may still be the sleep before's: believed only of a wake seen filled that still lasts.
    const lasts = whole.has(id) && now() < (awakeUntil.get(id) ?? 0);
    // One that is falling asleep wakes only once it is.
    for (const since = now(); ; await wait(1_000)) {
      try {
        const read = (await call("GET", `/sandboxes/${id}`)).sandbox;
        state = read?.state ?? "";
        filled = read?.hydrated;
      } catch (error) {
        if (gone(error)) return make(name, known);
        throw error;
      }
      if (state !== "archiving") break;
      if (now() - since > STARTING_MAX_MS) throw new Error("boat: the machine took too long to sleep.");
    }
    // Woken by another just now, its home still being filled.
    if (UP.has(state)) {
      // Never cleared while it is known: another start may be reading it (`filled`).
      if (filled !== true || !lasts) whole.delete(id);
      if (filled === false) await hydrated(id, null);
      return id;
    }
    if (state === "error" || state === "cancelled") {
      const fresh = await make(name, known);
      await remove(id);
      return fresh;
    }
    whole.delete(id);
    const woke = now();
    const o = await owe({ rest: id }, true);
    if (state === "archived") {
      await inTurn(() => call("POST", `/sandboxes/${id}/resume`, {})).catch((error) => {
        // It is waking already (an answer lost on the way, or someone on boat's site).
        if (error instanceof BoatError && error.status === 409) return;
        // boat's no: it sleeps on. No answer: it may be waking.
        if (error instanceof BoatError && error.status < 500) paid(o);
        else void restOnceUp(o);
        throw error;
      });
    }
    await ready(id).catch((error) => {
      void restOnceUp(o);
      throw error;
    });
    paid(o);
    await hydrated(id, woke);
    // Its agent was in the middle of a turn.
    if (busy.has(id)) live(id, WORKING_S);
    return id;
  };
  /**
   * A wake that gave up on a machine still starting: it comes up later with nobody there, for as long as its last agent's
   * work would have kept it (`WORKING_S`), and boat takes no time for one that is not up. So its time is set once it is.
   * In the journal until then: the next Inbox goes on with it.
   */
  const resting = new Set<string>();
  const restOnceUp = async (o: Owed): Promise<void> => {
    const id = o.rest!;
    if (resting.has(id)) return paid(o);
    resting.add(id);
    while (now() - o.at < WORKING_S * 1000) {
      await wait(15_000);
      // Woken again meanwhile: that one's to settle.
      if (closed) return;
      if (busy.has(id) || waking.has(id)) break;
      try {
        const state = (await call("GET", `/sandboxes/${id}`)).sandbox?.state ?? "";
        if (UP.has(state)) live(id, IDLE_S);
        if (UP.has(state) || DOWN.has(state)) break;
      } catch (error) {
        if (gone(error)) break;
      }
    }
    resting.delete(id);
    paid(o);
  };
  /** One wake per machine: everyone who asks meanwhile gets the same one. */
  const waking = new Map<string, Promise<string>>();

  const remove = async (id: string) => {
    busy.delete(id);
    whole.delete(id);
    wanted.delete(id);
    waiting.get(id)?.reject(new Error("boat: the machine was deleted."));
    waiting.delete(id);
    if (!(await settle(await owe({ id })))) void settleAll();
  };

  const busy = new Set<string>();
  for (const o of owed) if (o.rest) void restOnceUp(o);
  // How long each may go on: the latest wanted, sent one at a time, so an earlier one never lands last.
  const wanted = new Map<string, number>();
  const telling = new Set<string>();
  const tell = async (id: string) => {
    if (telling.has(id)) return;
    telling.add(id);
    for (let failures = 0; wanted.has(id) && !closed; ) {
      const ttlSeconds = wanted.get(id)!;
      wanted.delete(id);
      try {
        await call("PATCH", `/sandboxes/${id}`, { ttlSeconds });
        failures = 0;
      } catch (error) {
        // boat's no (it is asleep, or gone) is an answer; anything else is tried again, unless another is wanted by now.
        if (error instanceof BoatError && error.status < 500 && error.status !== 429) continue;
        if (!wanted.has(id)) wanted.set(id, ttlSeconds);
        await wait((error instanceof BoatError && error.retryAfterMs) || RETRY_MS[Math.min(failures++, RETRY_MS.length - 1)]!);
      }
    }
    telling.delete(id);
  };
  const live = (id: string, ttlSeconds: number) => {
    wanted.set(id, ttlSeconds);
    awakeUntil.set(id, now() + ttlSeconds * 1000);
    void tell(id);
  };
  let renew: ReturnType<typeof setInterval> | null = null;

  return {
    up(id, name, known) {
      if (id === null) return make(name, known);
      let one = waking.get(id);
      if (!one) {
        one = wake(id, name, known).finally(() => waking.delete(id));
        waking.set(id, one);
      }
      return one;
    },
    filled: (id) => whole.has(id),
    working(id) {
      // Sent again when it already works: a time boat refused, or an idle one sent since, would let it sleep under work.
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
      closed = true;
      if (renew) renew = (clearInterval(renew), null);
    },
  };
}

function readJournal(file: string | undefined): Owed[] {
  try {
    return file && existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Owed[]) : [];
  } catch {
    return [];
  }
}
