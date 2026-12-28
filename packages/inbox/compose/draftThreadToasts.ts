/**
 * What the window says of a new thread's form that another thread took the pane from (app/useDraftThreads.ts): its Send
 * did not go, or the Inbox did not take its words. The form is still there with all of it; Reopen puts it back. A
 * problem, so it stays until it is closed, or the form is open again or gone (useDraftThreads.ts).
 */
import type { InboxToastModel } from '../components/Toast';
import { heldWords, type HeldWhy } from './heldForms';

type Toast = Omit<InboxToastModel, 'id'>;

export const heldToast = (why: HeldWhy, onReopen: () => void): Toast => ({
  icon: 'warn',
  ...(why.lead === 'Not sent' ? { lead: heldWords(why) } : { lead: 'Draft not saved', detail: why.reason }),
  wrap: true,
  action: { label: 'Reopen', onPress: onReopen },
});
