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
