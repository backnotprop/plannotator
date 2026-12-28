import { defineShortcutScope } from '@plannotator/ui/shortcuts';

/**
 * The thread's keys. Mark read and Undo (App.tsx) also act on the list's
 * focused row; the rest act on the open thread (Thread.tsx). Every single key
 * stands down while typing, while an input method composes, under a dialog or
 * menu, and when single-key shortcuts are off (guards.ts `bareKeyAllowed`).
 */
export const inboxThreadShortcuts = defineShortcutScope({
  id: 'inbox-thread',
  title: 'Thread',
  lettersByCode: true,
  shortcuts: {
    markRead: {
      description: 'Mark read, or move back',
      bindings: ['E'],
      section: 'List',
      hint: 'The row the keyboard is on, else the open thread. Only where something waits on you.',
      preventDefault: true,
      displayOrder: 5,
    },
    undo: {
      description: 'Undo',
      bindings: ['Z'],
      section: 'List',
      hint: 'While the toast shows Undo, Take back or Cancel.',
      preventDefault: true,
      displayOrder: 6,
    },
    // Shift+E and H (approval "inbox-keyboard-keys-2026-11-07", items 2 and 3). Snooze is H, not Gmail's B: B is the
    // second key of G B (Go to the Board), so a G that lapsed would turn into a snooze; H is the approval's fallback.
    archive: {
      // App.tsx, beside E: the row the keyboard is on, else the open thread; Z undoes, as the toast's Undo.
      description: 'Archive',
      bindings: ['Shift+E'],
      section: 'List',
      hint: 'The row the keyboard is on, else the open thread. Z undoes.',
      preventDefault: true,
      displayOrder: 5.1,
    },
    snooze: {
      // InboxList.tsx (a row the keyboard is on: its menu at the times) and Thread.tsx (the header ⋯ menu at the times).
      description: 'Snooze…',
      bindings: ['H'],
      section: 'List',
      hint: 'Opens the Snooze times; it never snoozes by itself. Where Snooze shows.',
      preventDefault: true,
      displayOrder: 5.2,
    },
    find: { description: 'Search this thread', hint: 'Pressed again in the field, the browser’s own find opens.', bindings: ['Mod+F'], section: 'Thread', preventDefault: true, displayOrder: 0.5 },
    reply: {
      description: 'Reply',
      bindings: ['R'],
      section: 'Thread',
      hint: 'Opens the reply box (or the kept draft) with the caret in it. From a file too.',
      preventDefault: true,
      displayOrder: 0,
    },
    send: {
      // The reply box's and compose's own keydown (Thread.tsx, ComposeDialog.tsx) match this binding, and so does
      // Thread.tsx's handler for the closed foot's Send (from any focus in the thread), the full-screen composer's card,
      // the Reviews stack view's Reply box (pulls/PullsPage.tsx), and a PR's new thread (pulls/PullThreadStart.tsx).
      // A coordinator's chat also sends on a plain Enter from its box, as Ask does (`isSendEnter`): the box's own key,
      // not a binding here, since a registered Enter would act from anywhere in the thread.
      description: 'Send',
      bindings: ['Mod+Enter'],
      section: 'Thread',
      hint: 'Anywhere in an open thread where Send shows (your picks, a note, the reply box), in a new message, and in a pull request’s Reply under Reviews. In a coordinator’s chat Enter sends from its box too. Not while a menu or dialog is open.',
      preventDefault: true,
      displayOrder: 1,
    },
    // J / K are threads, Shift+J / Shift+K messages (approval "inbox-keyboard-shortcuts", J/K swap addendum
    // 2026-10-27: the owner moves between threads far more often than between messages; Gmail and Superhuman agree).
    nextThread: {
      // App.tsx: the list's order as shown, folded Quiet left out; no wrap; replaces the thread in history. With no
      // thread open, J / K move along the list's rows as ↓ ↑ do (nothing opens).
      description: 'Next thread',
      bindings: ['J'],
      section: 'Thread',
      hint: 'With a thread open, the one below opens as Enter opens it; Back still goes to the list. Else the next row.',
      preventDefault: true,
      displayOrder: 2,
    },
    previousThread: {
      description: 'Previous thread',
      bindings: ['K'],
      section: 'Thread',
      preventDefault: true,
      displayOrder: 3,
    },
    nextMessage: {
      description: 'Next message',
      bindings: ['Shift+J'],
      section: 'Thread',
      hint: 'From the list too: focus moves into the open thread.',
      preventDefault: true,
      displayOrder: 3.1,
    },
    previousMessage: {
      description: 'Previous message',
      bindings: ['Shift+K'],
      section: 'Thread',
      preventDefault: true,
      displayOrder: 3.2,
    },
    firstNew: {
      description: 'First new message',
      bindings: ['N'],
      section: 'Thread',
      preventDefault: true,
      displayOrder: 4,
    },
    openNewest: {
      description: 'Open the newest file',
      bindings: ['O'],
      section: 'Thread',
      hint: 'In the view you last chose; then ] and [ step through the others.',
      preventDefault: true,
      displayOrder: 5,
    },
    artifacts: {
      // Thread.tsx: the header's Artifacts button (approval "inbox-keyboard-keys-2026-11-07", item 1). O's sibling.
      description: 'Artifacts: every file in the thread',
      bindings: ['Shift+O'],
      section: 'Files',
      hint: 'Opens the grid, and again goes back to the thread. Arrow keys move between its tiles.',
      preventDefault: true,
      displayOrder: 5.1,
    },
    openItems: {
      // Thread.tsx: the same list the "N open questions" button opens, with focus on its first row. Only where that
      // button shows; with the list open, Q is the menu's type-ahead (guards.ts: a key from inside a menu is its own).
      description: 'Open questions and action items',
      bindings: ['Q'],
      section: 'Thread',
      hint: 'Opens the list of what is still open in this thread; then ↑ ↓ and Enter jump to one. Only where its button shows.',
      preventDefault: true,
      displayOrder: 5.5,
    },
    fullScreen: {
      // Thread.tsx: never saved as the view files open in (only the Full screen button is a choice).
      description: 'Full screen',
      bindings: ['F'],
      section: 'Thread',
      hint: 'The open file, else the newest one. F again, or Escape, goes back.',
      preventDefault: true,
      displayOrder: 6,
    },
    messageMenu: {
      // CopyMenus.tsx MessageMenu: a message's ⋯ menu from its head (the context-menu key too), as rows and cards.
      description: 'Message menu',
      bindings: ['Shift+F10'],
      section: 'Thread',
      displayOrder: 8,
    },
    close: {
      // App.tsx: a guided review, then the Artifacts view, then full screen, then the thread.
      description: 'Close, one layer at a time',
      bindings: ['Escape'],
      section: 'Everywhere',
      displayOrder: 9,
    },
  },
});
