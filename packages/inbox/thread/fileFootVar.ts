import { useLayoutEffect, type RefObject } from 'react';
import { fileFootRow } from '../components/fileScroller';

/**
 * An image's or a film's comment row (a phone's "Comment at" button for a film), or full screen's composer, stays at
 * the file's foot in full screen: the chip and a phone's toolbar sit above it, by `--ib-fvfoot` on the section. One
 * measure for the file pane (AttachmentPane) and for its place held while the thread's files are still read
 * (filePending.tsx), so the toolbar stands at the same height in both. Set before paint: the pane's first frame has
 * its toolbar where the held place had it.
 */
export function useFileFootVar(sectionRef: RefObject<HTMLElement | null>, on: boolean, key: string): void {
  useLayoutEffect(() => {
    const section = sectionRef.current;
    if (!on || !section) return;
    const place = () => {
      const row = fileFootRow(section);
      // The layout height (offsetHeight), not the box on screen: a card flying into the corner control is scaled down.
      section.style.setProperty('--ib-fvfoot', `${row ? row.offsetHeight : 0}px`);
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    const mutations = new MutationObserver(() => {
      place();
      const row = fileFootRow(section);
      if (row && observer) observer.observe(row);
    });
    mutations.observe(section, { childList: true, subtree: true });
    const row = fileFootRow(section);
    if (row && observer) observer.observe(row);
    return () => {
      observer?.disconnect();
      mutations.disconnect();
      section.style.removeProperty('--ib-fvfoot');
    };
  }, [sectionRef, on, key]);
}
