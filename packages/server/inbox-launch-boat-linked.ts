/**
 * The Inbox's one `LaunchBoat` (inbox-launch-boat.ts), on the boat account Settings → Cloud agents links on this
 * computer. Made when a launch first needs it, and again when the linked key changes; the fleet's journal is a file in
 * the Inbox's data folder, one per key (a machine an old key made is deleted with that key, never tried with another).
 *
 * A launch keeps the `LaunchBoat` that opened it: its machine, its streams and its turns are that key's, also after the
 * person puts another key in its place (each new start asks what is linked now). Unlinked: that key is used for nothing
 * more, its open output included (`unlinked`), as with cloud agents off, until the same key is linked again. No account
 * linked: a start is refused in plain words (`open` throws, so its line reads failed with them). Nothing here runs while
 * no agent is on boat: no timer, no request.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { CloudFacts } from "./inbox-cloud-facts";
import { boatFleet } from "./inbox-boat-fleet";
import { INBOX_BOAT_LABEL } from "@plannotator/core/inbox-cloud-accounts";
import { boatCall, type BoatFetch } from "./inbox-boat-machine";
import type { BoatCalls } from "./inbox-boat-process";
import { boatStreams } from "./inbox-boat-streams";
import type { BoatFiles } from "./inbox-launch-boat-files";
import type { BoatLanding } from "./inbox-launch-boat-work";
import { BOAT_HOME, BOAT_OWED, BOAT_STOPPED, boatKeyMark, BoatNotLinked, type BoatSay, createLaunchBoat, lateChild, leftIn, type BoatPlace, type LaunchBoat, type LaunchBoatTools, type LaunchBoatWork } from "./inbox-launch-boat";

/** What a launch on boat says when this computer has no boat account linked now. */
export const BOAT_NOT_LINKED_START = "boat isn't linked on this computer. Link your boat account in Settings → Cloud agents, then try again.";

/** Its machine is on an account that is not linked now: nothing there can be reached, or deleted, with this one's key. */
export const BOAT_OTHER_ACCOUNT = "This agent's machine is on the boat account that was linked before. Link that account again in Settings → Cloud agents, or start a new agent.";

/** The fleet's journal for one key, in the Inbox's data folder. The key itself is never written. */
export const boatJournalFile = (dataDir: string, key: string): string => join(dataDir, "inbox", `boat-fleet-${boatKeyMark(key)}.json`);

export interface LinkedLaunchBoat {
  /** The engine's `boat` option (inbox-launch.ts): the launches' folders are the engine's. */
  boat: (launchDir: (id: string) => string) => LaunchBoat;
  /**
   * The engine's `boatSeating`: "seating" while a launch's machine is being made or woken (boat may hold starts back
   * for as long as its limits say), then when it was ready; null when this Inbox never opened it, or what it started there has ended. A start's time to
   * connect counts from then, so a start boat made wait reads as one that takes longer, never as one that failed.
   */
  seating: (launchId: string) => number | "seating" | null;
  /**
   * At the Inbox's start: a journal left with something owed (a create without an answer, a delete boat never took, an
   * Inbox that was killed) makes the fleet now, which settles it. Nothing is made or asked when nothing is owed.
   */
  settleLeft(): Promise<void>;
  /**
   * Someone looks at agents on boat: the state and the cost of all the Inbox's machines, in one request for each 200
   * (`facts` reads the answers). Asked at most every `LOOK_MS`, and never by itself. It never rejects.
   */
  look(): Promise<void>;
  /**
   * Someone asks about this one agent: how full and how busy its machine is (`facts` reads the answer), at most every
   * `LOOK_MS`. Asked only of one known to be awake: boat doesn't say whether it would wake another. It never rejects.
   */
  load(launchId: string): Promise<void>;
  /** The person unlinked their account: no key it had is used again until that one is linked again. */
  unlinked(): void;
  close(): void;
}

const LOOK_MS = 30_000;
const KEY_AGAIN_MS = [5_000, 30_000, 60_000, 300_000];
/** How long one of its requests may take: past it, the look is over and a later one asks again. */
const LOOK_WAIT_MS = 15_000;

