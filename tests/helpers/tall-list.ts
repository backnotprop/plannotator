/**
 * happy-dom has no layout, so a list of more than 60 rows (listWindow.tsx `DRAW_ALL`) would draw only its first ones.
 * Gives every list a height that holds all its rows. Returns the undo.
 */
export function tallList(): () => void {
  const own = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) {
      return this.classList.contains('ib-lbody') ? 1_000_000 : 0;
    },
  });
  return () => {
    if (own) Object.defineProperty(HTMLElement.prototype, 'clientHeight', own);
    else delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
  };
}
