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
  const streams = new Map<string, Set<(launches: readonly string[]) => void>>();
  return {
    /**
     * That machine's whole set, replacing the last (empty: it watches none). Its streams hear it at once and send each
     * launch's whole steps: a step that came after the window's read and before this would otherwise never arrive.
     */
    set(deviceId: string, launches: readonly string[]): void {
      if (launches.length === 0) byDevice.delete(deviceId);
      else byDevice.set(deviceId, new Set(launches));
      for (const listener of streams.get(deviceId) ?? []) listener(launches);
    },
    /** That machine's stream: told each set as it is taken. */
    onSet(deviceId: string, listener: (launches: readonly string[]) => void): () => void {
      const listeners = streams.get(deviceId) ?? new Set();
      streams.set(deviceId, listeners.add(listener));
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && streams.get(deviceId) === listeners) streams.delete(deviceId);
      };
    },
    /** The device was removed (unlinked, or linked anew under another): it can never send an empty set. */
    forget(deviceId: string): void {
      byDevice.delete(deviceId);
    },
    wants(deviceId: string, launchId: string): boolean {
      return byDevice.get(deviceId)?.has(launchId) === true;
    },
  };
}
export type StepWatches = ReturnType<typeof createStepWatches>;

export interface MachineRunStepsContext {
  /** Whether that machine can be told now: online, and its list says the mark. */
  ready(machine: string): boolean;
  /** Tell it the whole set (its door's `launch/steps-watch`). Resolves true once it took it. */
  tell(machine: string, launches: readonly string[]): Promise<boolean>;
  now?: () => number;
}

/** How long a closed window's last stamp is kept: a report it sent before it closed can still arrive. */
const DEPARTED_KEPT_MS = 60_000;

/** This Inbox's side: which linked machines' launches its windows show, told to each machine as the set changes. */
export function createMachineRunSteps(context: MachineRunStepsContext) {
  /** Per window, per machine, its launches. */
  const byWindow = new Map<string, Map<string, Set<string>>>();
  /** Per window, the stamp (`at`) of the newest thing it said: an older one that arrives later changes nothing. */
  const heard = new Map<string, number>();
  /** The windows that closed, and when. */
  const departed = new Map<string, number>();
  const now = context.now ?? Date.now;
  /**
   * Per machine, the line to it now and the set it last took on it ("" for none; null: not told on this line, so it must
   * be told, even of none). A new line is a new object: what an older line's tell answers says nothing of this one.
   */
  const lines = new Map<string, { told: string | null }>();
  /** The machines with a tell on its way: any change waits for it, then the newest set is told. */
  const telling = new Set<string>();

  const union = (machine: string): string[] => {
    const all = new Set<string>();
    for (const machines of byWindow.values()) for (const launch of machines.get(machine) ?? []) all.add(launch);
    return [...all].sort().slice(0, STEP_WATCH_MAX);
  };

  const sync = async (machine: string): Promise<void> => {
    if (telling.has(machine)) return;
    telling.add(machine);
    try {
      // Each pass tells the newest set; a change, or a new line, during a tell makes one more pass.
      while (context.ready(machine)) {
        const line = lines.get(machine) ?? { told: null };
        lines.set(machine, line);
        const launches = union(machine);
        const key = launches.join(",");
        if (line.told === key) return;
        const ok = await context.tell(machine, launches).catch(() => false);
        if (lines.get(machine) !== line) continue;
        line.told = ok ? key : null;
        // Refused or not answered, and nothing changed since: told again when the line comes back (`online`).
        if (!ok && union(machine).join(",") === key) return;
      }
    } finally {
      telling.delete(machine);
    }
  };

  const machinesOf = (machines: Map<string, Set<string>> | undefined) => [...(machines?.keys() ?? [])];

  const depart = (windowId: string): void => {
    for (const [id, at] of departed) {
      if (now() - at < DEPARTED_KEPT_MS) continue;
      departed.delete(id);
      heard.delete(id);
    }
    departed.set(windowId, now());
  };

  return {
    /**
     * A window's whole set (`[{ machine, launch_id }]`), replacing its last; empty: it shows none. `at`: the window's
     * stamp; a report older than what the window said last (a newer set, its `gone`) changes nothing.
     */
    window(windowId: string, watch: readonly { machine: string; launch_id: string }[], at: number): void {
      if (at <= (heard.get(windowId) ?? -Infinity)) return;
      heard.set(windowId, at);
      departed.delete(windowId);
      const before = machinesOf(byWindow.get(windowId));
      const next = new Map<string, Set<string>>();
      for (const { machine, launch_id } of watch) {
        const launches = next.get(machine) ?? new Set<string>();
        if (launches.size < STEP_WATCH_MAX) launches.add(launch_id);
        next.set(machine, launches);
      }
      if (next.size === 0) byWindow.delete(windowId);
      else byWindow.set(windowId, next);
      for (const machine of new Set([...before, ...next.keys()])) void sync(machine);
    },
    /** The window closed (its `gone`, stamped `at`): its launches go, unless it has said something since (it came back). */
    leave(windowId: string, at?: number): void {
      const last = heard.get(windowId) ?? -Infinity;
      if (at !== undefined && at < last) return;
      heard.set(windowId, Math.max(last, at ?? -Infinity));
      depart(windowId);
      const before = machinesOf(byWindow.get(windowId));
      if (!byWindow.delete(windowId)) return;
      for (const machine of before) void sync(machine);
    },
    /** No window is open any more (the last closed, or a browser that went at once): every set goes. */
    clear(): void {
      const machines = new Set([...byWindow.values()].flatMap(machinesOf));
      byWindow.clear();
      for (const windowId of heard.keys()) if (!departed.has(windowId)) departed.set(windowId, now());
      for (const machine of machines) void sync(machine);
    },
    /** The line to it came up with the mark: told its whole set again (none included: it may hold an earlier run's). */
    online(machine: string): void {
      lines.set(machine, { told: null });
      void sync(machine);
    },
    /** The line went (or the mark): what it holds is unknown until it is told again. */
    away(machine: string): void {
      lines.delete(machine);
    },
    /** Whether a window here shows this launch of that machine: only then does its frame go to the windows. */
    watching(machine: string, launchId: string): boolean {
      for (const machines of byWindow.values()) if (machines.get(machine)?.has(launchId)) return true;
      return false;
    },
    /** The machine was unlinked. */
    forget(machine: string): void {
      lines.delete(machine);
      for (const machines of byWindow.values()) machines.delete(machine);
    },
  };
}
export type MachineRunSteps = ReturnType<typeof createMachineRunSteps>;
