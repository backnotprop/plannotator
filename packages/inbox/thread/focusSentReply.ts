/** A Send from a closed box (picks, for example) leaves focus on the new reply if the button went away. */
export function focusSentReply(body: HTMLElement | null, section: HTMLElement | null, byChord: boolean) {
  const active = document.activeElement;
  if (active && active !== document.body && active.isConnected) return;
  const heads = body?.querySelectorAll<HTMLElement>('[data-message-article] [data-fold-head]');
  const head = heads?.[heads.length - 1];
  if (head) {
    // Focus is kept (it holds the person's place). After ⌘Enter the browser counts it :focus-visible, which a
    // click on Send never does, so that Send alone draws no ring (a Send by Tab and Enter keeps it: the person
    // is steering by keys). The mark ends with the next key or blur, so Shift+J / Shift+K onto this head draws
    // the ring as it does on any head, even with focus already there.
    if (byChord) {
      head.setAttribute('data-sent-focus', '');
      const clear = () => {
        head.removeAttribute('data-sent-focus');
        head.removeEventListener('blur', clear);
        head.removeEventListener('keydown', clear);
      };
      head.addEventListener('blur', clear);
      head.addEventListener('keydown', clear);
    }
    head.focus({ preventScroll: true });
    return;
  }
  section?.querySelector<HTMLElement>('[data-reply-button]')?.focus({ preventScroll: true });
}

/**
 * A phone after a hand-off: the thread's line ("You handed this thread to …", with Undo) at the top of the view, just
 * under the bar, and what follows it below, never left half under the bar.
 */
export function revealMoveLine(body: HTMLElement | null) {
  const lines = body?.querySelectorAll<HTMLElement>('[data-thread-move="handoff"]');
  const last = lines?.[lines.length - 1];
  if (!body || !last) return;
  const top = body.scrollTop + last.getBoundingClientRect().top - body.getBoundingClientRect().top - 12;
  body.scrollTo({ top: Math.max(0, top), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
