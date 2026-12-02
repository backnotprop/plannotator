/**
 * Annotation-toolbar counts for the anonymous usage totals: plan review,
 * annotate and code review call `countToolbarAction("comment")` where an
 * action is committed (never per render or keystroke). Added up in memory and
 * sent to this page's own server as one small batch a few seconds later, or
 * when the page hides: `POST /api/usage-count` `{ counts: { comment: 2 } }`
 * (packages/shared/usage-report.ts `countToolUsage`; the server knows which
 * tool it is and drops actions its toolbar does not offer, or everything when
 * usage totals are off). Fire and forget: never awaited, never retried, never
 * an error a person sees. Only action names travel; nothing about the content.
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

const BATCH_MS = 3_000;
let batch: Partial<Record<ToolbarAction, number>> = {};
let timer: ReturnType<typeof setTimeout> | null = null;
let listening = false;

function send(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const counts = batch;
  batch = {};
  if (Object.keys(counts).length === 0) return;
  try {
    void fetch('/api/usage-count', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ counts }), keepalive: true }).catch(() => {});
  } catch {
    // A count is never worth an error.
  }
}

/** Count one use of a toolbar action. An in-memory add; the batch goes a few seconds later. */
export function countToolbarAction(action: ToolbarAction, n = 1): void {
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

/** Send what is waiting now (the person just decided; the server may close soon). */
export function flushToolbarCounts(): void {
  try {
    send();
  } catch {
    // Never.
  }
}
