/**
 * Default tab for "Work and decisions" (config.json `inboxThreadPaneTab`, `POST /api/inbox/settings`
 * `{ thread_pane_tab }`). Unset or `"last"` keeps the existing behavior (last tab used in this browser, else Waiting
 * on you when something waits, else first offered); `"working"`, `"waiting"` or `"decided"` opens on that tab by
 * default across every page and agent. Connected windows hear changes through `event: capabilities` (capabilities.ts).
 *
 * Within this browser window, saves are single-flight and latest-wins: at most one POST is in flight at a time, and
 * newer clicks while a request is in flight are coalesced into a single follow-up save sent after the current request
 * settles. Each POST uses `WITHIN` (`WRITE_IDLE_MS` in apiWrite.ts) so a stalled connection aborts in bounded time and
 * unblocks queued selections instead of wedging the queue.
 *
 * Scope & protocol limits: serialization applies only within this window (separate browser windows race last-write-wins
 * on the server and converge via `event: capabilities` or settings refresh). Likewise, timing out or aborting a stalled
 * POST on the client does not prove the server never processed it and cannot prevent an aborted request that already
 * left the browser from arriving late on the server without a server-side revision/sequence protocol. After any settled
 * failure (including an ambiguous timeout or network error), the UI rolls back to `serverSaved`, marks the failure
 * (`'rejected'` vs `'unconfirmed'`), and triggers a settings refresh to reconcile with the server's actual value.
 */
import { parseThreadPaneDefaultTab, type ThreadPaneDefaultTab } from '@plannotator/shared/inbox/thread-pane';
import { InboxApiError, post, type SettingsModel } from '../../api';
import { InboxWriteTimeout, WITHIN } from '../../apiWrite';
import { inboxUrl } from '../../inboxUrl';

type WithThreadPaneTab = { thread_pane_tab?: unknown };

export type ThreadPaneTabFailure = 'rejected' | 'unconfirmed' | null;

export interface ThreadPaneTabState {
  /** Authoritative value last reported by the server (settings read, capabilities frame, or settled save). */
  serverSaved: ThreadPaneDefaultTab;
  /** True once `serverSaved` has been populated from the server or a settled save. */
  hasServerValue: boolean;
  /** Latest optimistic user selection while a save is in flight or queued; null when idle. */
  pending: ThreadPaneDefaultTab | null;
  /** True when the latest settled user save failed or could not be confirmed. */
  failed: boolean;
  /** Distinguishes a definite HTTP refusal (`'rejected'`) from an ambiguous timeout/network error (`'unconfirmed'`). */
  failure: ThreadPaneTabFailure;
  /** True while a POST `/api/inbox/settings` `{ thread_pane_tab }` request is in flight. */
  inFlight: boolean;
}

interface Waiter {
  resolve: (tab: ThreadPaneDefaultTab) => void;
  reject: (cause: unknown) => void;
}

/** The setting as the settings read sends it, or null from an Inbox that predates it (no control then). */
export function threadPaneTabSetting(settings: SettingsModel | null): ThreadPaneDefaultTab | null {
  if (!settings || !('thread_pane_tab' in settings)) return null;
  const raw = (settings as WithThreadPaneTab).thread_pane_tab;
  return raw === undefined ? null : parseThreadPaneDefaultTab(raw);
}

/** App's settings adopt a saved answer and reconcile after failures through these (set where App runs `useSettingsSaves`). */
let adopt: ((tab: ThreadPaneDefaultTab) => void) | null = null;
let reconcile: (() => void) | null = null;

export function setThreadPaneTabAdopter(
  next: ((tab: ThreadPaneDefaultTab) => void) | null,
  onReconcile: (() => void) | null = null,
): void {
  adopt = next;
  reconcile = onReconcile;
}

let serverSaved: ThreadPaneDefaultTab = 'last';
let hasServerValue = false;
let pending: ThreadPaneDefaultTab | null = null;
let failed = false;
let failure: ThreadPaneTabFailure = null;
let failedTarget: ThreadPaneDefaultTab | null = null;
let inFlight = false;
let queued: ThreadPaneDefaultTab | null = null;
let queuedWaiters: Waiter[] = [];
const listeners = new Set<() => void>();
let snapshot: ThreadPaneTabState = { serverSaved, hasServerValue, pending, failed, failure, inFlight };

