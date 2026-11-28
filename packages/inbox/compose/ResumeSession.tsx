import { useState, type ReactNode } from 'react';
import type { InboxMessageWire, InboxThread } from '@plannotator/core/inbox-types';
import { post, type LiveSessionsModel } from '../api';
import { Icon } from '../icons';
import { inboxUrl, machineOf } from '../inboxUrl';
import type { DeliveryLine } from '../deliveryLine';
import type { ReplyStart } from '../thread/replyStart';
import { useHeldWrite } from '../components/heldWrite';
import { SendToAnotherSession } from './SendToAnotherSession';

/**
 * Which look the saved line takes when its agent can be resumed (the owner picks from the pictures): `card`, the quiet
 * band a reply that can't go in sooner already has (`.ib-undl[data-stuck]`: icon, card background, the buttons under
 * the words), or `band`, the waiting reply's band (`.ib-undl`: tinted, the buttons beside the words).
 */
export const SAVED_LINE_LOOK: 'card' | 'band' = 'card';

/** The launch a saved reply in this thread put on to resume `session`, not taken yet (starting, or it failed), or null. */
export function savedResumeOf(thread: InboxThread, session: string): InboxMessageWire | null {
  return thread.messages.find((m) => !!m.launch && m.launch.adopted_session === session && !m.launch.session_ref && !m.to && !m.launch.deleted_at) ?? null;
}

/**
 * The saved line (approval "resume-on-reply", option B, 2026-11-28): a person's reply saved for a session that ended.
 * Where that session's agent on the thread's computer resumes a session it never started (`resume`, from the launch
 * block's `adopts`; OpenCode), the line is a card with "Resume <agent>" beside Send to another session: one press
 * brings that same session back (`POST /api/inbox/messages/:id/resume`, on the computer the thread lives on), and it
 * takes the reply. Busy from the press until it took it; a start that failed says why in the run line's words, and both
 * buttons work again. Anywhere else (`card` false): Send to another session alone, as before.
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
  resume,
  takeBack,
  onReload,
  onMoved,
}: {
  card: boolean;
  message: InboxMessageWire;
  delivered: DeliveryLine;
  /** Who the saved line names ("Saved for OpenCode."): the button names the same. */
  name: string;
  ended: { host: string; session: string };
  taken: readonly string[];
  thread: InboxThread;
  live: LiveSessionsModel | null;
  resume: ReplyStart | null;
  takeBack: ReactNode;
  onReload: () => Promise<unknown>;
  onMoved: () => Promise<void>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pressing, setPressing] = useState(false);
  const held = useHeldWrite(setError); // a press held for the thread's linked computer: a status until it lands there
  const send = <SendToAnotherSession messageId={message.id} stuck={delivered.stuck === true} ended={ended} taken={taken} project={thread.project.name} live={live} onReload={onReload} onMoved={onMoved} />;
  if (!card || !resume) return send;
  const pending = savedResumeOf(thread, ended.session);
  const failed = pending?.launch?.error ?? null;
  // Busy at once and until the session took the reply: the press, a write held for that computer, a start under way.
  const busy = pressing || held.waiting || (!!pending && !failed);
  const agent = resume.row.label;
  const press = async () => {
    if (busy) return;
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
  const line = error ?? (failed && !pressing ? `${agent} didn't start. ${failed.text} Your message is kept.` : null);
  return (
    <div className="ib-delivered ib-undl" data-saved-look={SAVED_LINE_LOOK} data-delivery={delivered.state} data-saved-ended="" tabIndex={-1}>
      <span className="ib-dl-main">
        <Icon name="clock" size={14} />
        <span className="ib-dl-text">{delivered.text}</span>
      </span>
      <span className="ib-dl-acts ib-saved-acts">
        <button type="button" className="ib-btn ib-sm" disabled={busy} aria-busy={busy || undefined} onClick={() => void press()} data-resume-saved="">
          <Icon name="restart" size={14} />
          <span className="ib-resume-l">Resume {name}</span>
        </button>
        {send}
        {takeBack}
      </span>
      {held.view(line, (text) => (
        <p className="ib-error" role="alert" data-resume-error="">
          {text}
        </p>
      ))}
    </div>
  );
}
