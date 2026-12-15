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
import type { InboxLaunchRecord } from "@plannotator/core/inbox-types";
import { writeAgentFileAtomic } from "./agent-files";
import type { BoatFleet } from "./inbox-boat-fleet";
import { boatCall, BoatError, boatMachine, BoatScriptError } from "./inbox-boat-machine";
import { attachBoatProcess, boatChannels, endBoatProcesses, startBoatProcess, type BoatCalls, type BoatProcess, type BoatProcessEvents, type BoatProcessRef } from "./inbox-boat-process";
import type { LaunchChild } from "./inbox-launch-host";
import type { BoatFiles } from "./inbox-launch-boat-files";
import { WorkKept } from "./inbox-launch-boat-work";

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
  /** Its machine is deleted; what its agent did is here and waits for the folder. */
  gone?: true;
}

/** A key by a name that says nothing of it. */
export const boatKeyMark = (key: string): string => createHash("sha256").update(key).digest("hex").slice(0, 16);

/** A line of the Inbox's own in a launch's thread, once per `key`; nothing when the thread is gone. */
export type BoatSay = (launchId: string, key: string, words: string) => void;
/** The same when the agent or its thread is deleted: in that thread, or in one of its own. */
export type BoatTell = (place: BoatPlace, key: string, words: string) => void;

