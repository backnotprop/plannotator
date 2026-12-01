import { createShortcutScopeHook, defineShortcutScope } from '@plannotator/ui/shortcuts';

/**
 * Keys of the guided review takeover. J / K are the file tree's next / previous file, and the file tree is not
 * drawn while the guide is open, so the same keys step through chapters there instead.
 */
export const reviewGuideShortcuts = defineShortcutScope({
  id: 'review-guide',
  title: 'Guided Review',
  shortcuts: {
    nextChapter: {
      description: 'Next chapter',
      bindings: ['J'],
      section: 'Guided Review',
      hint: 'While the guided review is open: scrolls to the next chapter and opens it if folded.',
      displayOrder: 10,
    },
    prevChapter: {
      description: 'Previous chapter',
      bindings: ['K'],
      section: 'Guided Review',
      hint: 'While the guided review is open.',
      displayOrder: 20,
    },
  },
});

export const useReviewGuideShortcuts = createShortcutScopeHook(reviewGuideShortcuts);
