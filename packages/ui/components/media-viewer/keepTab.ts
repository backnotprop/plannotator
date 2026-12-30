const STOPS = 'a[href], button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), [contenteditable="true"], [tabindex]';

/** Tab goes round the viewer and the comment box over it, never to the page behind. */
export function keepTab(event: KeyboardEvent, viewer: HTMLElement | null): void {
  if (!viewer || event.ctrlKey || event.metaKey || event.altKey || event.isComposing) return;
  const target = event.target instanceof Element ? event.target : document.body;
  // A picked name in the mention list takes Tab.
  if (target.hasAttribute('aria-activedescendant')) return;
  const box = document.querySelector<HTMLElement>('[data-comment-popover]');
  if (target !== document.body && !viewer.contains(target) && !box?.contains(target)) return;
  const stops = [viewer, box]
    .flatMap((root) => [...(root?.querySelectorAll<HTMLElement>(STOPS) ?? [])])
    .filter((el) => el.tabIndex >= 0 && el.getClientRects().length > 0 && getComputedStyle(el).visibility === 'visible');
  const beside = (side: number) => (el: HTMLElement) => (target.compareDocumentPosition(el) & side) !== 0;
  const next = event.shiftKey
    ? (stops.filter(beside(Node.DOCUMENT_POSITION_PRECEDING)).at(-1) ?? stops.at(-1))
    : (stops.find(beside(Node.DOCUMENT_POSITION_FOLLOWING)) ?? stops[0]);
  event.preventDefault();
  next?.focus();
}
