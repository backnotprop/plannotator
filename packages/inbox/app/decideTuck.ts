/**
 * Decision mode's way out to the thread and back (approval "inbox-decide-thread-only"): a card's "Open the thread"
 * or a file tucks the dialog into its pill with the thread behind it, and what goes wrong while the dialog is away
 * is said in the window's toast, the thread one press away.
 */
import type { Dispatch, SetStateAction } from 'react';
import type { InboxToastModel } from '../components/Toast';
import type { FileRef } from '../fileRefs';
import { InboxHeldError } from '../api';
import { bringsBack } from '../broughtBack';
import { postTakeBack } from '../data/actions/takeBack';
import type { DecisionAwayNotice, DecisionSent } from '../decisions/DecisionMode';
import { pickAwayWords } from '../data/actions/keptPicks';
import { TAKE_BACK_LABEL, takeBackRefusal } from '../takeBack';
import type { Route } from './route';
import type { DecideSitting } from './useDecideSitting';
import { writeRoute } from './writeRoute';
import { viewerOpenedOver, type DecidePicture } from './decideViewer';

export interface DecideTuckDeps {
  setDecide: Dispatch<SetStateAction<DecideSitting | null>>;
  routeRef: { current: Route };
  decideLanding: { current: { messageId: string; questionKey: string } | null };
  searchLanding: { current: unknown };
}

/**
 * The dialog tucks into its pill and the thread opens behind it: on a question, on a message (no `key`: a card's
 * "N files in this message"), on an attached file, or on a named file.
 */
export function tuckDecide(deps: DecideTuckDeps, threadId: string, fileId?: string | (FileRef & { messageId: string }) | DecidePicture, question?: { messageId: string; key?: string }): void {
  const picture = fileId && typeof fileId !== 'string' && 'picture' in fileId ? fileId : null;
  deps.setDecide((current) => (current ? { ...current, ...(current.globalQueue && { thread: threadId }), tucked: true, file: fileId !== undefined, ...(picture && { viewer: true }) } : current));
  if (picture) {
    viewerOpenedOver(threadId);
    return writeRoute({ page: 'inbox', project: null, thread: threadId, file: { id: picture.picture, version: 'current', focus: picture.focus ?? null, view: 'full', set: picture.set } });
  }
  if (question && !fileId) {
    // A card's "Open the thread": the dialog closes into its pill and the thread (already behind it) lands on that
    // question, its prompt focused. With no question key it lands on the message, as a link to it (`&msg=`) does:
    // unfolded, centred (a tall one at its top), focused and ringed. The same thread replaces the entry, as a search result's landing does,
    // so Back never stops on the same thread twice.
    deps.decideLanding.current = question.key !== undefined ? { messageId: question.messageId, questionKey: question.key } : null;
    deps.searchLanding.current = null;
    const now = deps.routeRef.current;
    const same = now.page === 'inbox' && now.thread === threadId && !now.file && !now.guide;
    writeRoute({ page: 'inbox', project: same ? now.project : null, thread: threadId, msg: question.messageId }, same ? { replace: true } : {});
    return;
  }
  writeRoute({ page: 'inbox', project: null, thread: threadId, file: typeof fileId === 'string' ? { id: fileId, version: 'current', focus: null } : null, ...(fileId && typeof fileId !== 'string' && !('picture' in fileId) ? { ref: fileId } : {}) });
}

/**
 * The toast for a sitting the window no longer shows: a Send that failed after the dialog closed (its answers wait as
 * drafts in the thread), or an answer or a Can't do it's reason whose save failed then (the thread line's own words).
 */
export function decideAwayToast(notice: DecisionAwayNotice): Omit<InboxToastModel, 'id'> {
  const subject = notice.subject ?? 'this thread';
  const lead =
    notice.kind === 'send'
      ? 'A reply was not sent. Your answers wait as drafts in the thread.'
      : notice.kind === 'reason'
        ? `Reason not saved. Your reason in "${subject}" did not reach the Inbox.`
        : pickAwayWords(subject, !!notice.kept);
  return { icon: 'warn', lead, wrap: true, action: { label: 'Open the thread', onPress: () => writeRoute({ page: 'inbox', project: null, thread: notice.threadId }) } };
}

/** The dialog's `onAway`: a Send or a save that fails once the dialog is closed or tucked away, told by the window's toast. */
export const decideAway = (showToast: (toast: Omit<InboxToastModel, 'id'>) => void) => (notice: DecisionAwayNotice) => showToast(decideAwayToast(notice));

/**
 * The dialog's `onSent`: a sitting's one decision went by itself, so the toast offers the thread's own Take back while
 * it shows. Taken back, the answer is a draft again and the dialog opens on it (`sitting`: the one that closed); an
 * agent that has read it keeps it, and the toast says so.
 */
export const decideSent =
  (showToast: (toast: Omit<InboxToastModel, 'id'>) => void, setDecide: DecideTuckDeps['setDecide'], sitting: DecideSitting, refreshDecisions: (fresh?: boolean) => Promise<boolean>) =>
  ({ replyId, decisionId, agent }: DecisionSent) => {
    const takeBack = async () => {
      try {
        await bringsBack(decisionId, postTakeBack(replyId));
        // The held decisions left this one out when it was sent: read again first, or the dialog opens on its end screen.
        // `fresh`: a linked computer's too, which else come as it last gave them.
        await refreshDecisions(true).catch(() => false);
        setDecide((current) => current ?? { ...sitting, tucked: false, start: decisionId, startNonce: sitting.startNonce + 1 });
        showToast({ icon: 'check', lead: 'Taken back', detail: `${agent} never got it` });
      } catch (error) {
        showToast({ icon: 'warn', lead: error instanceof InboxHeldError ? error.message : takeBackRefusal(error, agent), wrap: true });
      }
    };
    showToast({ icon: 'check', lead: `Sent to ${agent}`, action: { label: TAKE_BACK_LABEL, onPress: () => void takeBack() } });
  };
