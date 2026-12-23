/**
 * A thread on screen that is no longer in the Inbox (deleted in another window, or by an agent): it stays as it was
 * (what is open stays open; only the person closes it) and says so above it, in the words the Inbox already uses for
 * a thread it does not have (ThreadWait.tsx). Not read again: the Inbox's answer was definite (paneReads.ts `gone`).
 */
export function ThreadGone() {
  return (
    <div className="ib-pwait-line my-2.5 mx-auto" role="status" data-thread-gone="">
      <span>This thread is not in the Inbox. It may have been deleted.</span>
    </div>
  );
}

/** What was typed in its reply box: it can no longer be sent, and stays to read and copy where the box was. */
export function GoneWords({ words }: { words: string }) {
  if (!words) return null;
  return (
    <div className="ib-pfoot px-6 pb-4" data-gone-words="">
      <div className="mb-1 text-[13px] text-muted-foreground">Your reply, not sent</div>
      <div className="max-h-[min(240px,30vh)] overflow-y-auto overscroll-contain whitespace-pre-wrap wrap-anywhere select-text">{words}</div>
    </div>
  );
}
