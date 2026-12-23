/**
 * Annotation-toolbar counts for the anonymous usage totals: plan review,
 * annotate and code review call `countToolbarAction("comment")` where an
 * action is committed (never per render or keystroke). Added up in memory and
 * sent to this page's own server as one small batch a few seconds later, when
 * the page hides, or right before a decision is posted
 * (`flushToolbarCounts()`): `POST /api/usage-count` `{ counts: { comment: 2 } }`
 * (packages/shared/usage-report.ts `countToolUsage`; the server knows which
 * tool it is and drops actions its toolbar does not offer, or everything when
 * usage totals are off). Fire and forget: never awaited, never retried, never
 * an error a person sees. Only action names travel; nothing about the content.
 *
 * Off by default (`configurePlannotatorUI({ usageCount })`): only the pages a
 * Plannotator plan, annotate or review server serves (apps/hook, apps/review)
 * turn it on, because only those servers have the route. Off, every function
 * here returns at once: no request, no timer, no listener. So the Inbox, the
 * share portal and any other host of @plannotator/ui never send a count.
 */
export type ToolbarAction =
  | 'comment'
  | 'delete'
  | 'quick_label'
  | 'thumbs_up'
  | 'ask_ai'
  | 'copy'
  | 'global_comment'
  | 'image'
  | 'suggestion'
  | 'conventional_label'
  | 'file_comment';

/** The route on the page's own server (USAGE_TOOL_COUNT_PATH in packages/shared/usage-report.ts). */
export const USAGE_COUNT_PATH = '/api/usage-count';

const BATCH_MS = 3_000;
let enabled = false;
let batch: Partial<Record<ToolbarAction, number>> = {};
let timer: ReturnType<typeof setTimeout> | null = null;
let listening = false;

/** Turn counting on or off for this page (`configurePlannotatorUI({ usageCount })`). Off drops what is waiting. */
export function setUsageCount(on: boolean): void {
  enabled = on === true;
  if (enabled) return;
  if (timer) clearTimeout(timer);
  timer = null;
  batch = {};
}

function send(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const counts = batch;
  batch = {};
  if (!enabled || Object.keys(counts).length === 0) return;
  try {
    // keepalive: the request outlives the page (pagehide) and is never awaited.
    void fetch(USAGE_COUNT_PATH, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ counts }), keepalive: true }).catch(() => {});
  } catch {
    // A count is never worth an error.
  }
}

/** Count one use of a toolbar action. An in-memory add; the batch goes a few seconds later. Off: nothing. */
export function countToolbarAction(action: ToolbarAction, n = 1): void {
  if (!enabled) return;
  try {
    if (typeof window === 'undefined' || !(n >= 1)) return;
    batch[action] = (batch[action] ?? 0) + n;
    if (!timer) timer = setTimeout(send, BATCH_MS);
    if (!listening && typeof document !== 'undefined') {
      listening = true;
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') send();
      });
      window.addEventListener('pagehide', send);
    }
  } catch {
    // Never.
  }
}

/** Send what is waiting now, without waiting for it (call right before a decision is posted: the server may close soon). */
export function flushToolbarCounts(): void {
  if (!enabled) return;
  try {
    send();
  } catch {
    // Never.
  }
}
