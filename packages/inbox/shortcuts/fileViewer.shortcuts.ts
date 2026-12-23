import { defineShortcutScope, htmlAnnotateShortcuts } from '@plannotator/ui/shortcuts';

/**
 * The keys of an open file (AttachmentPane): beside the thread and full
 * screen. Wired with `useShortcutScope`; when each one stands down is in
 * `guards.ts`, `stepKeyIntent` (stepping.ts) and the Escape ladder
 * (escapeLadder.ts).
 */
export const inboxFileViewerShortcuts = defineShortcutScope({
  id: 'inbox-file-viewer',
  title: 'Open file',
  lettersByCode: true,
  shortcuts: {
    escape: {
      description: 'Close what is open, then leave full screen',
      bindings: ['Escape'],
      section: 'Files',
      hint: 'One thing per press, innermost first: a menu or the file list, a comment being written (its words are kept and are back when you open the file again), the comments drawer, Annotate (HTML goes to Interact); then full screen ends and the file is back beside the thread (on a phone, back to the thread). Nothing asks first. In Interact, an Escape the page uses itself stays the page’s.',
      preventDefault: true,
      displayOrder: 0,
    },
    next: {
      description: 'Next file in the thread',
      bindings: [']', 'ArrowRight'],
      section: 'Files',
      hint: 'Not while typing, in a menu, or where the arrows scroll or move something. Beside the thread, from inside the file.',
      preventDefault: true,
      displayOrder: 1,
    },
    previous: {
      description: 'Previous file in the thread',
      bindings: ['[', 'ArrowLeft'],
      section: 'Files',
      hint: 'Not while typing, in a menu, or where the arrows scroll or move something. Beside the thread, from inside the file.',
      preventDefault: true,
      displayOrder: 2,
    },
    toggleTools: {
      description: 'Hide or show the full-screen toolbar',
      // The html-annotate chord, from its one definition: the same keys hide the tools in plan review.
      bindings: htmlAnnotateShortcuts.shortcuts.toggleTools.bindings,
      section: 'Files',
      hint: 'An HTML file in full screen. Works from inside the page too.',
      preventDefault: true,
      displayOrder: 3,
    },
    commentVideo: {
      // VideoAttachmentView (handbook decision 0046; the owner: "Yes, C in the Inbox too"). With no video open, C
      // stays New message.
      description: 'Comment on the video',
      bindings: ['C'],
      section: 'Files',
      hint: 'A video open: it pauses, a click on the frame pins your comment and a drag draws. Escape with an empty box turns it off. Anywhere else C starts a new message.',
      preventDefault: true,
      displayOrder: 5,
    },
    toggleAnnotate: {
      description: 'Annotate or Interact',
      // The html-annotate chord, as the tooltip says: from anywhere in the open HTML file, not only inside the page.
      bindings: htmlAnnotateShortcuts.shortcuts.toggleAnnotateMode.bindings,
      section: 'Files',
      hint: 'An HTML file: Annotate takes clicks for comments, Interact hands them to the page.',
      preventDefault: true,
      displayOrder: 4,
    },
  },
});