export function linkedLaunchBoat(options: {
  dataDir: string;
  /** The linked key, null when none (`cloudAccounts.keyOf("boat")`): read at each new start, never sent anywhere but boat. Rejects when its store does not answer (a locked Keychain): that says nothing of the account. */
  keyOf: () => Promise<string | null>;
  fetch: BoatFetch;
  /** Tests: the fake boat's stream server. */
  origin?: string;
  wait?: (ms: number) => Promise<void>;
  /** Tests: `LOOK_WAIT_MS`. */
  lookWaitMs?: number;
  home?: (machine: string) => string;
  /** The code both ways (boat-work's `createLaunchBoatWork`) and the agent's Inbox tools there (boat-tools'): absent, none. */
  work?: (calls: BoatCalls) => LaunchBoatWork;
  /** The person's files an agent there is told of. */
  files?: (calls: BoatCalls, home: (machine: string) => string) => BoatFiles;
  tools?: (calls: BoatCalls, home: (machine: string) => string, files: BoatFiles | undefined) => LaunchBoatTools;
  log?: (line: string) => void;
  say?: BoatSay;
  /** What puts an agent's work into the folder, whatever account its machine is on, or was. */
  landing?: BoatLanding;
  /** The `cloud-agents` switch: off, what is open to boat closes. Absent: on. */
  on?: () => boolean;
  /** Keeps what boat's answers say of the machines (inbox-cloud-facts.ts). */
  facts?: Pick<CloudFacts, "heard" | "placed" | "of">;
}): LinkedLaunchBoat {
  const boatFetch = options.facts?.heard(options.fetch) ?? options.fetch;
  interface Made {
    key: string;
    boat: LaunchBoat;
    hangUp: () => void;
    close: () => void;
  }
  let launchDir: ((id: string) => string) | null = null;
  /** By key: one per key the Inbox was linked with while it ran (a relink to the same key is the same one). */
  const made = new Map<string, Made>();
  /** Each launch's own, once it opened (or is opening) there. */
  const of = new Map<string, Made>();
  let making: Promise<Made | null> | null = null;
  let closed = false;
  /** Each launch's last open, while this Inbox runs: one entry per launch, gone with it. */
  const seated = new Map<string, number | "seating">();

  /** Keys the person unlinked. */
  const dropped = new Set<string>();
  const unlinked = () => {
    for (const one of made.values()) {
      if (dropped.has(one.key)) continue;
      dropped.add(one.key);
      one.hangUp();
    }
  };

  const make = (key: string): Made => {
    dropped.delete(key);
    const known = made.get(key);
    if (known) return known;
    const streams = boatStreams(key, { ...(options.origin ? { origin: options.origin } : {}), on: () => !dropped.has(key) && options.on?.() !== false });
    const fetch: BoatFetch = async (url, init) => {
      if (dropped.has(key)) throw new BoatNotLinked(BOAT_NOT_LINKED_START);
      return boatFetch(url, init);
    };
    const fleet = boatFleet(key, fetch, { journal: boatJournalFile(options.dataDir, key), ...(options.wait ? { wait: options.wait } : {}) });
    const calls: BoatCalls = { key, fetch, streams, ...(options.wait ? { wait: options.wait } : {}) };
    const home = options.home ?? (() => BOAT_HOME);
    const files = options.files?.(calls, home);
    const boat = createLaunchBoat({
      calls,
      fleet,
      launchDir: launchDir!,
      ...(options.work ? { work: options.work(calls) } : {}),
      ...(files ? { files } : {}),
      ...(options.tools ? { tools: options.tools(calls, home, files) } : {}),
      ...(options.log ? { log: options.log } : {}),
      ...(options.say ? { say: options.say } : {}),
      ...(options.home ? { home: options.home } : {}),
      ...(options.facts ? { placed: options.facts.placed } : {}),
    });
    const one = { key, boat, hangUp: () => streams.close(), close: () => (boat.close(), streams.close(), fleet.close()) };
    made.set(key, one);
    return one;
  };
  /** The one for the key linked now (read each time: a relink takes effect at the next start), or null. */
  const current = async (): Promise<Made | null> => {
    // Two starts at once read the key once.
    making ??= options
      .keyOf()
      .then((key) => (key ? make(key) : null))
      .finally(() => (making = null));
    return making;
  };
  /** A launch's machine as its own folder names it, with no `LaunchBoat` made (an Inbox that just started). */
  const kept = (launchId: string): Partial<BoatPlace> | null => {
    try {
      const file = join(launchDir!(launchId), "boat.json");
      return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Partial<BoatPlace>) : null;
    } catch {
      return null;
    }
  };
  const keptMachine = (launchId: string): string | null => kept(launchId)?.machine ?? null;
  /** The launch's own, else the one for the key linked now, when that key's account has its machine (a new key of the same account does). */
  const onAccount = async (launchId: string): Promise<Made | null> => {
    const own = of.get(launchId);
    const mine = own && !dropped.has(own.key) ? own : null;
    const one = (await current().catch((error) => mine ?? Promise.reject(error))) ?? mine;
    if (one && own === one) return one;
    const place = kept(launchId);
    if (!one || !place?.machine || !place.key || place.key === boatKeyMark(one.key)) return one;
    const there = await options.fetch(`https://boat.dev/api/v1/sandboxes/${place.machine}`, { method: "GET", headers: { Authorization: `Bearer ${one.key}` } });
    if (there.status === 404) throw new BoatNotLinked(BOAT_OTHER_ACCOUNT);
    return one;
  };
  /** A turn still runs there: a store that does not answer (locked until the person signs in) is asked until it does. */
  const onAccountInTime = async (launchId: string): Promise<Made | null> => {
    for (let tries = 0; !closed; tries++) {
      try {
        await current();
        break;
      } catch {
        await (options.wait ?? Bun.sleep)(KEY_AGAIN_MS[Math.min(tries, KEY_AGAIN_MS.length - 1)]!);
      }
    }
    return onAccount(launchId);
  };
  /** The turns an earlier Inbox left running that are being reached now. */
  const attaching = new Set<string>();
  const ownOf = (launchId: string): Made | null => of.get(launchId) ?? (made.size === 1 ? [...made.values()][0]! : null);

  const launchBoat: LaunchBoat = {
    async open(launch) {
      // A restart goes on where it is (its key, while that one is still made); a new start on the key linked now.
      seated.set(launch.id, "seating");
      try {
        const one = await onAccount(launch.id);
        if (!one) throw new BoatNotLinked(BOAT_NOT_LINKED_START);
        of.set(launch.id, one);
        const seat = await one.boat.open(launch);
        const at = Date.now();
        seated.set(launch.id, at);
        return {
          ...seat,
          // Its process over, nothing connects any more: a delivery's own failed try would else hold the next start for a minute.
          spawn: async (argv, env) => {
            const child = await seat.spawn(argv, env);
            const over = () => void (seated.get(launch.id) === at && seated.delete(launch.id));
            void child.exited.then(over, over);
            return child;
          },
        };
      } catch (error) {
        seated.delete(launch.id);
        throw error;
      }
    },
    async beforeTurn(launch) {
      return (ownOf(launch.id) ?? (await current()))?.boat.beforeTurn(launch) ?? null;
    },
    left(launch) {
      const left = leftIn(launchDir!(launch.id));
      return left && { state: left.state, child: lateChild(launchBoat.attach(launch)) };
    },
    async attach(launch) {
      attaching.add(launch.id);
      try {
        const one = await onAccountInTime(launch.id);
        if (!one) throw new BoatNotLinked(BOAT_NOT_LINKED_START);
        of.set(launch.id, one);
        return await one.boat.attach(launch);
      } finally {
        attaching.delete(launch.id);
      }
    },
    turn(launchId, working) {
      ownOf(launchId)?.boat.turn(launchId, working);
    },
    background(launchId, open) {
      ownOf(launchId)?.boat.background?.(launchId, open);
    },
    machineOf(launchId) {
      const own = ownOf(launchId)?.boat.machineOf(launchId);
      if (own) return own;
      const machine = keptMachine(launchId);
      if (machine) options.facts?.placed(launchId, machine);
      return machine;
    },
    notHere(launchId) {
      const place = kept(launchId) as BoatPlace | null;
      if (!place) return [];
      return [
        ...(!place.gone && existsSync(join(launchDir!(launchId), BOAT_OWED)) ? (["machine"] as const) : []),
        ...(options.landing?.waiting(place) ? (["waits"] as const) : []),
        ...(options.landing?.beside(place) ? (["beside"] as const) : []),
      ];
    },
    catchUp(launchId) {
      const place = kept(launchId) as BoatPlace | null;
      if (place) options.landing?.follow(place);
      // Its turn is being taken up: that brings its work. (One that can't be, with no account, is asked for once there is.)
      if (attaching.has(launchId) || ![BOAT_OWED, BOAT_STOPPED].some((file) => existsSync(join(launchDir!(launchId), file)))) return;
      // Not linked, or another account: asked again when one is linked.
      void onAccount(launchId).then((one) => one && (of.set(launchId, one), one.boat.catchUp(launchId)), () => {});
    },
    close() {},
    async remove(launchId) {
      // Its machine is gone and its work is here: no account is asked for anything.
      const place = kept(launchId) as BoatPlace | null;
      if (place?.gone) return void (await options.landing?.finish(place));
      // What waits here goes in whether or not its machine's account is linked.
      if (place && options.landing?.waiting(place)) await options.landing.land(place).catch(() => {});
      const one = keptMachine(launchId) ? await onAccount(launchId) : (of.get(launchId) ?? null);
      seated.delete(launchId);
      if (!one && keptMachine(launchId)) throw new BoatNotLinked("no boat account is linked to delete it with");
      of.delete(launchId);
      await one?.boat.remove(launchId);
    },
  };

  const inTime: BoatFetch = (url, init) => boatFetch(url, { ...init, signal: AbortSignal.timeout(options.lookWaitMs ?? LOOK_WAIT_MS) });
  /** By machine, each gone once the next may ask. */
  const loads = new Map<string, { at: number; done: Promise<void> }>();
  let looked = 0;
  let looking: Promise<void> | null = null;
  const lookNow = async () => {
    try {
      const key = await options.keyOf();
      if (!key) return;
      const label = encodeURIComponent(`${INBOX_BOAT_LABEL.key}=${INBOX_BOAT_LABEL.value}`);
      for (let cursor = ""; ; ) {
        const page = await boatCall(inTime, key, "GET", `/sandboxes?limit=200&label=${label}&include=cost${cursor && `&cursor=${encodeURIComponent(cursor)}`}`);
        if (!page.pageInfo?.hasMore || !page.pageInfo.nextCursor) return;
        cursor = page.pageInfo.nextCursor;
      }
    } catch {
      // Not reached: what was known stands, each with how old it is.
    } finally {
      looked = Date.now();
      looking = null;
    }
  };

  return {
    boat(dir) {
      launchDir = dir;
      return launchBoat;
    },
    look() {
      if (options.on?.() === false || (!looking && Date.now() - looked < LOOK_MS)) return Promise.resolve();
      return (looking ??= lookNow());
    },
    load(launchId) {
      const machine = options.on?.() === false ? null : launchBoat.machineOf(launchId);
      if (!machine || options.facts?.of(launchId)?.machine?.state !== "awake") return Promise.resolve();
      for (const [id, one] of loads) if (Date.now() - one.at >= LOOK_MS) loads.delete(id);
      const known = loads.get(machine);
      if (known) return known.done;
      const ask = async () => {
        const key = await options.keyOf();
        if (key) await boatCall(inTime, key, "GET", `/sandboxes/${machine}/metrics?range=1h`);
      };
      // Not reached, or not measured there: nothing is said of it.
      const done = ask().catch(() => {});
      loads.set(machine, { at: Date.now(), done });
      return done;
    },
    seating: (launchId) => seated.get(launchId) ?? null,
    async settleLeft() {
      const key = await options.keyOf().catch(() => null);
      if (!key || made.has(key)) return;
      try {
        const owed = JSON.parse(readFileSync(boatJournalFile(options.dataDir, key), "utf8")) as unknown[];
        if (Array.isArray(owed) && owed.length > 0 && launchDir) make(key);
      } catch {
        // No journal, or nothing readable in it: nothing is owed.
      }
    },
    unlinked,
    close() {
      closed = true;
      options.landing?.close();
      for (const one of made.values()) one.close();
      made.clear();
    },
  };
}
