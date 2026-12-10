/**
 * "Check on a schedule" for a super thread (a `{ kind: "watch" }` trigger): every `every_minutes` an agent looks at the
 * one thing the person wrote, with whatever it has (the app's tools when it has them, the person's own computer), and
 * posts into the super thread only what is new or strange. It is the agent mode's reader, run on a clock instead of
 * an event:
 * - started as a "new agent for each event" reader is (`SuperCurateLauncher.startEphemeral`: an ordinary background
 *   launch with the person's own settings, with the post command pre-allowed), and woken through the same wake queue
 *   when its host does not start with a turn;
 * - it posts with the reader's own command, `plannotator inbox bring <run> --why … --summary …`, written by the
 *   curated-event path (`surfaceCuratedEvent`), so a finding looks like a brought event;
 * - it keeps notes in `<dataDir>/inbox/super/<id>/watch/AGENTS.md` (CLAUDE.md a link to it), as the Inbox assistant
 *   keeps its own; they go when the super thread is deleted (the ledger folder goes).
 *
 * Process bookkeeping only: one run at a time per super thread, stopped at its time limit (never longer than the
 * interval), when the thread is switched off, changed or deleted, and when Super Threads are switched off. The time of
 * the last start and the run's launch are kept in `watch.json` beside the notes, so a restart neither starts a check
 * early nor leaves a run going.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { InboxScheduledThread } from "@plannotator/core/inbox-scheduled-types";
import { ulid, type InboxSuperBroughtMeta, type InboxSuperIncomingEvent, type InboxSuperVerdictResult, type InboxSuperWatchTrigger } from "@plannotator/core/inbox-types";
import type { InboxReplyCommand } from "@plannotator/shared/inbox/connection";
import { InboxError } from "@plannotator/shared/inbox/schema";
import { readerDisplayName, type SuperCurateLauncher, type SuperCurateSurfaceContext } from "./inbox-super-curate";
import { sanitizeCurateReason, sanitizeCurateSummary } from "./inbox-super-curate-prompt";
import { SUPER_WATCH_NOTES_START, superWatchWords } from "./inbox-super-watch-words";

/** Minutes between checks when the person does not say. */
export const SUPER_WATCH_DEFAULT_MINUTES = 10;
export const SUPER_WATCH_MIN_MINUTES = 5;
export const SUPER_WATCH_MAX_MINUTES = 1440;
/** How long one check may run before it is stopped (never longer than the interval). */
export const SUPER_WATCH_RUN_LIMIT_MS = 10 * 60_000;
/** The model a watch runs on when the person picks none: the agent's cheap one. */
export const SUPER_WATCH_CHEAP_MODEL: Readonly<Record<string, string>> = { "claude-code": "haiku" };
/** A check's id: what `plannotator inbox bring` names. */
const RUN_ID = /^swr_[0-9A-Za-z]{10,40}$/;

export const watchTriggerOf = (record: InboxScheduledThread): InboxSuperWatchTrigger | null =>
  record.triggers?.find((t): t is InboxSuperWatchTrigger => t.kind === "watch") ?? null;

export interface SuperWatchDeps {
  /** `<dataDir>/inbox/super`: each super thread's folder is under it. */
  rootDir: string;
  on: () => boolean;
  /** Every super thread record that is not deleted. */
  records: () => InboxScheduledThread[];
  launcher?: SuperCurateLauncher;
  wake: (superThreadId: string, session: string, command: InboxReplyCommand) => void;
  /** Writes one finding into the super thread (the curated-event path). */
  post: (record: InboxScheduledThread, event: InboxSuperIncomingEvent, ctx: SuperCurateSurfaceContext) => { thread_id: string; message_id: string } | null;
  limitMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}

type Kept = { last_run_at?: number; launch_id?: string | null };
type Run = { run: string; superId: string; launchId?: string; timer?: ReturnType<typeof setTimeout>; ended?: boolean; posted?: number };

