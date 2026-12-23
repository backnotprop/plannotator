import { defineShortcutScope } from '@plannotator/ui/shortcuts';

/**
 * Decision mode's keys (the owner, 2026-12-18: "Keyboard shortcuts need to work in decision mode"), on the card in
 * view only, from wherever focus is in the dialog (decisions/decisionKeys.ts).
 */
export const inboxDecisionShortcuts = defineShortcutScope({
  id: 'inbox-decision',
  title: 'Decide',
  shortcuts: {
    pick: { description: 'Pick a choice', bindings: ['1', '2', '3', '4', '5', '6', '7', '8', '9'], section: 'Decide', preventDefault: true, displayOrder: 1 },
    accept: { description: 'Accept or send', bindings: ['Enter'], section: 'Decide', preventDefault: true, displayOrder: 2 },
  },
});
