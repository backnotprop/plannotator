/**
 * Plannotator Inbox: an artifact's marks beside the person's pins. Key (the agent's: the files the person should see
 * first), Archived (out of the default views) and Trash (the person's only: emptied by hand or 30 days after).
 * Kept on the computer that owns the bytes, in `projects/<key>/artifact-marks.jsonl` (shared/inbox/artifact-marks.ts), under the
 * artifact family's first key (`inboxThreadArtifactRefs`), so a newer send of the same file keeps its marks.
 */

/** The mark a linked Inbox's list carries when it keeps these marks; an older one is offered no Trash. */
export const INBOX_ARTIFACT_MARKS_MARK = "artifact-marks";

export const INBOX_TRASH_DAYS = 30;
const DAY_MS = 86_400_000;
export const INBOX_TRASH_KEEP_MS = INBOX_TRASH_DAYS * DAY_MS;
/** Nothing is emptied by the timer this soon after the Inbox starts (a store put back from a backup is seen first). */
export const INBOX_TRASH_START_GRACE_MS = 10 * 60_000;
/** A wall clock that moved this much more or less than the process's own clock between two timer runs jumped. */
export const INBOX_TRASH_CLOCK_JUMP_MS = 5 * 60_000;

/** Who set a mark (`person`, or the agent's session) and when. */
export interface InboxMarkBy {
  by: string;
  at: string;
}

export interface InboxArtifactMark {
  key: string;
  thread_id: string;
  key_set?: InboxMarkBy;
  archived?: InboxMarkBy;
  trashed?: InboxMarkBy;
  /** Its bytes were removed (Empty trash or the timer): kept so the message can say when. */
  removed?: { at: string; bytes: number };
  /** Its newest send when it was trashed: a later send of the same file is a new artifact (`inboxArtifactEditions` ends). */
  cut?: string;
  /** The linked computer that keeps it, in a merged read; absent for this Inbox's own. */
  machine?: string;
}

/**
 * One line of a project's `artifact-marks.jsonl` (kind `artifact_mark`, on the store's one seq): the whole state of one
 * artifact's marks, `id` = `<thread_id>:<key>`. The newest line for an id wins; one with no mark left clears it.
 */
export interface InboxArtifactMarkRecord {
  id: string;
  thread_id: string;
  project_id: string;
  key: string;
  key_set?: InboxMarkBy;
  archived?: InboxMarkBy;
  trashed?: InboxMarkBy;
  removed?: { at: string; bytes: number };
  cut?: string;
}

/** What a Wall row and a thread's file say of their marks. Absent on a row from an Inbox before these marks. */
export interface InboxArtifactRowMark {
  key_set?: true;
  archived?: true;
  trashed_at?: string;
  days_left?: number;
  removed_at?: string;
  /** A thread's file only: a later send of the same file is another artifact (its `ids` end here). */
  cut?: true;
}

export const INBOX_ARTIFACTS_VIEWS = ["key", "all", "archived", "trash"] as const;
export type InboxArtifactsView = (typeof INBOX_ARTIFACTS_VIEWS)[number];

/** Days until a trashed artifact is removed, counted from its trash time (0 on the last day). */
export function inboxTrashDaysLeft(trashedAt: string, nowMs: number): number {
  const at = Date.parse(trashedAt);
  if (!Number.isFinite(at)) return INBOX_TRASH_DAYS;
  return Math.max(0, Math.min(INBOX_TRASH_DAYS, Math.ceil((at + INBOX_TRASH_KEEP_MS - nowMs) / DAY_MS)));
}

/**
 * Whether the timer may remove an artifact trashed at `trashedAt`: never in the first minutes after a start
 * (`upMs`), never for a trash time ahead of the clock, and only once 30 days have passed by the trash record's own
 * time, measured on `nowMs`, the clock with every jump the running Inbox saw taken out (`inboxTrashClock`).
 */
export function inboxTrashDue(trashedAt: string, nowMs: number, upMs: number): boolean {
  if (upMs < INBOX_TRASH_START_GRACE_MS) return false;
  const at = Date.parse(trashedAt);
  if (!Number.isFinite(at) || at > nowMs) return false;
  return nowMs - at >= INBOX_TRASH_KEEP_MS;
}

/**
 * The timer's clock: the wall clock less every forward jump seen while this Inbox runs (the wall clock moved more
 * than the monotonic clock between two reads). A jump forward never brings a removal closer; a jump back takes back
 * the forward jumps before it and no more, so a clock that started ahead and is put right counts from the right time.
 */
export function inboxTrashClock(wall: () => number, mono: () => number) {
  const startMono = mono();
  let lastWall = wall();
  let lastMono = startMono;
  let skew = 0;
  return {
    read(): { nowMs: number; upMs: number } {
      const w = wall();
      const m = mono();
      const drift = w - lastWall - (m - lastMono);
      if (Math.abs(drift) > INBOX_TRASH_CLOCK_JUMP_MS) skew = Math.max(0, skew + drift);
      lastWall = w;
      lastMono = m;
      return { nowMs: w - skew, upMs: m - startMono };
    },
  };
}

/** A mark as a row says it. */
export function inboxRowMark(mark: InboxArtifactMark | undefined, nowMs: number): InboxArtifactRowMark {
  if (!mark) return {};
  if (mark.removed) return { removed_at: mark.removed.at };
  return {
    ...(mark.key_set ? { key_set: true as const } : {}),
    ...(mark.archived ? { archived: true as const } : {}),
    ...(mark.trashed ? { trashed_at: mark.trashed.at, days_left: inboxTrashDaysLeft(mark.trashed.at, nowMs) } : {}),
  };
}

/** A file's words once trashed or removed, the same in the window and the decision export: "In trash", "Removed Dec 18". */
export function inboxFileAwayWords(mark: Pick<InboxArtifactRowMark, "trashed_at" | "removed_at">, timeZone?: string): string | null {
  if (mark.removed_at) return `Removed ${new Date(mark.removed_at).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone })}`;
  return mark.trashed_at ? "In trash" : null;
}
