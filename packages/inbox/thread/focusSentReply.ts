/** How long an answered question may take to leave the thread after its Send. */
const CARD_LEAVES_MS = 1000;

/**
 * A Send from a closed box (picks, for example) leaves focus on the new reply if what had it went away. Focus still in
 * a question is looked at again each frame: the card it answered leaves with the thread's next drawing. `wanted`: the
 * Send still has a say in focus; `panes`: null once its thread is not the one on screen.
 */
export function focusSentReply(wanted: { current: boolean }, panes: () => readonly [body: HTMLElement | null, section: HTMLElement | null] | null, byChord: boolean, until = performance.now() + CARD_LEAVES_MS) {
  requestAnimationFrame(() => {
    const at = panes();
    if (!at || !wanted.current) return;
    const active = document.activeElement;
    const away = !active || active === document.body || !active.isConnected;
    if (!away && active.closest('[data-question-key]') && performance.now() < until) return focusSentReply(wanted, panes, byChord, until);
    wanted.current = false;
    if (away) focusReply(...at, byChord);
  });
}

function focusReply(body: HTMLElement | null, section: HTMLElement | null, byChord: boolean) {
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
 * A phone after a hand-off: the thread's line ("You handed this thread to …", with Undo) and what follows it in view,
 * the line near the top. "Now with …" under the subject is never left half under the bar: shown whole when the line
 * still shows with it, else scrolled away whole.
 */
export function revealMoveLine(body: HTMLElement | null) {
  const lines = body?.querySelectorAll<HTMLElement>('[data-thread-move="handoff"]');
  const line = lines?.[lines.length - 1];
  if (!body || !line) return;
  const at = (el: HTMLElement) => el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop;
  let top = Math.min(at(line) - 12, body.scrollHeight - body.clientHeight);
  const owner = body.querySelector<HTMLElement>('[data-thread-owner]');
  if (owner) {
    const from = at(owner);
    const to = from + owner.offsetHeight;
    if (top > from - 8 && top < to + 8) top = at(line) + line.offsetHeight <= body.clientHeight ? 0 : to + 8;
  }
  body.scrollTo({ top: Math.max(0, top), behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
}