/** The code, both ways (part C). Absent: the agent starts in an empty folder and nothing comes back. */
export interface LaunchBoatWork {
  /**
   * Makes `there` as `here` is now, before the agent starts and before each turn; cheap when nothing changed. What it
   * answers is put before the turn's words: what the agent must know of it (the person changed a file it changed too).
   */
  send(place: BoatPlace): Promise<string | null>;
  /** After a turn: what the agent changed, committed or not, comes into `here`. Nothing of the person's is overwritten. */
  bring(place: BoatPlace): Promise<void>;
  /** Something was sent to this machine: the folder there is a copy of the one here. */
  sent?(place: BoatPlace): boolean;
  /** Since when the agent's work is on this computer and waits to go into the folder; null: none does. */
  came?(place: BoatPlace): string | null;
  /** A turn begins: what came before it is not the latest any more. */
  began?(place: BoatPlace): void;
  /** Work that came and can't go in, put where the next bring does not take it: its file. */
  setAside?(place: BoatPlace): string | null;
  /** The launch is deleted: what is kept here for it goes. */
  ended?(place: BoatPlace): Promise<void>;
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

export type BoatLaunch = Pick<InboxLaunchRecord, "id" | "agent" | "folder">;

/** A launch's machine, up and with everything on it, ready for its agent to start. */
export interface BoatSeat {
  /** The Inbox's MCP server for the agent's config; null: none. */
  inbox: BoatInbox | null;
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
   * An agent an earlier Inbox left in the middle of its turn (`LaunchChild.keep`): what its host kept, and its process,
   * heard from there on. Null: none. Read from the launch's folder, so known at once; an idle agent left nothing.
   */
  left(launch: BoatLaunch): { state: unknown; child: LaunchChild } | null;
  /** `left`'s process; rejects when it can't be reached. */
  attach(launch: BoatLaunch): Promise<LaunchChild>;
  /** Its machine, for the window (`InboxAgent.boat`); null while it has none yet. */
  machineOf(launchId: string): string | null;
  /** At the Inbox's start, and when boat is linked again: work an earlier turn still owes is asked for until it comes. */
  catchUp(launchId: string): void;
  /**
   * The agent's thread is deleted: what it did comes here, then its machine goes. Rejects, with the machine kept, while
   * its work can't come; asked again later. `BoatNotLinked`: not before an account is linked.
   */
  remove(launchId: string): Promise<void>;
  close(): void;
}

/** Nothing can be done for a launch until the account that has its machine is linked. */
export class BoatNotLinked extends Error {}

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
  tell?: BoatTell;
  /** A machine's home folder (tests: the fake's). */
  home?: (machine: string) => string;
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
      places.set(id, place);
    }
    return place;
  };
  const keep = (launch: BoatLaunch, machine: string): BoatPlace => {
    const there = `${options.home?.(machine) ?? BOAT_HOME}/${basename(launch.folder).replace(/[^A-Za-z0-9._-]/g, "-") || "work"}`;
    const place = { launchId: launch.id, machine, here: launch.folder, there, dir: options.launchDir(launch.id), key: boatKeyMark(calls.key), agent: launch.agent };
    writeAgentFileAtomic(fileOf(launch.id), JSON.stringify(place), 0o600);
    places.set(launch.id, place);
    return place;
  };
  const working = new Set<string>();
  /** A dropped connection is no reason for the person's folder to wait for the next turn. */
  const bring = async (place: BoatPlace): Promise<void> => {
    for (const ms of [1_000, 5_000, 0]) {
      try {
        return await work?.bring(place);
      } catch (error) {
        if (!ms || again(error)) throw error;
        await (calls.wait ?? Bun.sleep)(ms);
      }
    }
  };
  /** The work that is on its way back, by launch: nothing goes over before it is here. */
  const bringing = new Map<string, Promise<void>>();

  // A turn's work is owed from its first moment until it is here: a file, so the next Inbox knows it too. While it is,
  // its machine is not deleted, and one loop for all asks for it again until it comes, waking the machine for it.
  const owedFile = (id: string) => join(options.launchDir(id), BOAT_OWED);
  const owes = (id: string) => existsSync(owedFile(id));
  /** Not the line: what failed fails again. The file counts those of this turn's work that its machine has to mend. */
  const again = (error: unknown) => error instanceof WorkKept || error instanceof BoatScriptError;
  const failed = (id: string) => Number(existsSync(owedFile(id)) ? readFileSync(owedFile(id), "utf8") : 0) || 0;
  /** Its machine can't give it: it is not woken for that any more. A turn of its, or the person, may change that. */
  const stuck = (id: string) => failed(id) >= STUCK;
  const why = (error: unknown) => (error instanceof Error ? error.message : String(error)).replace(/^boat: /, "").slice(0, 200);
  const here = (id: string) => !working.has(id) && rmSync(owedFile(id), { force: true });
  /** Its machine up, so its work can be read; `BoatGone` when boat has it no more. */
  const wake = async (place: BoatPlace): Promise<void> => {
    const state = await boatCall(calls.fetch, calls.key, "GET", `/sandboxes/${place.machine}`).then(
      (read) => read.sandbox?.state as string,
      (error) => (error instanceof BoatError && error.status === 404 ? "gone" : Promise.reject(error)),
    );
    if (state === "gone" || state === "error" || state === "cancelled") throw new BoatGone("its machine is gone");
    await fleet.up(place.machine, basename(place.here));
  };
  /** One round: the work asked for, a dropped line tried again. Nothing is owed once it is here. */
  const round = (place: BoatPlace, wakes: boolean): Promise<void> => {
    const id = place.launchId;
    const run = (wakes && !work?.came?.(place) ? wake(place).then(() => bring(place)) : bring(place)).then(
      () => void here(id),
      (error) => {
        if (error instanceof BoatScriptError && owes(id)) writeFileSync(owedFile(id), String(failed(id) + 1));
        throw error;
      },
    );
    const held: Promise<void> = run
      .catch(() => {})
      .then(() => {
        // Another turn may run by now: that one says when it is over.
        if (bringing.get(id) !== held) return;
        bringing.delete(id);
        fleet.idle(place.machine);
      });
    bringing.set(id, held);
    return run;
  };
  const late = new Map<string, BoatPlace>();
  /** Those whose thread was told that their work is late: it is told when it came, too. */
  const told = new Set<string>();
  const stuckWhy = new Map<string, string>();
  const keptWords = (place: BoatPlace, error: unknown) => `What the agent did on boat is on this computer, but can't go into ${place.here}: ${why(error)}. The Inbox keeps it, and puts it there once it can.`;
  let tries = 0;
  let chasing = false;
  let closed = false;
  const lost = (id: string) => {
    late.delete(id);
    rmSync(owedFile(id), { force: true });
    options.say?.(id, `lost-${placeOf(id)?.machine}`, "The boat machine this agent worked on is gone, and what it did there since its work last came back is gone with it. With its next message it starts from your folder as it is now.");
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
            return void options.say?.(id, `stuck-${place.machine}`, `What the agent did on boat can't be brought here: ${stuckWhy.get(id) ?? "its machine can't give it"}. It stays on its machine, and the Inbox asks again after the agent's next turn.`);
          }
          try {
            await round(place, true);
            late.delete(id);
            if (told.delete(id)) options.say?.(id, `back-${Date.now()}`, "What the agent did on boat is here now.");
          } catch (error) {
            if (error instanceof BoatGone) return lost(id);
            if (again(error)) stuckWhy.set(id, why(error));
            if (stuck(id) || told.has(id)) return;
            told.add(id);
            options.say?.(id, `late-${Date.now()}`, error instanceof WorkKept ? keptWords(place, error) : "What the agent did on boat could not be brought here yet. The Inbox keeps trying.");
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
      const note = (await work?.send(place)) ?? null;
      here(place.launchId);
      return note;
    } catch (error) {
      if (!again(error) || !work?.sent?.(place)) throw error;
      options.say?.(place.launchId, `apart-${why(error).slice(0, 60)}`, error instanceof WorkKept ? keptWords(place, error) : `What the agent did on boat can't be brought here: ${why(error)}. It stays on its machine.`);
      return `Your folder and the person's could not be brought together (${why(error)}). What you change stays on this machine until that is solved. Tell the person.`;
    }
  };
  const seat = async (launch: BoatLaunch, had: BoatPlace | null): Promise<BoatSeat> => {
    const machine = await fleet.up(had?.machine ?? null, basename(launch.folder), (made) => {
      // Deleted meanwhile: a machine made in place of its lost one is no one's, and goes again (the fleet's `make`).
      if (had && !existsSync(fileOf(launch.id))) throw new Error("its thread was deleted");
      if (had && had.machine !== made && owes(launch.id)) {
        // What came before its machine went is here, only not in the folder.
        const file = work?.setAside?.(had);
        if (file) options.say?.(launch.id, `aside-${had.machine}`, `boat no longer has this agent's machine. What it did there can't go into ${had.here}; it is kept as a git pack at \`${file}\`.`);
        else lost(launch.id);
        rmSync(owedFile(launch.id), { force: true });
      }
      keep(launch, made);
    });
    const place = placeOf(launch.id)!;
    // An agent this Inbox lost hold of (it was killed) may still run there: one at a time writes the conversation.
    await endBoatProcesses(calls, machine);
    await boatMachine(machine, calls.key, calls.fetch).run(`mkdir -p '${place.there}'`);
    await meet(place);
    const inbox = tools ? await tools.ready(place, launch) : null;
    return {
      inbox,
      spawn: async (argv, env) => {
        const child = await boatChild(calls, machine, (on) => startBoatProcess(calls, machine, { argv, cwd: place.there, env }, on), place, 0, options.files);
        // One that ended with no turn (a start that failed) keeps its machine up for nothing.
        void child.exited.then(() => !working.has(launch.id) && !bringing.has(launch.id) && fleet.idle(machine));
        return child;
      },
    };
  };

  return {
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
      return meet(place);
    },
    turn(launchId, works) {
      const place = placeOf(launchId);
      if (!place) return;
      if (works) {
        if (!working.has(launchId)) {
          writeFileSync(owedFile(launchId), "");
          work?.began?.(place);
        }
        return void (working.add(launchId), bringing.delete(launchId), fleet.working(place.machine));
      }
      if (!working.delete(launchId)) return fleet.idle(place.machine);
      round(place, false).catch((error) => {
        options.log?.(`Inbox launch ${launchId}: its work did not come back: ${error instanceof Error ? error.message : String(error)}`);
        if (working.has(launchId) || placeOf(launchId) !== place) return;
        behind(place);
      });
    },
    catchUp(launchId) {
      const place = placeOf(launchId);
      if (place && owes(launchId) && !stuck(launchId) && !working.has(launchId) && !late.has(launchId) && !leftIn(options.launchDir(launchId))) behind(place);
    },
    close() {
      closed = true;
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
      return boatChild(calls, place.machine, async (on) => attachBoatProcess(calls, left!.ref, on), place, left!.ref.stdout, options.files);
    },
    machineOf: (launchId) => placeOf(launchId)?.machine ?? null,
    async remove(launchId) {
      const place = placeOf(launchId);
      tools?.ended(launchId);
      working.delete(launchId);
      if (place && owes(launchId)) {
        // What it did stays, as with an agent here: its machine goes only once that is on this computer.
        const back = (bringing.get(launchId) ?? Promise.resolve()).then(() => (owes(launchId) ? round(place, !place.gone && !stuck(launchId)) : undefined));
        const tooLong = Bun.sleep(15_000).then(() => Promise.reject(new Error("what its agent did is not here yet")));
        tooLong.catch(() => {});
        try {
          await Promise.race([back, tooLong]);
          if (place.gone) options.tell?.(place, "in", `What the agent did on boat is in ${place.here} now.`);
        } catch (error) {
          if (error instanceof WorkKept) {
            options.tell?.(place, "kept", keptWords(place, error));
            if (!place.gone) {
              await fleet.remove(place.machine);
              const gone: BoatPlace = { ...place, gone: true };
              writeAgentFileAtomic(fileOf(launchId), JSON.stringify(gone), 0o600);
              places.set(launchId, gone);
            }
            // Its folder's drive may come back. One that never does: the person was told, and had a month.
            if (Date.now() - Date.parse(work?.came?.(place) ?? "") < KEPT_MS) throw error;
          } else if (error instanceof BoatGone) options.tell?.(place, "lost", "boat no longer has this agent's machine, and what it did there since its work last came back is gone with it.");
          else {
            if (stuck(launchId)) options.tell?.(place, "stuck", `What this agent did on boat can't be brought here: ${why(error)}. Its machine is kept, asleep, on your boat account (${place.machine}). Delete it there if you don't need it.`);
            throw error;
          }
        }
      } else if (place && existsSync(place.here)) {
        // Nothing is owed: asked once, for what a job it left running did since; its machine isn't woken for that.
        await Promise.race([(bringing.get(launchId) ?? Promise.resolve()).then(() => work?.bring(place)).catch(() => {}), Bun.sleep(15_000)]);
      }
      late.delete(launchId);
      told.delete(launchId);
      stuckWhy.delete(launchId);
      places.delete(launchId);
      if (place) await work?.ended?.(place).catch(() => {});
      if (place && !place.gone) await fleet.remove(place.machine);
    },
  };
}

