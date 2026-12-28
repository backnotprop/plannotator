/**
 * What the window says of a new thread's form that another thread took the pane from (app/useDraftThreads.ts): its Send
 * did not go, or the Inbox did not take its words. The form is still there with all of it; Reopen puts it back.
 */
import type { InboxToastModel } from '../components/Toast';

type Toast = Omit<InboxToastModel, 'id'>;

/** Long enough to read and reach Reopen, as a held Send's Cancel (heldLaunch.ts). */
export const AWAY_TOAST_MS = 12_000;

/** The form's own words for the refusal; away from it, one that does not say so starts with what happened. */
const refusedWords = (reason: string): string => (/\b(not|nothing) (was )?sent\b/i.test(reason) ? reason : `Not sent. ${reason}`);

export const notSentToast = (reason: string, onReopen: () => void): Toast => ({ icon: 'warn', lead: refusedWords(reason), wrap: true, action: { label: 'Reopen', onPress: onReopen } });

export const notSavedToast = (reason: string, onReopen: () => void): Toast => ({ icon: 'warn', lead: 'Draft not saved', detail: reason, wrap: true, action: { label: 'Reopen', onPress: onReopen } });
