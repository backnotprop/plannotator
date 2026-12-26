/**
 * Launched agents whose process runs on a boat machine (the bar, the owner 2026-12-15: an ordinary thread, the boat
 * icon the only difference). The launch host opens a seat there and starts its agent in it, a child like any other, so
 * turns, steps, approvals, notes and Stop are the same code as for an agent here. One machine per launch, kept in the
 * launch's own folder and deleted with it.
 *
 * Both sides speak JSON a line at a time, and each reads its own paths: the launch's folder here is put for the one on
 * the machine in every line that comes, and back in every line that goes. So an approval, a step and a file link name
 * the person's folder, and their own words that name it reach the agent as a folder it has.
 *
 * An idle machine falls asleep and its processes go, where an idle agent here would just sit there. That is no end of
 * the agent: the child says `slept`, the host goes on showing it idle, and the next message starts it again.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import type { InboxCloudFacts, InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { writeAgentFileAtomic } from "./agent-files";
import { boatFolderSwap } from "./inbox-boat-paths";
import type { BoatFleet } from "./inbox-boat-fleet";
import { boatCall, BoatError, BoatLineError, boatMachine, BoatNotLinked, boatUnlinked } from "./inbox-boat-machine";
import { attachBoatProcess, boatChannels, endBoatProcesses, startBoatProcess, type BoatCalls, type BoatProcess, type BoatProcessEvents, type BoatProcessRef } from "./inbox-boat-process";
import type { LaunchChild } from "./inbox-launch-host";
import type { BoatFiles } from "./inbox-launch-boat-files";
import { WorkKept, type BoatLanding } from "./inbox-launch-boat-work";

export const BOAT_HOME = "/home/user";

/** One launch's machine and its folder on both sides. `dir` is the launch's own folder here, for what a part keeps. */
export interface BoatPlace {
  launchId: string;
  machine: string;
  /** The launch's folder here, and the one that stands for it there. */
  here: string;
  there: string;
  dir: string;
  /** The key that made the machine (`boatKeyMark`). */
  key?: string;
  agent?: string;
  /** The branch of its own its agent works on (`InboxLaunchRecord.boat_branch`). Absent: it works in the person's folder as it is. */
  branch?: string;
  /** With `branch`: the commit that starts from (`boatFrom`). Absent: the checkout's last one. */
  from?: { commit: string; says: string };
  /** Its machine is deleted; what its agent did is all here. */
  gone?: true;
}

