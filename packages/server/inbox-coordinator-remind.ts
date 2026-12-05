/**
 * `remind`, `reminders`, `forget` and `wait` (WORDS-DRAFT v2 rows 12-15), the coordinator's ways to be woken, through
 * the commands' route (inbox-coordinator-agent.ts, after its guards). Bun only (the Inbox).
 *
 * - `remind`: one of `in` (a duration), `at` (a time), `thread` + `on` (an event there), `thread` + `quiet` (nothing
 *   there for that long); `note` says why. At most `COORDINATOR_REMINDERS_MAX` (20) set; the soonest 5 minutes ahead; an
 *   event reminder fires once. Kept in the record, so it survives a restart; the watch fires it
 *   (inbox-coordinator-watch.ts), never while the chat's agent is not live.
 * - `reminders` lists them; `forget` takes one away, or all.
 * - `wait`: holds the request until an event in its threads (one thread and some events, or any), or its timeout (30m
 *   when none is given, 1m at the soonest, 2h at most); all of a coordinator's waits and reminders return at most once
 *   a minute. Ended for good (no longer a coordinator, the switch off, its chat's run stopped or its session ended):
 *   `coordinator_ended`; pushed out by newer waits (more than `COORDINATOR_WAITS_MAX` open): `wait_replaced`. The
 *   command exits 3 on both. The Inbox shutting down (an update, a restart): `wait_interrupted`, exit 4, and a watch
 *   loop runs it again.
 * `released` is refused: the Inbox keeps no release fact. `quiet` is for `remind --quiet` only. `--at` with a date
 * only is local midnight, as a date and time without a zone is local.
 */
import { COORDINATOR_EVENTS, type CoordinatorEvent, type InboxCoordinator, type InboxCoordinatorReminder } from "@plannotator/shared/inbox/coordinator-types";
import { isLiveEntry } from "@plannotator/shared/inbox/coordinator";
import { ageWords } from "@plannotator/shared/inbox/coordinator-view";
import { coordinatorDuration, coordinatorDurationWords, coordinatorIsoSeconds, coordinatorLocalTime, quoted } from "@plannotator/shared/inbox/coordinator-watch-words";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { COORDINATOR_REMINDERS_MAX, type InboxCoordinatorStore } from "./inbox-coordinators";
import { COORDINATOR_WAITS_MAX, type CoordinatorWatch } from "./inbox-coordinator-watch";

export const COORDINATOR_REMIND_VERBS = ["remind", "reminders", "forget", "wait"] as const;
export type CoordinatorRemindVerb = (typeof COORDINATOR_REMIND_VERBS)[number];
export const isCoordinatorRemindVerb = (verb: string): verb is CoordinatorRemindVerb => (COORDINATOR_REMIND_VERBS as readonly string[]).includes(verb);

export const COORDINATOR_REMIND_SOONEST_MS = 5 * 60_000;
export const COORDINATOR_WAIT_DEFAULT_MS = 30 * 60_000;
export const COORDINATOR_WAIT_SOONEST_MS = 60_000;
export const COORDINATOR_WAIT_LONGEST_MS = 2 * 60 * 60_000;

export interface CoordinatorRemindAsk {
  verb: CoordinatorRemindVerb;
  thread?: string;
  in?: string;
  at?: string;
  on?: string;
  quiet?: string;
  note?: string;
  reminder?: string;
  all?: boolean;
  any?: boolean;
  timeout?: string;
}

const bad = (field: string, words: string) => new InboxError("validation_error", `${field}: ${words}`, { field });

/** The events in `on`, comma-separated; `released` and `quiet` refused. */
function eventsOf(on: string): CoordinatorEvent[] {
  const events = on.split(",").map((e) => e.trim()).filter(Boolean);
  if (events.length === 0) throw bad("on", `one or more of ${COORDINATOR_EVENTS.filter((e) => e !== "released" && e !== "quiet").join(", ")}.`);
  for (const e of events) {
    if (e === "released") throw bad("on", "released: this Inbox does not know releases yet; use pr_merged.");
    if (e === "quiet") throw bad("on", "quiet: use remind --thread <t> --quiet <dur>.");
    if (!(COORDINATOR_EVENTS as readonly string[]).includes(e)) throw bad("on", `${e} is not an event: ${COORDINATOR_EVENTS.join(", ")}.`);
  }
  return events as CoordinatorEvent[];
}

const whenOf = (r: InboxCoordinatorReminder, now: number) =>
  r.kind === "at" ? `${coordinatorLocalTime(r.at ?? "")} (in ${ageWords(Date.parse(r.at ?? "") - now)})` : r.kind === "quiet" ? `${r.thread_id} quiet ${coordinatorDurationWords(r.quiet_ms ?? 0)}` : `${r.thread_id} ${r.on}`;

