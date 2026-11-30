/**
 * "Nudge on its own" (owner-approved 2026-11-30, design M1's switch, at the foot of Fallen behind): the switch and the
 * clock that nudges by itself. Bun only, as Fallen behind is.
 *
 * The switch is config.json `inboxBehindNudge` (`true`, else off), written by `POST /api/inbox/settings
 * { behind_nudge: { on } }` and read on every request. It is one of the one set of switches across linked computers
 * (inbox-capability-set.ts): a flip on one computer turns it on every linked one, and each computer nudges only its own
 * threads (its rule runs where the thread lives). It is drawn in the dialog and as a Settings → Capabilities row
 * (packages/inbox/behind/BehindSettingsRow.tsx); never an agent's capability command.
 *
 * Turning it on (here, or taken from a linked computer) nudges at once what Nudge all would press now. From then on a
 * clock checks every 30 minutes, as Routines' clock follows its switch (inbox-scheduled.ts `sync`): a timer only while
 * the switch is on, unref'd, one check when it starts. Each check is `autoNudge` in inbox-behind.ts, the same `nudge`
 * a press goes through, with the schedule (`behindAutoDue`): the nudges already sent are the record, so a restart sends
 * nothing twice and a computer that slept sends each thread at most the one nudge that is due. A session that ended is
 * never nudged or started again by it. Under a test or the test sandbox no clock runs unless the caller gives one.
 */
import { BEHIND_AUTO_KEY_PREFIX } from "@plannotator/shared/inbox/behind";
import { InboxError } from "@plannotator/shared/inbox/schema";

/** How often the clock checks while the switch is on. */
export const BEHIND_AUTO_TICK_MS = 30 * 60_000;

export interface BehindAutoTimers {
  set: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
}

/** The real clock: an interval that never keeps the process up by itself. */
export const BEHIND_AUTO_REAL_TIMERS: BehindAutoTimers = {
  set: (run, ms) => {
    const handle = setInterval(run, ms);
    (handle as { unref?: () => void }).unref?.();
    return handle;
  },
  clear: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
};

export function createBehindAuto(deps: {
  /** config.json `inboxBehindNudge` (or a test's own value). */
  saved: () => boolean | undefined;
  save: (on: boolean) => void;
  /** One pass through Fallen behind's nudge (inbox-behind.ts `autoNudge`): `all` when the switch just turned on. */
  nudge: (all: boolean, key: string) => unknown;
  /**
   * Code review only here (inbox-review-only.ts `on`, what hides the Settings row and the pill): nothing is nudged on
   * its own meanwhile, even with the switch on (a linked computer may have flipped it), since nothing here shows it.
   */
  paused?: () => boolean;
  /** No clock (null) under a test or the test sandbox, unless the test gives one. */
  timers: BehindAutoTimers | null;
  everyMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}) {
  const on = () => deps.saved() === true;
  const now = deps.now ?? Date.now;
  let timer: unknown = null;
  let seq = 0;
  const run = (all: boolean): void => {
    if (!on() || deps.paused?.() === true) return;
    try {
      deps.nudge(all, `${BEHIND_AUTO_KEY_PREFIX}${all ? "on" : "tick"}-${now().toString(36)}-${++seq}`);
    } catch (error) {
      deps.log?.(`Inbox Fallen behind: nudging on its own failed (${error instanceof InboxError ? error.code : error instanceof Error ? error.name : "error"})`);
    }
  };
  /** The clock follows the switch: one check now and one every 30 minutes while it is on, no timer while it is off. */
  const sync = (): void => {
    if (on() && timer === null && deps.timers) {
      run(false);
      timer = deps.timers.set(() => run(false), deps.everyMs ?? BEHIND_AUTO_TICK_MS);
    } else if (!on() && timer !== null) {
      deps.timers?.clear(timer);
      timer = null;
    }
  };
  const parse = (input: unknown): boolean => {
    if (!input || typeof input !== "object" || Array.isArray(input) || typeof (input as { on?: unknown }).on !== "boolean" || Object.keys(input).some((key) => key !== "on")) {
      throw new InboxError("validation_error", "behind_nudge: { on: boolean }.", { field: "behind_nudge" });
    }
    return (input as { on: boolean }).on;
  };
  const wire = (): { behind_nudge: { on: boolean } } => ({ behind_nudge: { on: on() } });
  return {
    on,
    wire,
    sync,
    check(body: { behind_nudge?: unknown }): void {
      if (body.behind_nudge !== undefined) parse(body.behind_nudge);
    },
    /** The settings save: written, read back (a failed save throws and changes nothing), and the clock follows. */
    answer(body: { behind_nudge?: unknown }): ReturnType<typeof wire> {
      if (body.behind_nudge === undefined) return wire();
      const next = parse(body.behind_nudge);
      const was = on();
      deps.save(next);
      if ((deps.saved() === true) !== next) throw new InboxError("config_not_saved", "config.json could not be saved; nothing changed. A config.json that is not valid JSON is never written over: fix or remove it.");
      if (!was && on()) run(true);
      if (was !== on()) {
        // Turned on: Nudge all's pass has just gone, so the clock's first check finds nothing new due.
        sync();
      }
      return wire();
    },
    stop(): void {
      if (timer !== null) deps.timers?.clear(timer);
      timer = null;
    },
  };
}

export type InboxBehindAuto = ReturnType<typeof createBehindAuto>;
