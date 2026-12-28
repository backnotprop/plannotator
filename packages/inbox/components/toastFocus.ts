/**
 * Focus back where it was before the toast had it; else the open pane's
 * visible header (the thread's `‹ Inbox`, or its subject); else the page's
 * heading or the main content. Never the body: each candidate is tried in
 * turn until one actually takes focus (a hidden one cannot).
 */
export function returnFocus(cameFrom: HTMLElement | null) {
  const usable = (node: HTMLElement | null): node is HTMLElement =>
    !!node && node.isConnected && !node.closest('[data-inbox-toast]') && !node.closest('[inert]') && !(node as HTMLButtonElement).disabled;
  const visible = (node: HTMLElement) => (typeof node.checkVisibility === 'function' ? node.checkVisibility({ visibilityProperty: true } as CheckVisibilityOptions) : true);
  const take = (node: HTMLElement | null, makeFocusable = false): boolean => {
    if (!usable(node) || !visible(node)) return false;
    if (makeFocusable && !node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1');
    node.focus({ preventScroll: true });
    return document.activeElement === node;
  };
  if (take(cameFrom)) return;
  const pane = [...document.querySelectorAll<HTMLElement>('section.ib-pane')].find(visible) ?? null;
  for (const back of pane?.querySelectorAll<HTMLElement>('.ib-phead .ib-pback') ?? []) if (take(back)) return;
  if (take(pane?.querySelector<HTMLElement>('.ib-subject') ?? null, true)) return;
  if (take(document.querySelector<HTMLElement>('.ib-main h1'), true)) return;
  take(document.querySelector<HTMLElement>('main.ib-main'), true);
}
