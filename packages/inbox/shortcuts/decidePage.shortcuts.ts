import { defineShortcutScope } from '@plannotator/ui/shortcuts';

/**
 * The Decide page's two keys (the owner, 2026-12-17: "1–9 pick a choice, Enter accepts it"). They act on that page
 * only, and on nothing but the card showing.
 */
export const inboxDecidePageShortcuts = defineShortcutScope({
  id: 'inbox-decide-page',
  title: 'Decide',
  shortcuts: {
    pick: { description: 'Pick a choice', bindings: ['1', '2', '3', '4', '5', '6', '7', '8', '9'], section: 'Decide', preventDefault: true, displayOrder: 1 },
    accept: { description: 'Accept the picked choice', bindings: ['Enter'], section: 'Decide', preventDefault: true, displayOrder: 2 },
  },
});
