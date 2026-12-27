/**
 * A file the agent asked the person to approve (send_message's `approval`; `InboxAttachmentState.approval`): the
 * guided review's own verdict control in the file's header, before × (`AttachmentApproval`), and in full screen's bar
 * (`phone`: the primary only, as the review's phone row). Approve, or Send Feedback once the person commented on the
 * file; the caret's choices are the review's. The verdict is the person's reply to the file's message, its words
 * made as a review verdict's are (core `inboxAttachmentVerdictWords`), the file's comments after them, and the bytes
 * the pane drew named by their digest: the Inbox refuses it when the file changed since (#4434's check), with words
 * the person reads here. After the verdict the header says a quiet "Approved"; a reply held for a linked computer that
 * is away says the thread's own held line until it is sent. A Mark read set the wait aside (`approval_set_aside`):
 * the control stays, so the person can still approve. Any other file: nothing.
 *
 * `approvalParts` is how AttachmentPane mounts it: one control per file (`key`), so a verdict, an error or a note
 * never carries over to the next file stepped to.
 */
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { MachineView, OutboxView } from '@plannotator/core/inbox-wire-models';
import { inboxAttachmentVerdictWords } from '@plannotator/core/inbox-review';
import { DecisionControl, type DecisionHandler } from '@plannotator/ui/components/DecisionControl';
import { buildDecisionSpec, type DecisionActionId } from '@plannotator/ui/utils/decisionSpec';
import { inboxApi, InboxApiError, type AttachmentView } from '../api';
import { attachmentFeedback } from '../attachments';
import { commentPictureUploads } from '../commentPictureFiles';
import { shownThreadFiles, threadFilesStale } from '../data/queries/files';
import { failedCommentWrite, watchCommentWrites, withCommentWrites } from '../commentSaves';
import { heldCommentsVersion, onHeldCommentsChange } from '../heldComments';
import { boxedOf, NOT_SAVED, notSavedWithWhy, ownWrites, removeUnsaved, saveFirst, takeFromBoxes, withUnsaved, type CommentPlace, type ShownComment } from '../unsavedComments';
import { Icon } from '../icons';
import { linkedMachineFacts, machineOf } from '../inboxUrl';
import { outboxLine, outboxPending } from '../machines';
import { clearReviewNotes, readReviewNotes, saveReviewNotes, VerdictKeys, verdictOf } from '../reviewVerdict';
import { useWindowOutbox } from '../windowOutbox';

/** The digest of the bytes the pane drew: a text file's view names its own; any other kind, the version shown. */
export function approvalDigest(attachment: InboxAttachmentState, version: 'current' | 'sent', view: Pick<AttachmentView, 'content_sha256' | 'attachment'> | null): string | null {
  if (view) return view.content_sha256 ?? view.attachment.current?.sha256 ?? null;
  return version === 'sent' ? attachment.sent_sha256 : (attachment.current?.sha256 ?? null);
}

/** The person's comments on this file that wait for a Send: they ride the verdict. */
export function approvalComments<R extends InboxAnnotationRecord>(records: readonly R[], attachment: Pick<InboxAttachmentState, 'id'>): R[] {
  return records.filter((record) => record.attachment_id === attachment.id && !record.guide && !record.message && !record.live);
}

/** The line the review control already shows when a verdict did not go. */
const NOT_SENT = 'Your verdict was not sent.';

/**
 * The header's red line for a verdict that did not go: the Inbox's words for a changed file (or a newer version), the
 * review control's own line for any other refusal of the verdict itself (a store check's wording is not the person's),
 * and the reason as the Inbox gave it otherwise (the connection, the other computer).
 */
export function approvalErrorLine(cause: unknown): string {
  if (!(cause instanceof InboxApiError)) return cause instanceof Error ? cause.message : NOT_SENT;
  if (cause.code === 'attachment_version_changed') return cause.message;
  return cause.field === 'attachment_verdict' ? NOT_SENT : cause.message;
}

