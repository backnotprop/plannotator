/**
 * Where a floating part (the selection bar, the comment box) is drawn: in the page, or inside the open modal dialog
 * its anchor is in. A modal `<dialog>` (the Inbox's Decide) sits in the browser's top layer, above everything in the
 * page, so a part drawn in the page would be under it, seen by nothing.
 */
export function portalHost(anchor: Element | null | undefined): HTMLElement {
  return (anchor?.closest('dialog[open]') as HTMLElement | null) ?? document.body;
}
