import React from 'react';
import { pageOf, pageTopOf } from './GuideFileCard';
import { endPagePlaceHold } from './pagePlace';

/** A place in the guide: a file, and how far the top of the view is into it (negative: the view starts above it). */
export interface GuidePlace {
  path: string;
  offset: number;
}

function shells(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('[data-guide-file-shell]'));
}

/** The first file not wholly above the top of the view, and where that top is in it. */
function placeAtTop(root: HTMLElement): GuidePlace | null {
  const all = shells(root);
  if (all.length === 0) return null;
  const viewTop = pageTopOf(pageOf(all[0]));
  for (const shell of all) {
    const rect = shell.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > viewTop) return { path: shell.getAttribute('data-guide-file-shell') ?? '', offset: viewTop - rect.top };
  }
  return null;
}

function shellOf(root: HTMLElement, path: string): HTMLElement | null {
  return shells(root).find((shell) => shell.getAttribute('data-guide-file-shell') === path) ?? null;
}

function onScreen(shell: HTMLElement): boolean {
  const page = pageOf(shell);
  const viewTop = pageTopOf(page);
  const viewBottom = page === document.scrollingElement ? window.innerHeight : page.getBoundingClientRect().bottom;
  const rect = shell.getBoundingClientRect();
  return rect.height > 0 && rect.bottom > viewTop && rect.top < viewBottom;
}

function moveTo(root: HTMLElement, place: GuidePlace): void {
  const shell = shellOf(root, place.path);
  if (!shell) return;
  const page = pageOf(shell);
  // Collapse all wins over Whole file keeping the reader's line (pagePlace.ts), which would put this move back.
  endPagePlaceHold(page);
  const off = shell.getBoundingClientRect().top - (pageTopOf(page) - place.offset);
  if (Math.abs(off) >= 1) page.scrollTop += off;
}

/**
 * Keeps the reader's place when a host's Collapse all folds or opens every file at once, in a guide whose boxes fit
 * their content (the page scrolls; the browser's own scroll anchoring is off there). Folding, the file the reader was
 * in comes to the top of the view, its header in sight, instead of the page ending wherever the shorter page clamps
 * it. Opening again with that file still on screen, the reader is back where they were in it: each box gets its open
 * height back in the same frame (GuideFileCard), so the page is laid out as it was before the fold. Otherwise what is
 * at the top of the view stays there. Before paint, in the same commit as the boxes change.
 */
export class CollapseAllKeepsPlace extends React.Component<{
  collapseAll: { collapsed: boolean; token: number } | undefined;
  /** The guide's chapters. Rendered after them, so that their boxes have their new heights when the place is put back. */
  rootRef: React.RefObject<HTMLElement | null>;
}> {
  /** Where the reader was when the files last folded. */
  private beforeFold: GuidePlace | null = null;

  /** Before the boxes change: the place to keep. Opening, the place before the fold if that file is still in sight. */
  getSnapshotBeforeUpdate(previous: this['props']): { place: GuidePlace; folding: boolean } | null {
    const root = this.props.rootRef.current;
    const next = this.props.collapseAll;
    if (!root || !next || next.token === previous.collapseAll?.token) return null;
    const folded = this.beforeFold;
    this.beforeFold = null;
    if (!next.collapsed && folded) {
      const shell = shellOf(root, folded.path);
      if (shell && onScreen(shell)) return { place: folded, folding: false };
    }
    const place = placeAtTop(root);
    return place && { place, folding: next.collapsed };
  }

  componentDidUpdate(_previous: this['props'], _state: unknown, kept: { place: GuidePlace; folding: boolean } | null): void {
    const root = this.props.rootRef.current;
    if (!root || !kept) return;
    if (kept.folding) this.beforeFold = kept.place;
    // Folding, the file's header comes into sight; a view that started above the file stays as it was.
    moveTo(root, kept.folding ? { path: kept.place.path, offset: Math.min(kept.place.offset, 0) } : kept.place);
  }

  render(): React.ReactNode {
    return null;
  }
}