const machineFacts = (messageId: string) => linkedMachineFacts(machineOf(messageId) ?? '') as Pick<MachineView, 'name' | 'state'> | null;

const NOTES = (id: string) => `approval:${id}`;

interface ApprovalProps {
  /** The thread's files, and the way to open a newer send of this one. */
  files?: readonly InboxAttachmentState[];
  onOpenNewer?: (file: InboxAttachmentState) => void;
  /** It waited as its view opened, for a host that draws this only at times (a phone's viewer, not under a comment box). */
  waitedBefore?: boolean;
  thread: string | null;
  attachment: InboxAttachmentState;
  version: 'current' | 'sent';
  view: AttachmentView | null;
  records: readonly ShownComment[];
  projectRoot: string;
  readOnly: boolean;
  /** Full screen's bar: the primary only. */
  phone?: boolean;
}

/**
 * The pane's two places for the control, each one per file (`key`): the header's (`head`) and full screen's bar's
 * (`bar`). `takesBar`: on a phone the file waits for a verdict, so Approve takes the bar's room and Pin and Add to your
 * reply live in full screen's ⋯.
 */
export function approvalParts(props: Omit<ApprovalProps, 'phone'>, phone: boolean): { head: ReactNode; bar: ReactNode; takesBar: boolean } {
  return {
    head: <AttachmentApproval key={props.attachment.id} {...props} />,
    bar: <AttachmentApproval key={props.attachment.id} {...props} phone={phone} />,
    takesBar: phone && props.attachment.approval === 'waiting' && !props.readOnly,
  };
}

