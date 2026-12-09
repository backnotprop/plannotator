/**
 * A file the agent asked the person to approve (send_message's `approval`; `InboxAttachmentState.approval`): the
 * guided review's own verdict control in the file's header, before × (`AttachmentApproval`), and in full screen's bar
 * (`phone`: the primary only, as the review's phone row). Approve, or Send Feedback once the person commented on the
 * file; the caret's choices are the review's. The verdict is the person's reply to the file's message, its words
 * made as a review verdict's are (core `inboxAttachmentVerdictWords`), the file's comments after them, and the bytes
 * the pane drew named by their digest: the Inbox refuses it when the file changed since (#4434's check), with words
 * the person reads here. After the verdict the header says a quiet "Approved". Any other file: nothing.
 */
import { useCallback, useMemo, useRef, useState } from 'react';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { inboxAttachmentVerdictWords } from '@plannotator/core/inbox-review';
import { DecisionControl, type DecisionHandler } from '@plannotator/ui/components/DecisionControl';
import { buildDecisionSpec, type DecisionActionId } from '@plannotator/ui/utils/decisionSpec';
import { inboxApi, InboxApiError, type AttachmentView } from '../api';
import { attachmentFeedback } from '../attachments';
import { Icon } from '../icons';
import { clearReviewNotes, readReviewNotes, saveReviewNotes, VerdictKeys, verdictOf } from '../reviewVerdict';

/** The digest of the bytes the pane drew: a text file's view names its own; any other kind, the version shown. */
export function approvalDigest(attachment: InboxAttachmentState, version: 'current' | 'sent', view: Pick<AttachmentView, 'content_sha256' | 'attachment'> | null): string | null {
  if (view) return view.content_sha256 ?? view.attachment.current?.sha256 ?? null;
  return version === 'sent' ? attachment.sent_sha256 : (attachment.current?.sha256 ?? null);
}

/** The person's comments on this file that wait for a Send: they ride the verdict. */
export function approvalComments(records: readonly InboxAnnotationRecord[], attachment: Pick<InboxAttachmentState, 'id'>): InboxAnnotationRecord[] {
  return records.filter((record) => record.attachment_id === attachment.id && !record.guide && !record.message && !record.live);
}

const NOTES = (id: string) => `approval:${id}`;

export function AttachmentApproval({
  attachment,
  version,
  view,
  records,
  projectRoot,
  readOnly,
  phone = false,
}: {
  attachment: InboxAttachmentState;
  version: 'current' | 'sent';
  view: AttachmentView | null;
  records: readonly InboxAnnotationRecord[];
  projectRoot: string;
  readOnly: boolean;
  /** Full screen's bar: the primary only. */
  phone?: boolean;
}) {
  const [sending, setSending] = useState(false);
  const [went, setWent] = useState<'approved' | 'changes_requested' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>(() => readReviewNotes(NOTES(attachment.id)));
  const keys = useRef(new VerdictKeys());
  const comments = useMemo(() => approvalComments(records, attachment), [records, attachment]);
  const digest = approvalDigest(attachment, version, view);
  const waiting = attachment.approval === 'waiting' && went === null;

  const send = useCallback(
    async (id: DecisionActionId, note?: string) => {
      if (sending || !digest) return;
      const plan = verdictOf(id, comments.length > 0);
      const carried = plan.withComments && !plan.discard ? comments : [];
      setSending(true);
      setError(null);
      try {
        if (plan.discard) for (const record of comments) await inboxApi.removeAnnotation(record.id);
        const words = [inboxAttachmentVerdictWords(plan.verdict, attachment.name, carried.length), note?.trim() ?? ''].filter((part) => part !== '').join('\n\n');
        const texts = new Map(view ? [[`${attachment.id}\0${view.version}`, view.text] as const] : []);
        const feedback = carried.length > 0 ? attachmentFeedback(carried, [attachment], texts, projectRoot) : '';
        const input = {
          words,
          questions: [],
          ...(feedback ? { feedback, annotation_ids: carried.map((record) => record.id) } : {}),
          attachment_verdict: { attachment_id: attachment.id, sha256: digest, verdict: plan.verdict },
        };
        await inboxApi.reply(attachment.message_id, { idempotency_key: keys.current.keyFor(input), ...input });
        keys.current.done();
        clearReviewNotes(NOTES(attachment.id));
        setNotes({});
        setWent(plan.verdict);
      } catch (cause) {
        setError(cause instanceof InboxApiError || cause instanceof Error ? cause.message : 'Your verdict was not sent.');
        // The file changed since it was drawn: the thread's files read again, so the pane draws this version.
        if (cause instanceof InboxApiError && cause.code === 'attachment_version_changed') window.dispatchEvent(new Event('focus'));
      } finally {
        setSending(false);
      }
    },
    [sending, digest, comments, attachment, view, projectRoot],
  );
  const changeNotes = useCallback(
    (next: Record<string, string>) => {
      setNotes(next);
      saveReviewNotes(NOTES(attachment.id), next);
    },
    [attachment.id],
  );
  const spec = useMemo(() => {
    const built = buildDecisionSpec({ app: 'review', gate: true, count: comments.length, hasFeedback: comments.length > 0, approvalNotesSupported: true });
    // No native title on the primary (the Inbox's own tips only).
    return { ...built, primary: { ...built.primary, title: '' } };
  }, [comments.length]);
  const handlers = useMemo<Record<DecisionActionId, DecisionHandler>>(
    () => ({
      primary: () => void send('primary'),
      'note-with-approval': (note) => void send('note-with-approval', note),
      'request-changes': (note) => void send('request-changes', note),
      'note-with-feedback': (note) => void send('note-with-feedback', note),
      'approve-with-notes': () => void send('approve-with-notes'),
      'discard-and-finish': () => void send('discard-and-finish'),
    }),
    [send],
  );

  const approved = went === 'approved' || (went === null && attachment.approval === 'approved');
  if (approved) {
    return (
      <span className="ib-apv-done" role="status" data-approval-done="">
        <Icon name="check" size={14} />
        Approved
      </span>
    );
  }
  if (!waiting || readOnly) return null;
  const alert = error ? (
    <span className="ib-apv-err" role="alert" data-approval-error="">
      {error}
    </span>
  ) : null;
  if (phone) {
    const feedback = comments.length > 0;
    return (
      <>
        {alert}
        <button type="button" className="ib-apv-phone" disabled={sending || !digest} onClick={() => void send('primary')} data-approval-primary="">
          <Icon name={feedback ? 'send' : 'check'} size={15} />
          {feedback ? 'Send feedback' : 'Approve'}
        </button>
      </>
    );
  }
  return (
    <>
      {alert}
      <span className="ib-rv-decide" data-approval-decision="">
        <DecisionControl spec={spec} handlers={handlers} busy={sending || !digest} isLoading={sending} labelBreakpoint="md" drafts={notes} onDraftsChange={changeNotes} />
      </span>
    </>
  );
}
