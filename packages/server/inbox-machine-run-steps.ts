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

/** The most launches and files one linked machine (or one window) watches at once: every file card on screen is one, and all go in one GET's query. */
export const STEP_WATCH_MAX = 200;
/** A launch, the thread of an agent the Inbox did not start (inbox-outside-steps.ts), or an open file (inbox-file-live.ts); an older machine skips the last two. */
const LAUNCH_ID = /^(?:lch|msg|att)_[0-9A-HJKMNP-TV-Z]{26}$/;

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
  const byDevice = new Map<string, { at: number; launches: Set<string> }>();
  const streams = new Map<string, Set<(launches: readonly string[]) => void>>();
  return {
    /**
     * That machine's whole set, replacing the last (empty: it watches none), unless one it said later is here already
     * (`at`). Its streams send each launch's whole steps at once.
     */
    set(deviceId: string, launches: readonly string[], at: number): void {
      if (at < (byDevice.get(deviceId)?.at ?? 0)) return;
      byDevice.set(deviceId, { at, launches: new Set(launches) });
      for (const listener of streams.get(deviceId) ?? []) listener(launches);
    },
    /**
     * That machine's stream: told the set held now, and each one as it is taken. It sends those launches' whole steps,
     * so none is lost between the window's read and the set, nor while one stream takes another's place.
     */
    onSet(deviceId: string, listener: (launches: readonly string[]) => void): () => void {
      const listeners = streams.get(deviceId) ?? new Set();
      streams.set(deviceId, listeners.add(listener));
      listener([...(byDevice.get(deviceId)?.launches ?? [])]);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && streams.get(deviceId) === listeners) streams.delete(deviceId);
      };
    },
    /** The device was removed (unlinked, or linked anew under another). */
    forget(deviceId: string): void {
      byDevice.delete(deviceId);
    },
    /** Every id a linked machine with its stream open here shows. */
    all(): string[] {
      return [...streams.keys()].flatMap((deviceId) => [...(byDevice.get(deviceId)?.launches ?? [])]);
    },
    wants(deviceId: string, launchId: string): boolean {
      return byDevice.get(deviceId)?.launches.has(launchId) === true;
    },
  };
}
export type StepWatches = ReturnType<typeof createStepWatches>;

export interface MachineRunStepsContext {
  /** Whether that machine can be told now: online, and its list says the mark. */
  ready(machine: string): boolean;
  /** Tell it the whole set (its door's `launch/steps-watch`), said `at`: it keeps the newest. Resolves true once it took it. */
  tell(machine: string, launches: readonly string[], at: number): Promise<boolean>;
  /** This Inbox's own id: what a window shows of its own threads is told to no machine (`own`). */
  self?: string;
  /** What the windows show of this Inbox's own threads may have changed. */
  ownChanged?(): void;
  /** Files of this Inbox's own that a window shows from now. */
  ownFiles?(ids: readonly string[]): void;
  /** Whether that window is open (inbox-windows.ts): only then does what it shows count. */
  open(windowId: string): boolean;
  now?: () => number;
}

/** How long the set of a window that is not open is kept: it may be opening, or a late report must not outlive it. */
const CLOSED_KEPT_MS = 60_000;

/**
 * This Inbox's side: which linked machines' launches its windows show, told to each machine as the set changes. Reports
 * and tells may arrive in any order: each says when it was said (`at`), and the newest wins.
 */
export function createMachineRunSteps(context: MachineRunStepsContext) {
  const now = context.now ?? Date.now;
  /** Per window, what it said last and when (`at`, its own stamp; `heard`, this Inbox's clock). */
  const byWindow = new Map<string, { at: number; heard: number; watch: readonly { machine: string; launch_id: string }[] }>();
  /** Per machine, the set it was told last ("" for none); null: it may not hold it, so it is told again. */
  const told = new Map<string, string | null>();
  let said = 0;

  /** What the open windows show. */
  const shown = () => [...byWindow].flatMap(([id, { watch }]) => (context.open(id) ? watch : []));

  const sync = (): void => {
    context.ownChanged?.();
    const watch = shown().filter((w) => w.machine !== context.self);
    for (const machine of new Set([...told.keys(), ...watch.map((w) => w.machine)])) {
      if (!context.ready(machine)) continue;
      const launches = [...new Set(watch.filter((w) => w.machine === machine).map((w) => w.launch_id))].sort().slice(0, STEP_WATCH_MAX);
      const key = launches.join(",");
      if (told.get(machine) === key) continue;
      told.set(machine, key);
      said = Math.max(said + 1, now());
      // Refused or not answered: told again with the next change, or when the line comes back (`online`).
      void context
        .tell(machine, launches, said)
        .catch(() => false)
        .then((ok) => void (!ok && told.get(machine) === key && told.set(machine, null)));
    }
  };

  return {
    /** A window's whole set, replacing its last (empty: it shows none), unless one it said later is here already. */
    window(windowId: string, watch: readonly { machine: string; launch_id: string }[], at: number): void {
      if (at <= (byWindow.get(windowId)?.at ?? 0)) return;
      const had = new Set(byWindow.get(windowId)?.watch.map((w) => `${w.machine}/${w.launch_id}`));
      byWindow.set(windowId, { at, heard: now(), watch });
      // Another window may show a file already: where it stands is said again for this one.
      const files = watch.filter((w) => w.launch_id.startsWith("att_") && !had.has(`${w.machine}/${w.launch_id}`));
      for (const { machine } of files) if (machine !== context.self) told.set(machine, null);
      sync();
      context.ownFiles?.(files.flatMap((w) => (w.machine === context.self ? [w.launch_id] : [])));
    },
    /** A window opened or closed (its `gone`, or its stream lost): what it shows counts from now, or no longer. */
    windowsChanged(): void {
      for (const [id, { heard }] of byWindow) if (!context.open(id) && now() - heard > CLOSED_KEPT_MS) byWindow.delete(id);
      sync();
    },
    /** The threads of this Inbox's own that the open windows show (agents it did not start, inbox-outside-steps.ts). */
    own(): string[] {
      return shown().flatMap((w) => (w.machine === context.self ? [w.launch_id] : []));
    },
    /** The line to it came up with the mark: told its whole set again (none included: it may hold an earlier run's). */
    online(machine: string): void {
      told.set(machine, null);
      sync();
    },
    /** Whether a window here shows this launch of that machine: only then does its frame go to the windows. */
    watching(machine: string, launchId: string): boolean {
      return shown().some((w) => w.machine === machine && w.launch_id === launchId);
    },
    /** The machine was unlinked. */
    forget(machine: string): void {
      told.delete(machine);
    },
  };
}
export type MachineRunSteps = ReturnType<typeof createMachineRunSteps>;