export function AttachmentApproval({ files, onOpenNewer, waitedBefore = false, thread, attachment, version, view, records, projectRoot, readOnly, phone = false }: ApprovalProps) {
  const [sending, setSending] = useState(false);
  const [went, setWent] = useState<'approved' | 'changes_requested' | null>(null);
  /** The reply is held for the linked computer that owns the thread: not sent yet. */
  const [held, setHeld] = useState<OutboxView | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, string>>(() => readReviewNotes(NOTES(attachment.id)));
  const keys = useRef(new VerdictKeys());
  const place = useMemo<CommentPlace | null>(
    () => (thread ? { thread, attachment: attachment.id, version: version === 'sent' ? attachment.sent_sha256 : 'current', path: attachment.path, message: attachment.message_id } : null),
    [thread, attachment, version],
  );
  const kept = useSyncExternalStore(onHeldCommentsChange, heldCommentsVersion, heldCommentsVersion);
  const comments = useMemo(() => {
    const boxed = place ? boxedOf(place) : [];
    return approvalComments([...records.filter((record) => !boxed.some((one) => one.id === record.id)), ...boxed], attachment);
  }, [records, attachment, place, kept]); // eslint-disable-line react-hooks/exhaustive-deps
  const digest = approvalDigest(attachment, version, view);
  const waiting = attachment.approval === 'waiting' && went === null && held === null;
  const waited = useRef(waitedBefore);
  if (attachment.approval === 'waiting') waited.current = true;

  const outbox = useWindowOutbox();
  // Refused there, or never sent: said here, and the control is back.
  useEffect(() => {
    const now = held && outbox?.get(held.key);
    const line = now && !outboxPending(now) ? outboxLine(now, machineFacts(attachment.message_id)) : null;
    if (line?.tone !== 'failed') return;
    setHeld(null);
    setError(line.text);
  }, [held, outbox, attachment.message_id]);

  const send = useCallback(
    async (id: DecisionActionId, note?: string) => {
      if (sending || !digest) return;
      const plan = verdictOf(id, comments.length > 0);
      let carried: readonly InboxAnnotationRecord[] = plan.withComments && !plan.discard ? comments : [];
      setSending(true);
      setError(null);
      setHeld(null);
      const writes = watchCommentWrites();
      try {
        if (place) takeFromBoxes(place);
        if (plan.discard) {
          for (const record of comments) if ((await (removeUnsaved(record.id) ?? inboxApi.removeAnnotation(record.id))) === false) throw new Error('The comment was not removed.');
        } else if (thread && (plan.withComments || comments.length === 0)) {
          // As a review's verdict: a comment still on its way when it was pressed goes too, and one not saved stops it.
          const ended = await writes.settled();
          const failed = failedCommentWrite(ownWrites(ended, thread), new Set([attachment.id, ...comments.map((record) => record.id)]));
          if (failed) return setError(failed.remove ? 'The comment was not removed.' : NOT_SAVED);
          const ofFile = (all: readonly ShownComment[]) => approvalComments(all, attachment);
          const blocked = await saveFirst(thread, ofFile);
          if (blocked) return setError(notSavedWithWhy(blocked));
          // One held for the linked computer is named too: the outbox sends it first, and the verdict only if it lands.
          carried = ofFile(withUnsaved(thread, withCommentWrites(shownThreadFiles(thread)?.annotations ?? records, ended, thread)));
        }
        const words = [inboxAttachmentVerdictWords(plan.verdict, attachment.name, carried.length), note?.trim() ?? ''].filter((part) => part !== '').join('\n\n');
        const texts = new Map(view ? [[`${attachment.id}\0${view.version}`, view.text] as const] : []);
        const feedback = carried.length > 0 ? attachmentFeedback(carried, [attachment], texts, projectRoot) : '';
        const uploads = commentPictureUploads(carried);
        const input = {
          words,
          questions: [],
          ...(feedback ? { feedback, annotation_ids: carried.map((record) => record.id) } : {}),
          ...(uploads.length > 0 ? { uploads } : {}),
          attachment_verdict: { attachment_id: attachment.id, sha256: digest, verdict: plan.verdict },
        };
        const result = await inboxApi.reply(attachment.message_id, { idempotency_key: keys.current.keyFor(input), ...input });
        keys.current.done();
        clearReviewNotes(NOTES(attachment.id));
        setNotes({});
        if (result.held) setHeld(result.held);
        else setWent(plan.verdict);
      } catch (cause) {
        setError(approvalErrorLine(cause));
        // The file changed since it was drawn: the thread's files read again, so the pane draws this version.
        if (cause instanceof InboxApiError && cause.code === 'attachment_version_changed') threadFilesStale.emit();
      } finally {
        writes.stop();
        setSending(false);
      }
    },
    [sending, digest, comments, records, thread, place, attachment, view, projectRoot],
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

  // The Inbox's word wins once it has one: this press bridges only until then (a newer version reads earlier).
  const approved = attachment.approval === 'approved' || (went === 'approved' && attachment.approval === 'waiting');
  if (approved) {
    return (
      <span className="ib-apv-done" role="status" data-approval-done="">
        <Icon name="check" size={14} />
        Approved
      </span>
    );
  }
  if (held && attachment.approval === 'waiting') return <HeldVerdict held={held} messageId={attachment.message_id} />;
  // It waited here, and now the newer version takes the verdict: the control never leaves without a word.
  const newer = waited.current && !readOnly && went === null && !attachment.approval && files?.filter((one) => one.needs_approval && one.path === attachment.path && one.sent_at > attachment.sent_at).pop();
  if (newer && onOpenNewer) {
    return (
      <span className="ib-apv-err" role="alert" data-approval-error="newer">
        A newer version arrived.{' '}
        <button type="button" className="ib-vlink" onClick={() => onOpenNewer(newer)} data-approval-newer="">Open it</button>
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

/** A verdict held for the linked computer that owns the thread: the thread's own held line ("Sending to Studio…"). */
function HeldVerdict({ held, messageId }: { held: OutboxView; messageId: string }) {
  const line = outboxLine(held, machineFacts(messageId));
  if (!line) return null;
  return (
    <span className="ib-apv-held" role="status" data-approval-held="">
      <Icon name="clock" size={14} />
      {line.text}
    </span>
  );
}