export function createSuperWatch(deps: SuperWatchDeps) {
  const now = deps.now ?? Date.now;
  const log = deps.log ?? (() => {});
  const runs = new Map<string, Run>();
  /** Runs left from before a restart were stopped once (`tick`'s first pass). */
  let sweptKept = false;

  const dirOf = (id: string) => join(deps.rootDir, id, "watch");
  const notesOf = (id: string) => join(dirOf(id), "AGENTS.md");
  const keptFile = (id: string) => join(dirOf(id), "watch.json");
  const readKept = (id: string): Kept => {
    try {
      return JSON.parse(readFileSync(keptFile(id), "utf8")) as Kept;
    } catch {
      return {};
    }
  };
  const writeKept = (id: string, kept: Kept) => {
    try {
      mkdirSync(dirOf(id), { recursive: true, mode: 0o700 });
      const tmp = `${keptFile(id)}.${process.pid}.tmp`;
      writeFileSync(tmp, `${JSON.stringify(kept)}\n`, { mode: 0o600 });
      renameSync(tmp, keptFile(id));
    } catch (error) {
      log(`Super watch ${id}: could not keep its state: ${error instanceof Error ? error.message : String(error)}`);
    }
  };

  /** The notes: AGENTS.md, and CLAUDE.md a link to it (`linked`, when one could be made). Never overwrites notes already there. */
  const ensureNotes = (id: string): { notes: string; linked: boolean } => {
    const notes = notesOf(id);
    mkdirSync(dirOf(id), { recursive: true, mode: 0o700 });
    if (!existsSync(notes)) writeFileSync(notes, SUPER_WATCH_NOTES_START, { mode: 0o600 });
    const claude = join(dirOf(id), "CLAUDE.md");
    const isLink = () => {
      try {
        return lstatSync(claude).isSymbolicLink();
      } catch {
        return null;
      }
    };
    if (isLink() === null) {
      try {
        symlinkSync("AGENTS.md", claude);
      } catch {
        // A file system without links: AGENTS.md is the notes, and the words do not name CLAUDE.md.
      }
    }
    return { notes, linked: isLink() === true };
  };

  const stopLaunch = (launchId: string | undefined | null) => {
    if (launchId && deps.launcher?.stopEphemeral) void Promise.resolve(deps.launcher.stopEphemeral(launchId)).catch(() => {});
  };

  /** Ends a super thread's run, if one is out: its timer, its agent, and its kept launch. */
  const stop = (superId: string) => {
    const out = runs.get(superId);
    if (!out) return;
    runs.delete(superId);
    out.ended = true;
    clearTimeout(out.timer);
    stopLaunch(out.launchId);
    writeKept(superId, { ...readKept(superId), launch_id: null });
  };

  const active = (record: InboxScheduledThread | undefined): record is InboxScheduledThread => !!record && record.enabled && !record.deleted_at && watchTriggerOf(record) !== null;

  const start = async (record: InboxScheduledThread, trigger: InboxSuperWatchTrigger) => {
    const everyMs = trigger.every_minutes * 60_000;
    const limitMs = Math.min(deps.limitMs ?? SUPER_WATCH_RUN_LIMIT_MS, everyMs);
    const out: Run = { run: `swr_${ulid()}`, superId: record.id };
    runs.set(record.id, out);
    writeKept(record.id, { last_run_at: now(), launch_id: null });
    out.timer = setTimeout(() => {
      if (runs.get(record.id) === out) stop(record.id);
    }, limitMs);
    out.timer.unref?.();
    if (!deps.launcher) {
      runs.delete(record.id);
      clearTimeout(out.timer);
      return log(`Super watch ${record.id}: agent launching is not configured on this Inbox.`);
    }
    let notes: { notes: string; linked: boolean };
    try {
      notes = ensureNotes(record.id);
    } catch (error) {
      runs.delete(record.id);
      clearTimeout(out.timer);
      return log(`Super watch ${record.id}: could not make its notes: ${error instanceof Error ? error.message : String(error)}`);
    }
    const promptText = superWatchWords({
      name: record.name,
      what: trigger.what,
      ...(trigger.toolkit_name || trigger.toolkit ? { app: trigger.toolkit_name ?? trigger.toolkit } : {}),
      everyMinutes: trigger.every_minutes,
      limitMinutes: Math.max(1, Math.round(limitMs / 60_000)),
      ...notes,
      run: out.run,
    });
    const command: InboxReplyCommand = { type: "message", id: out.run, thread_id: "", reply_to: null, subject: record.name, body: promptText, url: "", moved: true, notice: `Super Thread "${record.name}": time to check` };
    const agent = record.agent || "claude-code";
    const model = record.model ?? SUPER_WATCH_CHEAP_MODEL[agent];
    const started = await deps.launcher
      .startEphemeral({
        superThreadId: record.id,
        name: record.name,
        curator: { kind: "launch", agent, ...(model ? { model } : {}), ...(record.effort ? { effort: record.effort } : {}), ...(record.start_in ? { start_in: record.start_in } : {}), folder: record.folder ?? { scratch: true } },
        promptText,
        command,
        watch: dirOf(record.id),
      })
      .catch((error) => ({ ok: false as const, code: "start_failed", error: error instanceof Error ? error.message : String(error) }));
    if (!started.ok) {
      if (runs.get(record.id) === out) {
        runs.delete(record.id);
        clearTimeout(out.timer);
      }
      return log(`Super watch ${record.id}: the check could not start (${started.code}: ${started.error}).`);
    }
    // Switched off, changed, deleted or timed out while it started: stopped now.
    if (out.ended || runs.get(record.id) !== out) return stopLaunch(started.launchId);
    out.launchId = started.launchId;
    writeKept(record.id, { ...readKept(record.id), launch_id: started.launchId });
    if (!started.deliveredFirstTurn) deps.wake(record.id, started.session, command);
  };

  /** Called by the shared 30-second clock. */
  const tick = () => {
    if (!deps.on()) return stopAll();
    const records = deps.records();
    const byId = new Map(records.map((r) => [r.id, r]));
    if (!sweptKept) {
      sweptKept = true;
      for (const record of records) {
        if (!watchTriggerOf(record) || runs.has(record.id)) continue;
        const kept = readKept(record.id);
        if (kept.launch_id) {
          stopLaunch(kept.launch_id);
          writeKept(record.id, { ...kept, launch_id: null });
        }
      }
    }
    for (const superId of [...runs.keys()]) if (!active(byId.get(superId))) stop(superId);
    const at = now();
    for (const record of records) {
      if (!active(record) || runs.has(record.id)) continue;
      const trigger = watchTriggerOf(record)!;
      const last = readKept(record.id).last_run_at ?? 0;
      if (at - last < trigger.every_minutes * 60_000) continue;
      void start(record, trigger).catch((error) => log(`Super watch ${record.id}: ${error instanceof Error ? error.message : String(error)}`));
    }
  };

  const stopAll = () => {
    for (const superId of [...runs.keys()]) stop(superId);
  };

  /** Whether a verdict names one of this module's checks. */
  const owns = (eventId: unknown): boolean => typeof eventId === "string" && RUN_ID.test(eventId.trim());

  /** A check that is going now, with its super thread and watch; null when it ended (or never was one). */
  const live = (rawRun: unknown): { record: InboxScheduledThread; trigger: InboxSuperWatchTrigger; posted: number } | null => {
    const run = typeof rawRun === "string" ? rawRun.trim() : "";
    if (!RUN_ID.test(run)) return null;
    const out = [...runs.values()].find((r) => r.run === run);
    if (!out || out.ended) return null;
    const record = deps.records().find((r) => r.id === out.superId);
    const trigger = record ? watchTriggerOf(record) : null;
    if (!record || !trigger || !active(record)) {
      stop(out.superId);
      return null;
    }
    return { record, trigger, posted: out.posted ?? 0 };
  };

  /**
   * The agent's `plannotator inbox bring <run>`: one finding, written into the super thread. `quiet <run>` ends the
   * check (its words end with it, so a finished check's agent is stopped at once). The same finding sent again is
   * written once.
   */
  const applyVerdict = (raw: Record<string, unknown>): InboxSuperVerdictResult => {
    const run = String(raw.event_id).trim();
    const going = live(run);
    if (!going) throw new InboxError("super_event_not_found", `Check ${run} has ended, so nothing was posted.`);
    const { record, trigger } = going;
    const action = typeof raw.action === "string" ? raw.action.trim().toLowerCase() : "";
    if (action === "quiet") {
      stop(record.id);
      return { ok: true, action: "quiet", event_id: run, super_thread_id: record.id, text: going.posted > 0 ? `Check ${run} is done.` : `Nothing posted. Check ${run} is done.` };
    }
    if (action !== "bring") throw new InboxError("validation_error", 'action: must be "bring" or "quiet".', { field: "action" });
    const why = typeof raw.why === "string" ? sanitizeCurateReason(raw.why) : "";
    if (!why) throw new InboxError("validation_error", "why: say in one or two lines why it matters.", { field: "why" });
    const summary = typeof raw.summary === "string" && raw.summary.trim() ? sanitizeCurateSummary(raw.summary) : undefined;
    const rawBy = raw.by && typeof raw.by === "object" && !Array.isArray(raw.by) ? (raw.by as Record<string, unknown>) : null;
    const agent = (typeof rawBy?.host === "string" && rawBy.host.trim()) || record.agent || "claude-code";
    const at = new Date(now()).toISOString();
    const brought: InboxSuperBroughtMeta = { by: { agent, name: readerDisplayName(agent, typeof rawBy?.name === "string" ? rawBy.name : null) }, why, at };
    const said = (summary ?? why).split("\n").find((line) => line.trim()) ?? why;
    const digest = createHash("sha256").update(`${why}\n${summary ?? ""}`).digest("hex").slice(0, 16);
    const event: InboxSuperIncomingEvent = {
      source: trigger.toolkit ? "composio" : "schedule",
      ...(trigger.toolkit ? { toolkit: trigger.toolkit } : {}),
      ...(trigger.toolkit_name ? { toolkit_name: trigger.toolkit_name } : {}),
      external_key: `watch:${record.id}:${run}:${digest}`,
      version: run,
      title: said.trim().slice(0, 140),
      body: "",
      occurred_at: at,
    };
    const written = deps.post(record, event, { reason: why, brought, ...(summary ? { summary } : {}) });
    if (!written) throw new InboxError("super_threads_off", "Super threads are off on this computer.");
    const out = runs.get(record.id);
    if (out) out.posted = (out.posted ?? 0) + 1;
    return { ok: true, action: "bring", event_id: run, super_thread_id: record.id, thread_id: written.thread_id, message_id: written.message_id, text: `Posted in ${record.name} (${written.thread_id}).` };
  };

  return {
    tick,
    stop,
    stopAll,
    owns,
    live,
    applyVerdict,
    notesOf,
    /** The run going now for a super thread (tests, and the settings' reads). */
    running: (superId: string): string | null => runs.get(superId)?.run ?? null,
  };
}

export type SuperWatch = ReturnType<typeof createSuperWatch>;
