import { useState } from 'react';
import { inboxSavedResume, type InboxMessageWire, type InboxThread } from '@plannotator/core/inbox-types';
import { post, type LiveSessionsModel } from '../api';
import { Icon } from '../icons';
import { inboxUrl, machineOf } from '../inboxUrl';
import type { DeliveryLine } from '../deliveryLine';
import { useHeldWrite } from '../components/heldWrite';
import { TakeBackButton } from '../components/Undelivered';
import { SendToAnotherSession } from './SendToAnotherSession';

/** The launch a saved reply in this thread put on to resume `session`, not taken yet (starting, or it failed), or null. */
export function savedResumeOf(thread: InboxThread, session: string): InboxMessageWire | null {
  return thread.messages.find((m) => inboxSavedResume(m.launch) && m.launch!.adopted_session === session && !m.to && !m.launch!.deleted_at) ?? null;
}

/**
 * The saved line (approval "resume-on-reply", option B, 2026-11-28): a person's reply saved for a session that ended,
 * drawn as one quiet card for every agent (`card`): the words with Take back at their end, as the plain line has them,
 * then Send to another session. Where that session's agent on the thread's computer resumes a session it never started
 * (`resumable`, from the launch block's `adopts`; OpenCode), "Resume <agent>" sits before Send: one press brings that
 * same session back (`POST /api/inbox/messages/:id/resume`, on the computer the thread lives on), and it takes the
 * reply. One thing at a time: while Resume starts, Send and Take back are busy, and while either is on its way, Resume
 * is. A start that failed says why in the run line's words, and every button works again. A reply its session took and
 * will never deliver (`card` false): Send to another session alone, as before.
 */
export function SavedLine({
  card,
  message,
  delivered,
  name,
  ended,
  taken,
  thread,
  live,
  resumable,
  takeBack,
  onReload,
  onMoved,
}: {
  card: boolean;
  message: InboxMessageWire;
  delivered: DeliveryLine;
  /** Who the saved line names ("Saved for OpenCode."): the button and a failed start's words name the same. */
  name: string;
  ended: { host: string; session: string };
  taken: readonly string[];
  thread: InboxThread;
  live: LiveSessionsModel | null;
  resumable: boolean;
  /** The reply's Take back, when it is offered, and whether a take-back (or Send now) is on its way. */
  takeBack: { busy: boolean; press: () => void } | null;
  onReload: () => Promise<unknown>;
  onMoved: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pressing, setPressing] = useState(false);
  const [moving, setMoving] = useState(false);
  const held = useHeldWrite(setError); // a press held for the thread's linked computer: a status until it lands there
  const pending = savedResumeOf(thread, ended.session);
  const failed = pending?.launch?.error ?? null;
  // Busy at once and until the session took the reply: the press, a write held for that computer, a start under way.
  const resuming = pressing || held.waiting || (!!pending && !failed);
  const others = resuming || !!takeBack?.busy;
  const send = (
    <SendToAnotherSession messageId={message.id} stuck={delivered.stuck === true} ended={ended} taken={taken} project={thread.project.name} live={live} onReload={onReload} onMoved={onMoved} disabled={card && resuming} onBusy={setMoving} />
  );
  if (!card) return send;
  const press = async () => {
    if (resuming || moving || takeBack?.busy) return;
    setPressing(true);
    setError(null);
    try {
      await post(inboxUrl(`/messages/${encodeURIComponent(message.id)}/resume`, undefined, machineOf(message.id)), {});
      await onMoved();
    } catch (cause) {
      if (!held.say(cause, 'That did not work; try again.', { delivered: () => void onMoved() })) void onMoved();
    } finally {
      setPressing(false);
    }
  };
  // A start that failed: the run line's own words for it, and the reply is still saved here.
  const line = error ?? (failed && !pressing ? `${name} didn't start. ${failed.text} Your message is kept.` : null);
  return (
    <div className="ib-delivered ib-undl" data-delivery={delivered.state} data-saved-ended="" tabIndex={-1}>
      <span className="ib-saved-line">
        <span className="ib-dl-main">
          <Icon name="clock" size={14} />
          <span className="ib-dl-text">{delivered.text}</span>
        </span>
        {takeBack && <TakeBackButton busy={takeBack.busy || resuming} onPress={takeBack.press} />}
      </span>
      <span className="ib-dl-acts ib-saved-acts">
        {resumable && (
          <button type="button" className="ib-btn ib-sm" disabled={others || moving} aria-busy={resuming || undefined} onClick={() => void press()} title={`Resume ${name}`} data-resume-saved="">
            {resuming ? <span className="ib-spin" aria-hidden="true" /> : <Icon name="restart" size={14} />}
            <span className="ib-resume-l">
              <span>Resume&nbsp;</span>
              <span className="ib-resume-name">{name}</span>
            </span>
          </button>
        )}
        {send}
      </span>
      {held.view(line, (text) => (
        <p className="ib-error" role="alert" data-resume-error="">
          {text}
        </p>
      ))}
    </div>
  );
}
