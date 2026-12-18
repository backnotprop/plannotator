import type { RefObject } from 'react';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { inboxDecisionShortcuts } from '../shortcuts/decision.shortcuts';
import { hasCommandModifier, isComposingKey, isEditableTarget, keyTarget, singleKeysLive } from '../shortcuts/guards';

/**
 * The control a decision key presses on the card in view, or null when the key is not the dialog's: typed into a
 * field, held down, Enter on a button or link (its own press), or a viewer, prototype or menu over the card.
 * Focus anywhere in the dialog counts, the card's title included, and so does none (a click on blank space).
 */
export function decisionKeyTarget(dialog: HTMLDialogElement | null, event: KeyboardEvent, layered: boolean): HTMLElement | null {
  if (!dialog?.open || layered || event.defaultPrevented || event.repeat || isComposingKey(event) || hasCommandModifier(event) || event.shiftKey) return null;
  const from = keyTarget(event);
  if (from && from !== document.body && !dialog.contains(from)) return null;
  if (isEditableTarget(from) || from?.closest('[role="menu"], [role="listbox"]')) return null;
  const card = dialog.querySelector('[data-decision-card]');
  if (event.key === 'Enter') {
    if (from?.closest('button, a, summary, [role="menuitem"]')) return null;
    return card?.querySelector<HTMLElement>('[data-decision-question] [data-question-accept]') ?? dialog.querySelector<HTMLElement>('[data-decision-send]:not(:disabled)');
  }
  if (!singleKeysLive(undefined, { onTouchPhone: true })) return null;
  return card?.querySelectorAll<HTMLElement>('[data-decision-question] [data-question-control]:not(:disabled)')[Number(event.key) - 1] ?? null;
}

/** 1–9 pick the card's choice of that number; Enter takes its Accept recommended while nothing is picked, else sends. */
export function useDecisionKeys(dialogRef: RefObject<HTMLDialogElement | null>, layered: boolean): void {
  const press = (event: KeyboardEvent) => decisionKeyTarget(dialogRef.current, event, layered);
  useShortcutScope({
    scope: inboxDecisionShortcuts,
    handlers: {
      pick: { when: (event) => press(event) !== null, handle: (event) => press(event)?.click() },
      accept: { when: (event) => press(event) !== null, handle: (event) => press(event)?.click() },
    },
  });
}
