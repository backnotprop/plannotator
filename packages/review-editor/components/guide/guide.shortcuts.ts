import { useMemo, useRef, type MutableRefObject } from 'react';
import { createShortcutScopeHook, defineShortcutScope } from '@plannotator/ui/shortcuts';
import { isTypingOrigin } from '../../utils/changeNavigation';

/**
 * Keys of the guided review. J / K are also the file tree's next / previous file; App draws the file tree only while
 * the guide is closed and the guide only while it is open, so the two never listen at once.
 */
export const reviewGuideShortcuts = defineShortcutScope({
  id: 'review-guide',
  title: 'Guided Review',
  shortcuts: {
    nextChapter: {
      description: 'Next chapter',
      bindings: ['J'],
      section: 'Guided Review',
      hint: 'While a guided review is open.',
      displayOrder: 10,
    },
    prevChapter: {
      description: 'Previous chapter',
      bindings: ['K'],
      section: 'Guided Review',
      hint: 'While a guided review is open.',
      displayOrder: 20,
    },
  },
});

const useReviewGuideShortcuts = createShortcutScopeHook(reviewGuideShortcuts);

/** One chapter forward (1) or back (-1); GuideView fills it while a guide is drawn. */
export type GuideChapterStep = (step: 1 | -1) => void;

/** Not while typing, not for a key something else used, and not while a menu, dialog or list box has the focus (as the file tree's J / K). */
function chapterKeyAllowed(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || isTypingOrigin(event)) return false;
  const active = typeof document === 'undefined' ? null : document.activeElement;
  return !(active instanceof HTMLElement && active.closest('[role="menu"], [role="dialog"], [role="listbox"]'));
}

/**
 * J / K step through the guide's chapters. Mounted only with the open guide, so with no guide open the keys do nothing
 * here; `away`: the guide is kept, hidden, while a file outside the review is shown (Go to Definition), and its keys
 * are the file tree's again.
 */
export function useGuideChapterKeys(stepRef: MutableRefObject<GuideChapterStep | null>, away = false): void {
  const awayRef = useRef(away);
  awayRef.current = away;
  const handlers = useMemo(() => {
    const step = (direction: 1 | -1) => ({
      when: (event: KeyboardEvent) => !awayRef.current && chapterKeyAllowed(event),
      handle: (event: KeyboardEvent) => {
        const stepChapter = stepRef.current;
        if (!stepChapter) return;
        event.preventDefault();
        stepChapter(direction);
      },
    });
    return { nextChapter: step(1), prevChapter: step(-1) };
  }, [stepRef]);
  useReviewGuideShortcuts({ handlers });
}
