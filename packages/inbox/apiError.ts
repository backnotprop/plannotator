/**
 * The Inbox's refusal error and its answer reader: in ui with the reply box's controller
 * (inbox-thread/reply/apiError.ts). One class for both packages, so `instanceof InboxApiError` holds everywhere.
 */
export { ANSWERED_IN_REPLY_LINE, InboxApiError, readJson, refusalWords } from '@plannotator/ui/components/inbox-thread/reply';