export function createCoordinatorRemind(deps: { coordinators: InboxCoordinatorStore; watch: () => CoordinatorWatch | null; now: () => number }) {
  const ownThread = (c: InboxCoordinator, threadId: string) => {
    if (!c.managed.some((m) => m.thread_id === threadId && isLiveEntry(m))) throw new InboxError("thread_not_managed", `${threadId} is not on your list of threads. Your threads: plannotator inbox coordinator list.`);
  };
  const duration = (field: string, text: string, least: number) => {
    const ms = coordinatorDuration(text);
    if (ms === null) throw bad(field, "a duration such as 90s, 45m, 3h or 2d.");
    if (ms < least) throw bad(field, `at the soonest ${coordinatorDurationWords(least)}.`);
    return ms;
  };

  /** `signal`: the request; a `wait` whose caller went away is dropped. */
  return async (ask: CoordinatorRemindAsk, c: InboxCoordinator, signal?: AbortSignal): Promise<{ text: string; json: unknown }> => {
    const now = deps.now();
    if (ask.verb === "reminders") {
      const json = (c.reminders ?? []).map((r) => ({ id: r.id, when: whenOf(r, now), note: r.note }));
      return { text: json.length ? json.map((r) => `${r.id} · ${r.when}${r.note ? ` · note: ${r.note}` : ""}`).join("\n") : "No reminders set.", json };
    }
    if (ask.verb === "forget") {
      const ids = ask.all ? (c.reminders ?? []).map((r) => r.id) : [ask.reminder ?? ""];
      if (!ask.all && !(c.reminders ?? []).some((r) => r.id === ask.reminder)) throw new InboxError("reminder_not_found", `You have no reminder ${ask.reminder}. Yours: plannotator inbox coordinator reminders.`);
      const forgot = deps.coordinators.forgetReminders(c.id, ids);
      return { text: forgot.length ? `Forgot ${forgot.join(", ")}.` : "No reminders set.", json: { forgot } };
    }
    if (ask.verb === "remind") {
      const ways = [ask.in, ask.at, ask.on, ask.quiet].filter((x) => x !== undefined).length;
      if (ways !== 1) throw bad("when", "one of --in <dur>, --at <time>, --thread <t> --on <event>, --thread <t> --quiet <dur>.");
      if ((c.reminders?.length ?? 0) >= COORDINATOR_REMINDERS_MAX) throw new InboxError("reminders_full", `You have ${COORDINATOR_REMINDERS_MAX} reminders set, the most the Inbox keeps. Forget one first: plannotator inbox coordinator forget <id>.`, { limit: COORDINATOR_REMINDERS_MAX });
      let input: Omit<InboxCoordinatorReminder, "id" | "created_at">;
      if (ask.in !== undefined || ask.at !== undefined) {
        if (ask.thread) throw bad("thread", "--in and --at take no thread.");
        // A date alone is local midnight, as a date and time without a zone is local (Date.parse would read it as UTC).
        const at = ask.in !== undefined ? now + duration("in", ask.in, COORDINATOR_REMIND_SOONEST_MS) : Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(ask.at!.trim()) ? `${ask.at!.trim()}T00:00` : ask.at!);
        if (!Number.isFinite(at)) throw bad("at", "a time such as 2026-12-04T09:00.");
        if (at - now < COORDINATOR_REMIND_SOONEST_MS) throw bad("at", `at the soonest ${coordinatorDurationWords(COORDINATOR_REMIND_SOONEST_MS)} from now.`);
        input = { kind: "at", at: coordinatorIsoSeconds(new Date(at).toISOString()), note: ask.note ?? null };
      } else {
        if (!ask.thread) throw bad("thread", "--on and --quiet take --thread <t>.");
        ownThread(c, ask.thread);
        if (ask.on !== undefined) {
          const events = eventsOf(ask.on);
          if (events.length !== 1) throw bad("on", "one event for a reminder.");
          input = { kind: "event", thread_id: ask.thread, on: events[0]!, note: ask.note ?? null };
        } else input = { kind: "quiet", thread_id: ask.thread, quiet_ms: duration("quiet", ask.quiet!, COORDINATOR_REMIND_SOONEST_MS), note: ask.note ?? null };
      }
      const r = deps.coordinators.addReminder(c.id, input, new Date(now));
      if (!r) throw new InboxError("coordinator_ended", "Your chat is no longer a coordinator.");
      deps.watch()?.changed();
      const json = { id: r.id, when: whenOf(r, now), note: r.note, fires: "once" };
      return { text: `Reminder ${r.id} set: ${json.when}.${r.note ? ` Note: ${r.note}` : ""}`, json };
    }
    // wait
    if (!ask.any === !ask.thread) throw bad("thread", "--thread <t> --on <event>[,<event>], or --any.");
    if (ask.thread && ask.on === undefined) throw bad("on", "--thread takes --on <event>[,<event>].");
    if (ask.any && ask.on !== undefined) throw bad("on", "--any takes no --on: it returns every event.");
    if (ask.thread) ownThread(c, ask.thread);
    const on = ask.on !== undefined ? eventsOf(ask.on) : null;
    const timeout = ask.timeout === undefined ? COORDINATOR_WAIT_DEFAULT_MS : duration("timeout", ask.timeout, COORDINATOR_WAIT_SOONEST_MS);
    if (timeout > COORDINATOR_WAIT_LONGEST_MS) throw bad("timeout", `at most ${coordinatorDurationWords(COORDINATOR_WAIT_LONGEST_MS)}.`);
    const watch = deps.watch();
    const result = watch ? await watch.wait(c.id, { thread: ask.thread ?? null, on }, timeout, signal) : ({ ended: true } as const);
    if ("ended" in result) throw new InboxError("coordinator_ended", "Your chat is no longer a coordinator, its session has ended, or the coordinator switch is off. Stop waiting.");
    if ("interrupted" in result) throw new InboxError("wait_interrupted", "The Inbox restarted. Run the same wait again.");
    if ("replaced" in result) throw new InboxError("wait_replaced", `More than ${COORDINATOR_WAITS_MAX} of your waits were open; this one, the oldest, ended. Stop this watch; the newer ones go on.`, { limit: COORDINATOR_WAITS_MAX });
    if (result.event === "timeout") return { text: `timeout after ${result.waited}`, json: result };
    return { text: `${result.event} ${result.thread} ${quoted(result.name, 80)}: ${result.detail}${result.more ? ` (${result.more} more)` : ""}`, json: result };
  };
}