/** `from` as `to` in JSON text: the folder itself or a path in it, never another folder whose name goes on. */
function folderSwap(from: string, to: string): (text: string) => string {
  const inJson = (path: string) => JSON.stringify(path).slice(1, -1);
  const found = new RegExp(`${inJson(from).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`, "g");
  return (text) => text.replace(found, () => inJson(to));
}

/** How long the work of a turn that did not come back waits before it is asked for again. */
const LATE_MS = [10_000, 30_000, 60_000, 300_000];
/** Failures of one turn's work that are its machine's own, after which it is left to sleep. */
const STUCK = 3;
/** How long work waits here for a folder that is not there, once its agent is deleted. */
const KEPT_MS = 30 * 24 * 60 * 60_000;
/** boat has the machine no more: what was on it can't come. */
class BoatGone extends Error {}

/** There while a turn of the launch has work that is not here yet. */
export const BOAT_OWED = "boat-owed";
const LEFT_FILE = "boat-process.json";
/** What `LaunchChild.keep` wrote for a launch. */
export function leftIn(dir: string): { ref: BoatProcessRef; state: unknown } | null {
  try {
    const file = join(dir, LEFT_FILE);
    return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as { ref: BoatProcessRef; state: unknown }) : null;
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
  };
}

/** A process on boat with the parts of a local child a launch host uses. */
async function boatChild(calls: BoatCalls, machine: string, begin: (on: BoatProcessEvents) => Promise<BoatProcess>, folder: BoatPlace, from: number, files?: BoatFiles): Promise<LaunchChild> {
  const toHere = folderSwap(folder.there, folder.here);
  const toThere = folderSwap(folder.here, folder.there);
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
    kill: () => (asleep ? ended(143) : void process.stop().catch(() => {})),
    keep(lines, state) {
      const file = join(folder.dir, LEFT_FILE);
      ends = ends.slice(Math.max(0, lines - first));
      first = Math.max(first, lines);
      if (state === null) return rmSync(file, { force: true });
      writeAgentFileAtomic(file, JSON.stringify({ ref: { ...process.ref, stdout: ends[0] }, state }), 0o600);
    },
    detach: () => process.detach(),
  };
}