/** What `--from` may name: a branch, a tag or a commit, never an option or a range of git's. */
export const BOAT_FROM_NAME = /^(?!.*(?:\.\.|@\{|\/\/))[A-Za-z0-9_][A-Za-z0-9._\/+#@-]{0,199}$/;
/** An agent's own branch, by its thread's name: the launch's last characters keep two of one name apart. No slash: a branch `boat` would be in its way. */
export const boatBranch = (name: string | null, launchId: string): string =>
  `boat-${(name ?? "").normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 48).replace(/^-+|-+$/g, "") || "agent"}-${launchId.slice(-4).toLowerCase()}`;

/** A key by a name that says nothing of it. */
export const boatKeyMark = (key: string): string => createHash("sha256").update(key).digest("hex").slice(0, 16);

/**
 * A line of the Inbox's own in a launch's thread, once per `key`. Its thread gone: nothing, or with `always`, where the
 * person's work is, in a thread of its own.
 */
export type BoatSay = (place: BoatPlace, key: string, words: string, always?: boolean) => void;

/** The code, both ways (part C). Absent: the agent starts in an empty folder and nothing comes back. */
export interface LaunchBoatWork {
  /**
   * Makes `there` as `here` is now, before the agent starts and before each turn; cheap when nothing changed. What it
   * answers is put before the turn's words: what the agent must know of it (the person changed a file it changed too).
   */
  send(place: BoatPlace): Promise<string | null>;
  /**
   * What the agent did, committed or not, comes to this computer: resolves once it is here, whole and checked, and its
   * machine isn't needed for it any more. Then it goes into `here`, or waits for that (`landing`). Nothing of the
   * person's is overwritten.
   */
  bring(place: BoatPlace): Promise<void>;
  /** Something was sent to this machine: the folder there is a copy of the one here. */
  sent?(place: BoatPlace): boolean;
  /** What puts it into the folder, with nothing of boat. */
  landing?: BoatLanding;
}

/** An MCP server as an agent's config names it. */
export interface BoatInbox {
  command: string;
  args: string[];
  env: Record<string, string>;
}

/** The agent's own Inbox tools there (part B). Absent: it has none. */
export interface LaunchBoatTools {
  /** Plannotator on the machine, whose calls reach this Inbox as this launch's own agent. */
  ready(place: BoatPlace, launch: BoatLaunch): Promise<BoatInbox>;
  /** The launch is deleted: its way in ends. */
  ended(launchId: string): void;
}

export type BoatLaunch = Pick<InboxLaunchRecord, "id" | "agent" | "folder" | "boat_branch" | "boat_from">;

/** A launch's machine, up and with everything on it, ready for its agent to start. */
export interface BoatSeat {
  /** The Inbox's MCP server for the agent's config; null: none. */
  inbox: BoatInbox | null;
  /** Its home is known to be whole: a new machine's, or boat said it was filled. Else what is missing there may still come. */
  filled: boolean;
  /** The agent's process, in the launch's folder there, used as a local child. One at a time. */
  spawn(argv: readonly string[], env?: Record<string, string>): Promise<LaunchChild>;
}

export interface LaunchBoat {
  /** Makes or wakes the launch's machine and puts the code and the tools there; no earlier agent runs on it after. */
  open(launch: BoatLaunch): Promise<BoatSeat>;
  /** Before each turn goes in (not only the first): what to put before its words, or null. */
  beforeTurn(launch: BoatLaunch): Promise<string | null>;
  /** Whether the launch's agent works now: its machine stays up for that long; after, its work comes back and it may sleep. */
  turn(launchId: string, working: boolean): void;
  /**
   * Whether the agent has background work open (a background shell, a background agent) between its turns: its machine
   * stays up for that too, at most `BACKGROUND_MS` from when it began, since its end starts a turn of the agent's own.
   */
  background?(launchId: string, open: boolean): void;
  /**
   * An agent an earlier Inbox left in the middle of its turn (`LaunchChild.keep`): what its host kept, and its process,
   * heard from there on. Null: none. Read from the launch's folder, so known at once; an idle agent left nothing.
   */
  left(launch: BoatLaunch): { state: unknown; child: LaunchChild } | null;
  /** `left`'s process; rejects when it can't be reached. */
  attach(launch: BoatLaunch): Promise<LaunchChild>;
  /** Its machine, for the window (`InboxAgent.boat`); null while it has none yet. */
  machineOf(launchId: string): string | null;
  /** Where work of its is that isn't in the person's folder, from the files kept here; nothing is asked of boat. */
  notHere?(launchId: string): NonNullable<InboxCloudFacts["not_here"]>;
  /** How long before each try for a renewed Claude sign-in, in ms (tests). Absent: the host's own. */
  signInTries?: readonly number[];
  /** At the Inbox's start, and when boat is linked again: work an earlier turn still owes is asked for until it comes. */
  catchUp(launchId: string): void;
  /**
   * The agent's thread is deleted: what it did comes here, then its machine goes. Rejects, with the machine kept, while
   * its work can't come; asked again later. `BoatNotLinked`: not before an account is linked.
   */
  remove(launchId: string): Promise<void>;
  close(): void;
}

export { BoatNotLinked };

/**
 * A start on boat no try by the clock can mend: no account, or another one. Everything else passes when in doubt, boat
 * refusing the key or the credit too: a try it refuses starts no machine and costs nothing.
 */
export const boatStartLasts = (error: unknown): boolean => error instanceof BoatNotLinked || boatUnlinked(error);

// Both are tried again by the clock too: the words never say that only the person's press goes on.
export const BOAT_KEY_REFUSED = "boat no longer accepts your key. Replace it in Settings → Cloud agents.";
export const BOAT_NO_CREDIT = "boat has no credit left. Add money or start a plan on boat.dev.";

/** Why a start on boat failed, as its line says it. A 402 is also a member's cap in an organization, so only boat's own code for no credit is said as that. */
export const boatStartWords = (error: unknown): string => {
  if (error instanceof BoatError && error.status === 401) return BOAT_KEY_REFUSED;
  if (error instanceof BoatError && error.status === 402 && error.code === "billing_required") return BOAT_NO_CREDIT;
  return error instanceof Error ? error.message : String(error);
};

export function createLaunchBoat(options: {
  calls: BoatCalls;
  fleet: BoatFleet;
  launchDir: (id: string) => string;
  work?: LaunchBoatWork;
  tools?: LaunchBoatTools;
  /** The person's files go to the machine with the words that name them (inbox-launch-boat-files.ts). */
  files?: BoatFiles;
  log?: (line: string) => void;
  say?: BoatSay;
  /** A machine's home folder (tests: the fake's). */
  home?: (machine: string) => string;
  signInTries?: readonly number[];
  /** Told which machine a launch is on (inbox-cloud-facts.ts). */
  placed?: (launchId: string, machine: string) => void;
}): LaunchBoat {
  const { calls, fleet, work, tools } = options;
  const fileOf = (id: string) => join(options.launchDir(id), "boat.json");
  /** Kept in memory once read: the window's list asks for every agent's on each read. */
  const places = new Map<string, BoatPlace | null>();
  const placeOf = (id: string): BoatPlace | null => {
    let place = places.get(id);
    if (place === undefined) {
      try {
        place = existsSync(fileOf(id)) ? (JSON.parse(readFileSync(fileOf(id), "utf8")) as BoatPlace) : null;
      } catch {
        place = null;
      }
      if (place) options.placed?.(id, place.machine);
      places.set(id, place);
    }
    return place;
  };
  const keep = (launch: BoatLaunch, machine: string): BoatPlace => {
    const there = `${options.home?.(machine) ?? BOAT_HOME}/${basename(launch.folder).replace(/[^A-Za-z0-9._-]/g, "-") || "work"}`;
    const place = { launchId: launch.id, machine, here: launch.folder, there, dir: options.launchDir(launch.id), key: boatKeyMark(calls.key), agent: launch.agent, ...(launch.boat_branch ? { branch: launch.boat_branch } : {}), ...(launch.boat_from ? { from: launch.boat_from } : {}) };
    writeAgentFileAtomic(fileOf(launch.id), JSON.stringify(place), 0o600);
    places.set(launch.id, place);
    options.placed?.(launch.id, machine);
    return place;
  };
  const working = new Set<string>();
  /** The launches whose agent has background work open between turns, each until `BACKGROUND_MS` is up. */
  const holds = new Map<string, ReturnType<typeof setTimeout>>();
  /** Its agent works, in a turn or on background work: its machine stays up. */
  const busy = (id: string) => working.has(id) || holds.has(id);
  const unhold = (id: string): boolean => {
    const timer = holds.get(id);
    if (timer === undefined) return false;
    clearTimeout(timer);
    holds.delete(id);
    return true;
  };
  /** The last process of each launch. */
  const children = new Map<string, LaunchChild>();
  /**
   * A dropped line, a busy boat, a machine asleep or gone, an account that says no (its key was changed): the same again
   * may well go through, or says so. Whatever else it is (the machine can't give it, this computer can't take it, a fault nobody thought of) fails again.
   */
  const ofTheLine = (error: unknown) => error instanceof BoatLineError || (error instanceof BoatError && (error.status >= 500 || [401, 402, 403, 404, 408, 409, 429].includes(error.status)));
  /** A dropped connection is no reason for the person's folder to wait for the next turn. */
  const bring = async (place: BoatPlace): Promise<void> => {
    for (const ms of [1_000, 5_000, 0]) {
      try {
        return await work?.bring(place);
      } catch (error) {
        if (!ms || !ofTheLine(error)) throw error;
        await (calls.wait ?? Bun.sleep)(ms);
      }
    }
  };
  /** The work that is on its way back, by launch: nothing goes over before it is here. */
  const bringing = new Map<string, Promise<void>>();

  // A turn's work is owed from its first moment until it is on this computer: a file, so the next Inbox knows it too.
  // While it is, its machine is not deleted, and one loop for all asks for it again until it comes, waking the machine
  // for it. Whether it can go into the folder then is none of this: no machine is woken or kept up for that.
  const owedFile = (id: string) => join(options.launchDir(id), BOAT_OWED);
  const owes = (id: string) => existsSync(owedFile(id));
  /** The tries that failed for more than the line (`ofTheLine`): only a fault of the line may wake its machine without end. */
  const failed = (id: string) => Number(existsSync(owedFile(id)) ? readFileSync(owedFile(id), "utf8") : 0) || 0;
  /** Its machine can't give it: it is not woken for that any more. A turn of its, or the person, may change that. */
  const stuck = (id: string) => failed(id) >= STUCK;
  const why = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^boat: /, "").slice(0, 200);
  const here = (id: string) => !working.has(id) && rmSync(owedFile(id), { force: true });
  const stateOf = (place: BoatPlace): Promise<string> =>
    boatCall(calls.fetch, calls.key, "GET", `/sandboxes/${place.machine}`).then(
      (read) => read.sandbox?.state ?? "",
      (error) => (error instanceof BoatError && error.status === 404 ? "gone" : Promise.reject(error)),
    );
  /** Not known (boat doesn't answer): it may be. */
  const isUp = (place: BoatPlace) => stateOf(place).then((state) => !["gone", "error", "cancelled", "archived", "archiving"].includes(state), () => true);
  /**
   * An agent stopped while its machine slept, or was falling asleep, is frozen there and would go on at the wake:
   * whoever wakes the machine ends it first. A file, so the next Inbox knows it too.
   */
  const stopFile = (place: BoatPlace) => join(place.dir, BOAT_STOPPED);
  const stopping = new Map<string, Promise<void>>();
  let notEndedSaid = "";
  const notEnded = (line: string) => {
    if (line !== notEndedSaid) options.log?.(`Inbox: ${line}`);
    notEndedSaid = line;
  };
  const stopped = (place: BoatPlace): Promise<void> => {
    let one = stopping.get(place.launchId);
    if (one || !existsSync(stopFile(place))) return one ?? Promise.resolve();
    one = endBoatProcesses(calls, place.machine, notEnded)
      .then(() => {
        rmSync(join(place.dir, LEFT_FILE), { force: true });
        rmSync(stopFile(place), { force: true });
      })
      .finally(() => stopping.delete(place.launchId));
    stopping.set(place.launchId, one);
    return one;
  };
  /** Its machine up, so its work can be read; `BoatGone` when boat has it no more. */
  const wake = async (place: BoatPlace): Promise<void> => {
    const state = await stateOf(place);
    if (state === "gone" || state === "error" || state === "cancelled") throw new BoatGone("its machine is gone");
    await fleet.up(place.machine, basename(place.here));
    await stopped(place);
  };
  /** boat's calls for an agent's process: what is written to it wakes its machine. */
  const callsOf = (place: BoatPlace): BoatCalls => ({ ...calls, wake: () => wake(place) });
  /**
   * One round: the work asked for, a dropped line tried again. Nothing is owed once it is here. `rests`: its machine was
   * up for this, or for the turn before it, and may sleep after; another's time is left as it is.
   */
  const round = (place: BoatPlace, wakes: boolean, rests = wakes): Promise<void> => {
    const id = place.launchId;
    // Awake for its work, what its idle agent left running there may say something too: it is heard again.
    const awake = () => void children.get(id)?.up?.().catch(() => {});
    const run = (wakes ? wake(place).then(() => (awake(), stuck(id) && lastAsked.add(id), bring(place))) : bring(place)).then(
      () => void here(id),
      (error) => {
        if (!(error instanceof BoatGone) && !ofTheLine(error) && owes(id)) writeFileSync(owedFile(id), String(failed(id) + 1));
        throw error;
      },
    );
    const held: Promise<void> = run
      .catch(() => {})
      .then(() => {
        // Another turn may run by now: that one says when it is over.
        if (bringing.get(id) !== held) return;
        bringing.delete(id);
        if (rests && !holds.has(id)) fleet.idle(place.machine);
      });
    bringing.set(id, held);
    return run;
  };
  const late = new Map<string, BoatPlace>();
  /** Those whose thread was told that their work is late: it is told when it came, too. */
  const told = new Set<string>();
  const stuckWhy = new Map<string, string>();
  /** The stuck ones whose delete asked their machine once more, awake: then it is left alone. */
  const lastAsked = new Set<string>();
  let tries = 0;
  let chasing = false;
  let closed = false;
  const lost = (place: BoatPlace) => {
    late.delete(place.launchId);
    rmSync(owedFile(place.launchId), { force: true });
    options.say?.(place, `lost-${place.machine}`, "The boat machine this agent worked on is gone, and what it did there since its work last came back is gone with it. With its next message it starts from " + (place.branch ? "what came back last." : "your folder as it is now."));
  };
  const chase = async (): Promise<void> => {
    if (chasing) return;
    chasing = true;
    while (late.size > 0 && !closed) {
      await (calls.wait ?? Bun.sleep)(LATE_MS[Math.min(tries++, LATE_MS.length - 1)]!);
      await Promise.all(
        [...late].map(async ([id, place]) => {
          if (!owes(id)) return void late.delete(id);
          // A turn runs, or a round: that one brings it.
          if (closed || working.has(id) || bringing.has(id)) return;
          if (stuck(id)) {
            late.delete(id);
            return void options.say?.(place, `stuck-${place.machine}`, `What the agent did on boat can't be brought here: ${stuckWhy.get(id) ?? "its machine can't give it"}. It stays on its machine, and the Inbox asks again after the agent's next turn.`);
          }
          try {
            await round(place, true);
            late.delete(id);
            if (told.delete(id)) options.say?.(place, `back-${Date.now()}`, "What the agent did on boat is on this computer now.");
          } catch (error) {
            if (error instanceof BoatGone) return lost(place);
            if (!ofTheLine(error)) stuckWhy.set(id, why(error));
            if (stuck(id) || told.has(id)) return;
            told.add(id);
            options.say?.(place, `late-${Date.now()}`, "What the agent did on boat could not be brought here yet. The Inbox keeps trying: until then it is on its boat machine.");
          }
        }),
      );
    }
    chasing = false;
  };
  const behind = (place: BoatPlace) => {
    late.set(place.launchId, place);
    tries = 0;
    void chase();
  };

  /**
   * The folder there as the one here. An agent whose work can't come into it (`WorkKept`, or its machine can't give it)
   * still works on, in its folder as it is: it and the person are told.
   */
  const meet = async (place: BoatPlace): Promise<string | null> => {
    try {
      // What it did before comes first, whether or not anything changed here.
      if (owes(place.launchId)) await bring(place).then(() => here(place.launchId));
      return (await work?.send(place)) ?? null;
    } catch (error) {
      const fetched = error instanceof WorkKept;
      if ((!fetched && ofTheLine(error)) || !work?.sent?.(place)) throw error;
      // Work that can't go into the folder has been said (`BoatLanding`).
      if (!fetched) options.say?.(place, `apart-${why(error).slice(0, 60)}`, `What the agent did on boat can't be brought here: ${why(error)}. It stays on its machine.`);
      return `Your folder and the person's could not be brought together (${why(error)}). What you change stays on this machine until that is solved. Tell the person.`;
    }
  };
  const seat = async (launch: BoatLaunch, had: BoatPlace | null): Promise<BoatSeat> => {
    const machine = await fleet.up(had?.machine ?? null, basename(launch.folder), (made) => {
      // Deleted meanwhile: a machine made in place of its lost one is no one's, and goes again (the fleet's `make`).
      if (had && !existsSync(fileOf(launch.id))) throw new Error("its thread was deleted");
      if (had && had.machine !== made && owes(launch.id)) lost(had);
      keep(launch, made);
    });
    const filled = fleet.filled(machine);
    const place = placeOf(launch.id)!;
    // An agent this Inbox lost hold of (it was killed) may still run there: one at a time writes the conversation.
    await stopping.get(launch.id)?.catch(() => {});
    for (const file of [LEFT_FILE, BOAT_STOPPED]) rmSync(join(place.dir, file), { force: true });
    await endBoatProcesses(calls, machine, notEnded);
    await boatMachine(machine, calls.key, calls.fetch).run(`mkdir -p '${place.there}'`);
    await meet(place);
    const inbox = tools ? await tools.ready(place, launch) : null;
    return {
      inbox,
      filled,
      spawn: async (argv, env) => {
        // A new process has no background work yet; one the old process held ends here, whenever that one's end is heard.
        unhold(launch.id);
        const child = await boatChild(calls, machine, (on) => startBoatProcess(callsOf(place), machine, { argv, cwd: place.there, env }, on), place, 0, () => busy(launch.id), options.files);
        children.set(launch.id, child);
        // One that ended with no turn (a start that failed) keeps its machine up for nothing; its background work ended with it.
        void child.exited.then(() => children.get(launch.id) === child && unhold(launch.id), () => {});
        void child.exited.then(() => !busy(launch.id) && !bringing.has(launch.id) && fleet.idle(machine));
        return child;
      },
    };
  };

  const background = (launchId: string, open: boolean): void => {
    const place = placeOf(launchId);
    if (!open) {
      if (unhold(launchId) && place && !working.has(launchId) && !bringing.has(launchId)) fleet.idle(place.machine);
      return;
    }
    if (holds.has(launchId)) return;
    const timer = setTimeout(() => background(launchId, false), BACKGROUND_MS);
    (timer as { unref?: () => void }).unref?.();
    holds.set(launchId, timer);
    if (place) fleet.working(place.machine);
  };

  return {
    signInTries: options.signInTries,
    async open(launch) {
      await bringing.get(launch.id);
      const had = placeOf(launch.id);
      try {
        return await seat(launch, had);
      } catch (error) {
        // Nothing runs there: it sleeps as an idle one does.
        const place = placeOf(launch.id);
        if (place) fleet.idle(place.machine);
        throw error;
      }
    },
    async beforeTurn(launch) {
      await bringing.get(launch.id);
      const place = placeOf(launch.id);
      if (!place) return null;
      try {
        return await meet(place);
      } catch (error) {
        // It fell asleep just now.
        if (!(error instanceof BoatError) || error.status !== 409) throw error;
        await wake(place);
        return meet(place);
      }
    },
    turn(launchId, works) {
      const place = placeOf(launchId);
      if (!place) return;
      if (works) {
        if (!working.has(launchId)) writeFileSync(owedFile(launchId), "");
        return void (working.add(launchId), bringing.delete(launchId), fleet.working(place.machine));
      }
      if (!working.delete(launchId)) return void (holds.has(launchId) || fleet.idle(place.machine));
      round(place, false, true).catch((error) => {
        options.log?.(`Inbox launch ${launchId}: its work did not come back: ${error instanceof Error ? error.message : String(error)}`);
        if (working.has(launchId) || placeOf(launchId) !== place) return;
        behind(place);
      });
    },
    background,
    catchUp(launchId) {
      const place = placeOf(launchId);
      // Stopped, and that Inbox quit before boat had it: it may still run.
      if (place && existsSync(stopFile(place))) void isUp(place).then((up) => (up ? stopped(place) : undefined)).catch(() => {});
      if (place && owes(launchId) && !stuck(launchId) && !working.has(launchId) && !late.has(launchId)) behind(place);
    },
    close() {
      closed = true;
      for (const id of [...holds.keys()]) unhold(id);
    },
    left(launch) {
      const left = leftIn(options.launchDir(launch.id));
      return left && { state: left.state, child: lateChild(this.attach(launch)) };
    },
    async attach(launch) {
      const place = placeOf(launch.id);
      const left = leftIn(options.launchDir(launch.id));
      if (!place || left?.ref.machine !== place.machine) throw new Error("its process is not known any more");
      working.add(launch.id);
      fleet.working(place.machine);
      // Before its output is heard; a tool call that waits there comes again by itself.
      await tools?.ready(place, launch).catch(() => {});
      const child = await boatChild(calls, place.machine, async (on) => attachBoatProcess(callsOf(place), left!.ref, on), place, left!.ref.stdout, () => busy(launch.id), options.files);
      children.set(launch.id, child);
      // This computer may have been off for long enough that boat put it to sleep in the middle of its turn.
      void child.up?.().catch(() => {});
      return child;
    },
    machineOf: (launchId) => placeOf(launchId)?.machine ?? null,
    async remove(launchId) {
      const place = placeOf(launchId);
      tools?.ended(launchId);
      working.delete(launchId);
      unhold(launchId);
      if (place && !place.gone) {
        // What it did stays, as with an agent here: its machine goes only once all of that is on this computer. With
        // nothing owed, a job it left running may have done more since: a machine that is up is asked for that as for a
        // turn's work (one asleep is not woken), and so is one that has the only sure copy of what waits here.
        if (!owes(launchId) && (work?.landing?.doubtful(place) || (await isUp(place)))) writeFileSync(owedFile(launchId), "");
        if (owes(launchId)) {
          const wakes = !stuck(launchId) || !lastAsked.has(launchId);
          const back = (bringing.get(launchId) ?? Promise.resolve()).then(() => (owes(launchId) ? round(place, wakes) : undefined));
          const tooLong = Bun.sleep(15_000).then(() => Promise.reject(new Error("what its agent did is not here yet")));
          tooLong.catch(() => {});
          try {
            await Promise.race([back, tooLong]);
          } catch (error) {
            if (!(error instanceof BoatGone)) {
              if (stuck(launchId)) options.say?.(place, "stuck-deleted", `What this agent did on boat can't be brought here: ${why(error)}. Its machine is kept, asleep, on your boat account (${place.machine}). Delete it there if you don't need it.`, true);
              throw error;
            }
            options.say?.(place, "lost-deleted", "boat no longer has this agent's machine, and what it did there since its work last came back is gone with it.", true);
            rmSync(owedFile(launchId), { force: true });
          }
        }
        await fleet.remove(place.machine);
        writeAgentFileAtomic(fileOf(launchId), JSON.stringify({ ...place, gone: true } satisfies BoatPlace), 0o600);
        places.delete(launchId);
      }
      late.delete(launchId);
      told.delete(launchId);
      stuckWhy.delete(launchId);
      lastAsked.delete(launchId);
      children.delete(launchId);
      if (place) await work?.landing?.finish(place);
      places.delete(launchId);
    },
  };
}

/** How long the work of a turn that did not come back waits before it is asked for again. */
const LATE_MS = [10_000, 30_000, 60_000, 300_000];
/** Failures of one turn's work that are its machine's own, after which it is left to sleep. */
const STUCK = 3;
/** The longest an agent's background work keeps its machine up with no turn: a server it left running is no reason for good. */
const BACKGROUND_MS = 2 * 60 * 60_000;
/** boat has the machine no more: what was on it can't come. */
class BoatGone extends Error {}

/** There while a turn of the launch has work that is not here yet. */
export const BOAT_OWED = "boat-owed";
const LEFT_FILE = "boat-process.json";
/** There from a Stop until its agent is known to have ended. */
export const BOAT_STOPPED = "boat-stopped";
/** What `LaunchChild.keep` wrote for a launch; nothing for one that was stopped. */
export function leftIn(dir: string): { ref: BoatProcessRef; state: unknown } | null {
  try {
    const file = join(dir, LEFT_FILE);
    return existsSync(file) && !existsSync(join(dir, BOAT_STOPPED)) ? (JSON.parse(readFileSync(file, "utf8")) as { ref: BoatProcessRef; state: unknown }) : null;
  } catch {
    return null;
  }
}

/** A child at once, for one that is still being reached: what is written waits for it. One never reached has ended. */
export function lateChild(coming: Promise<LaunchChild>): LaunchChild {
  const never = new Promise<never>(() => {});
  const then = (job: (child: LaunchChild) => void) => void coming.then(job, () => {});
  const piped = (of: "stdout" | "stderr") =>
    new ReadableStream<Uint8Array>({
      async start(to) {
        try {
          for await (const chunk of (await coming)[of]) to.enqueue(chunk);
        } catch {
          // Never reached: it has nothing to say.
        }
        to.close();
      },
    });
  return {
    stdin: { write: (text) => coming.then((child) => child.stdin.write(text)), end: () => then((child) => void child.stdin.end()) },
    stdout: piped("stdout"),
    stderr: piped("stderr"),
    exited: coming.then((child) => child.exited, () => 143),
    slept: coming.then((child) => child.slept ?? never, () => never),
    kill: (signal) => then((child) => child.kill(signal)),
    keep: (lines, state) => then((child) => child.keep?.(lines, state)),
    detach: () => then((child) => child.detach?.()),
    up: () => coming.then((child) => child.up?.() ?? "up", () => "over" as const),
  };
}

/** A process on boat with the parts of a local child a launch host uses. */
async function boatChild(calls: BoatCalls, machine: string, begin: (on: BoatProcessEvents) => Promise<BoatProcess>, folder: BoatPlace, from: number, works: () => boolean, files?: BoatFiles): Promise<LaunchChild> {
  const { toHere, toThere } = boatFolderSwap(folder.here, folder.there);
  const bytes = new TextEncoder();
  const pipe = () => {
    let to!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start: (controller) => void (to = controller) });
    return { stream, add: (text: string) => to.enqueue(bytes.encode(text)), close: () => to.close() };
  };
  const [out, err] = [pipe(), pipe()];
  // A path can be cut between two pieces, never between two lines.
  let rest = "";
  let ended!: (code: number) => void;
  let sleeps!: () => void;
  const exited = new Promise<number>((resolve) => (ended = resolve));
  const slept = new Promise<void>((resolve) => (sleeps = resolve));
  let asleep = false;
  let detached = false;
  let before: Promise<unknown> = Promise.resolve();
  /** Where the output's lines end, in bytes, from line `first` on; `heard`: how far it has been heard. */
  let ends = [from];
  let first = 0;
  let heard = from;
  const process: BoatProcess = await begin({
    stdout(text) {
      let at = 0;
      for (let nl = text.indexOf("\n"); nl >= 0; nl = text.indexOf("\n", at)) {
        heard += Buffer.byteLength(text.slice(at, nl + 1));
        ends.push(heard);
        at = nl + 1;
      }
      heard += Buffer.byteLength(text.slice(at));
      const end = text.lastIndexOf("\n") + 1;
      if (end === 0) return void (rest += text);
      out.add(toHere(rest + text.slice(0, end)));
      rest = text.slice(end);
    },
    stderr: err.add,
    // As after this computer slept: an agent at work goes on with its turn; an idle one is left asleep.
    back: () => void (works() && process.up().catch(() => {})),
    idle: () => !works(),
    // The agent's Inbox tools there (inbox-launch-boat-tools.ts): their calls come with its output.
    channel: (line) => boatChannels.heard(calls.fetch, machine, line),
    exit({ code, lost }) {
      if (rest) out.add(toHere(rest));
      out.close();
      err.close();
      if (lost) {
        asleep = true;
        sleeps();
      } else ended(code ?? 143);
    },
  });
  return {
    stdin: {
      write: (text) => {
        if (!files) return process.write(toThere(text));
        // In order: what is written while a file is on its way waits behind it.
        const sent = before.then(async () => process.write(toThere(await files(machine, text))));
        before = sent.catch(() => {});
        return sent;
      },
      end: () => (asleep ? ended(0) : before.then(() => process.end())),
    },
    stdout: out.stream,
    stderr: err.stream,
    exited,
    slept,
    // One its machine sleeps with is over without its own end.
    kill() {
      if (asleep) return ended(143);
      // Before boat is asked: a wake that ends after that finds it (`stopped`).
      const file = join(folder.dir, BOAT_STOPPED);
      writeFileSync(file, "");
      void process.stop().then(
        () => (asleep ? ended(143) : detached || rmSync(file, { force: true })),
        () => {},
      );
    },
    keep(lines, state) {
      const file = join(folder.dir, LEFT_FILE);
      ends = ends.slice(Math.max(0, lines - first));
      first = Math.max(first, lines);
      if (state === null) return rmSync(file, { force: true });
      writeAgentFileAtomic(file, JSON.stringify({ ref: { ...process.ref, stdout: ends[0] }, state }), 0o600);
    },
    detach() {
      detached = true;
      process.detach();
    },
    up: () => process.up(),
  };
}
