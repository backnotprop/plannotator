/**
 * A linked machine's rolling lines (docs/agent-guides/inbox-launch.md, "The rolling lines"; mark `run-steps`). A
 * launched agent's steps are kept in memory on the machine that runs it (inbox-run-steps.ts) and sent to that
 * machine's own windows. A window here showing a thread whose agent runs on a linked machine gets the same lines:
 *  - the snapshot through the forward (`GET launch/:id/steps` on that machine's door, machine only);
 *  - the live frames on the one stream this Inbox already holds to that machine, but only for the launches some
 *    window here has open. Each window says which (`POST /api/inbox/machines/steps-watch`); this Inbox tells each
 *    machine the union (`GET launch/steps-watch?launches=`, a read that sets what its stream carries, kept in memory
 *    there, so nothing lands in its door's command log), and again whenever the line comes back. Nothing is asked for
 *    a thread no window has open, nothing is polled, and an older machine (no mark) is asked nothing.
 *
 * Both halves live here: `createStepWatches` is the owning machine's (which launches each linked machine wants),
 * `createMachineRunSteps` this Inbox's (which launches its windows want, per machine).
 */

/** The most launches one linked machine (or one window) watches at once: a window shows one or two threads. */
export const STEP_WATCH_MAX = 32;
const LAUNCH_ID = /^lch_[0-9A-HJKMNP-TV-Z]{26}$/;

/** The launch ids in a list (a query's comma list or a body's array): valid ones only, each once, at most the cap. */
export function stepWatchLaunches(value: unknown): string[] {
  const items = typeof value === "string" ? value.split(",") : Array.isArray(value) ? value : [];
  const out = new Set<string>();
  for (const item of items) {
    if (typeof item === "string" && LAUNCH_ID.test(item)) out.add(item);
    if (out.size >= STEP_WATCH_MAX) break;
  }
  return [...out];
}

/** The owning machine's side: per linked machine's device, the launches its windows show. In memory only. */
export function createStepWatches() {
  const byDevice = new Map<string, Set<string>>();
  return {
    /** That machine's whole set, replacing the last (empty: it watches none). */
    set(deviceId: string, launches: readonly string[]): void {
      if (launches.length === 0) byDevice.delete(deviceId);
      else byDevice.set(deviceId, new Set(launches));
    },
    wants(deviceId: string, launchId: string): boolean {
      return byDevice.get(deviceId)?.has(launchId) === true;
    },
    forget(deviceId: string): void {
      byDevice.delete(deviceId);
    },
  };
}
export type StepWatches = ReturnType<typeof createStepWatches>;

export interface MachineRunStepsContext {
  /** Whether that machine can be told now: online, and its list says the mark. */
  ready(machine: string): boolean;
  /** Tell it the whole set (its door's `launch/steps-watch`). Resolves true once it took it. */
  tell(machine: string, launches: readonly string[]): Promise<boolean>;
}

/** This Inbox's side: which linked machines' launches its windows show, told to each machine as the set changes. */
export function createMachineRunSteps(context: MachineRunStepsContext) {
  /** Per window, per machine, its launches. */
  const byWindow = new Map<string, Map<string, Set<string>>>();
  /** Per machine, the set it last took ("" for none); absent: not told on this line (it must be told, even of none). */
  const told = new Map<string, string>();
  /** Per machine, a tell on its way: another change waits for it, then tells the newest set. */
  const telling = new Map<string, Promise<void>>();

  const union = (machine: string): string[] => {
    const all = new Set<string>();
    for (const machines of byWindow.values()) for (const launch of machines.get(machine) ?? []) all.add(launch);
    return [...all].sort().slice(0, STEP_WATCH_MAX);
  };

  const sync = (machine: string): void => {
    if (telling.has(machine)) return;
    const run = (async () => {
      // Each pass tells the newest set; a change during a tell makes one more pass.
      for (;;) {
        if (!context.ready(machine)) return;
        const launches = union(machine);
        const key = launches.join(",");
        if (told.get(machine) === key) return;
        const ok = await context.tell(machine, launches).catch(() => false);
        // Refused or not answered: told again when the line comes back (`online`).
        if (!ok) return void told.delete(machine);
        told.set(machine, key);
      }
    })().finally(() => telling.delete(machine));
    telling.set(machine, run);
  };

  const machinesOf = (machines: Map<string, Set<string>> | undefined) => [...(machines?.keys() ?? [])];

  return {
    /** A window's whole set (`[{ machine, launch_id }]`), replacing its last; empty: it shows none. */
    window(windowId: string, watch: readonly { machine: string; launch_id: string }[]): void {
      const before = machinesOf(byWindow.get(windowId));
      const next = new Map<string, Set<string>>();
      for (const { machine, launch_id } of watch) {
        const launches = next.get(machine) ?? new Set<string>();
        if (launches.size < STEP_WATCH_MAX) launches.add(launch_id);
        next.set(machine, launches);
      }
      if (next.size === 0) byWindow.delete(windowId);
      else byWindow.set(windowId, next);
      for (const machine of new Set([...before, ...next.keys()])) sync(machine);
    },
    /** The window closed (its `gone`): its launches go. */
    leave(windowId: string): void {
      const before = machinesOf(byWindow.get(windowId));
      if (!byWindow.delete(windowId)) return;
      for (const machine of before) sync(machine);
    },
    /** No window is open any more (the last closed, or a browser that went at once): every set goes. */
    clear(): void {
      const machines = new Set([...byWindow.values()].flatMap(machinesOf));
      byWindow.clear();
      for (const machine of machines) sync(machine);
    },
    /** The line to it came up with the mark: told its whole set again (none included: it may hold an earlier run's). */
    online(machine: string): void {
      told.delete(machine);
      sync(machine);
    },
    /** The line went (or the mark): what it holds is unknown until it is told again. */
    away(machine: string): void {
      told.delete(machine);
    },
    /** Whether a window here shows this launch of that machine: only then does its frame go to the windows. */
    watching(machine: string, launchId: string): boolean {
      for (const machines of byWindow.values()) if (machines.get(machine)?.has(launchId)) return true;
      return false;
    },
    /** The machine was unlinked. */
    forget(machine: string): void {
      told.delete(machine);
      for (const machines of byWindow.values()) machines.delete(machine);
    },
  };
}
export type MachineRunSteps = ReturnType<typeof createMachineRunSteps>;
