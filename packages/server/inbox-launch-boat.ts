/**
 * Launched agents whose process runs on a boat machine (the bar, the owner 2026-12-15: an ordinary thread, the boat
 * icon the only difference). The launch host starts its agent through `spawn` and gets a child like any other, so its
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
import { existsSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { writeAgentFileAtomic } from "./agent-files";
import type { BoatFleet } from "./inbox-boat-fleet";
import { boatMachine } from "./inbox-boat-machine";
import { startBoatProcess, type BoatCalls, type BoatProcess } from "./inbox-boat-process";
import type { LaunchChild } from "./inbox-launch-host";

const HOME = "/home/user";

export interface LaunchBoat {
  /** Runs `argv` for a launch on its machine (made, or woken), in the folder that stands for the launch's own there. */
  spawn(launch: { id: string; folder: string }, argv: readonly string[], env?: Record<string, string>): Promise<LaunchChild>;
  /** Whether the launch's agent works now: its machine stays up for that long, and may sleep after. */
  turn(launchId: string, working: boolean): void;
  remove(launchId: string): Promise<void>;
}

export function createLaunchBoat(options: { calls: BoatCalls; fleet: BoatFleet; launchDir: (id: string) => string; home?: (machine: string) => string }): LaunchBoat {
  const { calls, fleet } = options;
  const fileOf = (id: string) => join(options.launchDir(id), "boat.json");
  const machineOf = (id: string): string | null => {
    try {
      return existsSync(fileOf(id)) ? (JSON.parse(readFileSync(fileOf(id), "utf8")) as { machine: string }).machine : null;
    } catch {
      return null;
    }
  };
  return {
    async spawn(launch, argv, env) {
      const had = machineOf(launch.id);
      const machine = await fleet.up(had, basename(launch.folder));
      if (machine !== had) writeAgentFileAtomic(fileOf(launch.id), JSON.stringify({ machine }), 0o600);
      const folder = `${options.home?.(machine) ?? HOME}/${basename(launch.folder).replace(/[^A-Za-z0-9._-]/g, "-") || "work"}`;
      // An agent this Inbox lost hold of (it was killed) may still run there: one at a time writes the conversation.
      await boatMachine(machine, calls.key, calls.fetch).run(`mkdir -p '${folder}'; for d in "$HOME"/.plannotator/proc/*/; do [ -f "$d/reader" ] && kill "$(cat "$d/reader")" 2>/dev/null; done; rm -rf "$HOME/.plannotator/proc"; true`);
      return boatChild(calls, machine, { argv, cwd: folder, env }, { here: launch.folder, there: folder });
    },
    turn(launchId, working) {
      const machine = machineOf(launchId);
      if (machine) fleet[working ? "working" : "idle"](machine);
    },
    async remove(launchId) {
      const machine = machineOf(launchId);
      if (machine) await fleet.remove(machine);
    },
  };
}

/** `from` as `to` in JSON text: the folder itself or a path in it, never another folder whose name goes on. */
function folderSwap(from: string, to: string): (text: string) => string {
  const inJson = (path: string) => JSON.stringify(path).slice(1, -1);
  const found = new RegExp(`${inJson(from).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`, "g");
  return (text) => text.replace(found, () => inJson(to));
}

/** A process on boat with the parts of a local child a launch host uses. */
async function boatChild(calls: BoatCalls, machine: string, command: Parameters<typeof startBoatProcess>[2], folder: { here: string; there: string }): Promise<LaunchChild> {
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
  const process: BoatProcess = await startBoatProcess(calls, machine, command, {
    stdout(text) {
      const end = text.lastIndexOf("\n") + 1;
      if (end === 0) return void (rest += text);
      out.add(toHere(rest + text.slice(0, end)));
      rest = text.slice(end);
    },
    stderr: err.add,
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
      write: (text) => process.write(toThere(text)),
      end: () => (asleep ? ended(0) : process.end()),
    },
    stdout: out.stream,
    stderr: err.stream,
    exited,
    slept,
    kill: () => (asleep ? ended(143) : void process.stop().catch(() => {})),
  };
}
