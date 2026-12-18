import { defineShortcutScope } from '@plannotator/ui/shortcuts';

/**
 * Decision mode's two keys (the owner, 2026-12-17: "1–9 pick a choice, Enter accepts it"; 2026-12-18: they work
 * there). They act on the card in view only, from wherever focus is in the dialog (decisions/decisionKeys.ts). Not in
 * inboxShortcutRegistry yet: that puts them on the ? map and in the approved single keys, which is the owner's call.
 */
export const inboxDecisionShortcuts = defineShortcutScope({
  id: 'inbox-decision',
  title: 'Decide',
  shortcuts: {
    pick: { description: 'Pick a choice', bindings: ['1', '2', '3', '4', '5', '6', '7', '8', '9'], section: 'Decide', preventDefault: true, displayOrder: 1 },
    accept: { description: 'Send, or accept the recommended choice', bindings: ['Enter'], section: 'Decide', preventDefault: true, displayOrder: 2 },
  },
});