function emit(): void {
  snapshot = { serverSaved, hasServerValue, pending, failed, failure, inFlight };
  for (const listener of listeners) listener();
}

export function subscribeThreadPaneTab(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getThreadPaneTabState(): ThreadPaneTabState {
  return snapshot;
}

/** Effective default tab for opening Work and decisions: optimistic choice while saving, else authoritative server value. */
export function getThreadPaneDefaultTab(): ThreadPaneDefaultTab {
  return snapshot.pending ?? snapshot.serverSaved;
}

/**
 * Sync the authoritative server value (from settings reads or `event: capabilities`). Never clears `pending` while a
 * save is in flight or queued, so an intervening capabilities frame cannot overwrite an active user selection.
 * Clears an unconfirmed/failed indicator only when the server confirms the target value that failed.
 */
export function syncThreadPaneTabFromServer(tab: ThreadPaneDefaultTab): void {
  const changed = !hasServerValue || serverSaved !== tab;
  const confirmedFailed = pending === null && failed && failedTarget !== null && tab === failedTarget;
  if (!changed && !confirmedFailed) return;
  serverSaved = tab;
  hasServerValue = true;
  if (confirmedFailed) {
    failed = false;
    failure = null;
    failedTarget = null;
  }
  emit();
}

function classifyFailure(cause: unknown): Exclude<ThreadPaneTabFailure, null> {
  if (cause instanceof InboxWriteTimeout) return 'unconfirmed';
  if (cause instanceof InboxApiError && cause.status > 0) return 'rejected';
  return 'unconfirmed';
}

function flush(tab: ThreadPaneDefaultTab, waiters: Waiter[]): void {
  inFlight = true;
  emit();
  post<{ thread_pane_tab?: unknown }>(inboxUrl('/settings'), { thread_pane_tab: tab }, WITHIN).then(
    (saved) => {
      const kept = parseThreadPaneDefaultTab(saved.thread_pane_tab ?? tab);
      serverSaved = kept;
      hasServerValue = true;
      adopt?.(kept);
      for (const w of waiters) w.resolve(kept);
      if (queued !== null) {
        const next = queued;
        const nextWaiters = queuedWaiters;
        queued = null;
        queuedWaiters = [];
        flush(next, nextWaiters);
      } else {
        inFlight = false;
        pending = null;
        failed = false;
        failure = null;
        failedTarget = null;
        emit();
      }
    },
    (cause) => {
      for (const w of waiters) w.reject(cause);
      if (queued !== null) {
        const next = queued;
        const nextWaiters = queuedWaiters;
        queued = null;
        queuedWaiters = [];
        flush(next, nextWaiters);
      } else {
        inFlight = false;
        pending = null;
        failed = true;
        failure = classifyFailure(cause);
        failedTarget = tab;
        emit();
        reconcile?.();
      }
    },
  );
}

/**
 * Saves the choice through a per-window single-flight, latest-wins queue bounded by `WITHIN`. The UI and pane reflect
 * `tab` optimistically while saving; newer selections made in this window while a save is in flight are coalesced and
 * sent once the current request settles (or times out). On a settled failure, state rolls back to `serverSaved` and
 * triggers a settings refresh to reconcile with the server.
 */
export function saveThreadPaneTab(tab: ThreadPaneDefaultTab): Promise<ThreadPaneDefaultTab> {
  pending = tab;
  failed = false;
  failure = null;
  failedTarget = null;
  return new Promise<ThreadPaneDefaultTab>((resolve, reject) => {
    if (inFlight) {
      queued = tab;
      queuedWaiters.push({ resolve, reject });
      emit();
      return;
    }
    flush(tab, [{ resolve, reject }]);
  });
}

/** Tests only: restore fresh module state between test cases. */
export function resetThreadPaneTabForTests(): void {
  serverSaved = 'last';
  hasServerValue = false;
  pending = null;
  failed = false;
  failure = null;
  failedTarget = null;
  inFlight = false;
  queued = null;
  queuedWaiters = [];
  adopt = null;
  reconcile = null;
  emit();
}
