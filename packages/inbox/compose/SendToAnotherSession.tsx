import { useEffect, useId, useRef, useState } from 'react';
import { InboxApiError, inboxApi, type LiveSessionsModel } from '../api';
import { HostMark, Icon } from '../icons';
import { shortLabel } from '../sessionLabels';
import { busyWord, hostLabel, startedLine } from './model';
import { useHeldWrite } from '../components/heldWrite';

/** The longest label the Send button names, in characters; cut in the middle past it, so the button stays one line on a phone. */
const SEND_LABEL_MAX = 24;

/** After a move: the moved message's delivery line, else the thread's heading; never the page. */
function focusAfterMove(messageId: string): void {
  const target = () =>
    document.querySelector<HTMLElement>(`[data-message-article="${CSS.escape(messageId)}"] [data-delivery]`) ?? document.querySelector<HTMLElement>('.ib-pane .ib-subject');
  const attempt = (left: number) => {
    const el = target();
    if (el?.isConnected) {
      el.focus();
      if (document.activeElement === el) return;
    }
    // The thread re-renders after the move; try again on the next tasks for a moment.
    if (left > 0) setTimeout(() => attempt(left - 1), 16);
  };
  attempt(20);
}

/**
 * "Send to another session" (compose): a message of the person's that the
 * session it was addressed to never took, because that session stopped. It
 * moves the same message to another live session of the thread's project
 * (`POST /api/inbox/messages/:id/to`). Nothing moves on its own; a session
 * that comes back with the same id (a resume) still gets it until then.
 *
 * The choice is the ended-session reply's radio rows (ReplyRoute's
 * `RouteChoice` look): one radio group of the live sessions, arrows move the
 * selection, Enter or the primary moves the message, Esc or Cancel closes it.
 */
export function SendToAnotherSession({
  messageId,
  stuck = false,
  ended,
  taken = [],
  project,
  live,
  onReload,
  onMoved,
  disabled = false,
  onBusy,
}: {
  messageId: string;
  /** That session's connection took it and stopped while delivering it: a resumed session does not get it either. */
  stuck?: boolean;
  ended: { host: string; session: string };
  /** The sessions that already took this message through a tag: moving it to one would deliver it twice. */
  taken?: readonly string[];
  project: string;
  live: LiveSessionsModel | null;
  onReload: () => Promise<unknown>;
  onMoved: () => Promise<void>;
  /** Another write for this message is on its way (the saved line's Resume starting): busy, as during its own move. */
  disabled?: boolean;
  /** Told whether a move is on its way (the saved line keeps Resume busy meanwhile). */
  onBusy?: (busy: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const held = useHeldWrite(setError); // a move held for the thread's linked computer: a status until it confirms
  const [busy, setBusy] = useState(false);
  const openRef = useRef<HTMLButtonElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const name = `ib-readdress-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const running = (live?.sessions ?? []).filter((s) => s.session !== ended.session);
  const endedOff = (live?.sessions ?? []).some((s: { session: string; inbox_off?: true }) => s.session === ended.session && s.inbox_off === true) || (live?.asker?.session === ended.session && live.asker.connection?.inbox_off === true);
  const others = running.filter((s) => !taken.includes(s.session));
  // The selection stays on its session across re-reads; one that left falls back to the first.
  const chosen = others.find((s) => s.session === selected) ?? others[0] ?? null;
  // Two sessions with one label (a label is display only, and a session can name itself like another): each of
  // them says its agent before the label, so the rows and the button never read alike for two different targets.
  const labelKey = (label: string | undefined) => (label ? label.trim().toLowerCase() : null);
  const shared = new Set(
    others
      .map((s) => labelKey(s.label))
      .filter((key, index, keys): key is string => key !== null && keys.indexOf(key) !== index),
  );
  const agentFirst = (label: string | undefined, host: string, runtime: unknown) => (shared.has(labelKey(label) ?? '') ? `${hostLabel(host, runtime)} · ` : '');

  useEffect(() => {
    if (!open) return;
    void onReload();
    // onReload once per open.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  // Opening puts focus on the selected radio (or the form's first control).
  useEffect(() => {
    if (!open) return;
    const form = formRef.current;
    (form?.querySelector<HTMLElement>('input[type=radio]:checked') ?? form?.querySelector<HTMLElement>('button'))?.focus();
  }, [open, others.length > 0]);

  const moving = busy || held.waiting;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => onBusy?.(moving), [moving]);

  const close = () => {
    setOpen(false);
    // A move still on its way keeps its status for the next open (Send stays busy there until it lands).
    setError((line) => (held.isHeld(line) ? line : null));
    requestAnimationFrame(() => openRef.current?.focus());
  };

  const move = async () => {
    // Enter on a session's radio presses it too: never a second move while one is busy or on its way.
    if (!chosen || busy || held.waiting || disabled) return;
    setBusy(true);
    setError(null);
    try {
      await inboxApi.readdress(messageId, { host: chosen.host, session: chosen.session });
      setOpen(false);
      await onMoved();
      // The choice goes with the move: focus goes to the message's delivery line, else the thread's heading.
      focusAfterMove(messageId);
    } catch (cause) {
      // The session is there after all: said here, and the thread's line, read again, may take this form away.
      if (cause instanceof InboxApiError && cause.code === 'session_still_live') {
        setError(cause.message);
        await onMoved();
        if (!formRef.current) focusAfterMove(messageId);
        return;
      }
      // Held for the linked computer: a status where the error goes, Send kept busy; once it took it, moved.
      if (held.say(cause, 'It was not moved; try again.', { delivered: () => void onMoved().then(() => setOpen(false)) })) return;
      void onReload();
    } finally {
      setBusy(false);
    }
  };

  // Every live session already has it: there is nowhere to move it, and "no other session is running" would be false.
  if (!open && running.length > 0 && others.length === 0) return null;

  return (
    <div className="ib-readdress" data-readdress="">
      {!open && (
        <button type="button" ref={openRef} className="ib-btn ib-sm" aria-expanded={false} disabled={disabled} onClick={() => setOpen(true)} data-readdress-open="">
          <Icon name="forward" size={14} />
          Send to another session
        </button>
      )}
      {open && (
        <form
          ref={formRef}
          className="ib-routeform"
          data-readdress-choice=""
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            // Marked used, so the window's own Esc (close the thread) leaves it alone.
            event.preventDefault();
            close();
          }}
          onSubmit={(event) => {
            event.preventDefault();
            void move();
          }}
        >
          <fieldset className="ib-route">
            <legend>Send it to another session</legend>
            {others.length === 0 ? (
              <p className="ib-why">
                {stuck
                  ? `No other session is running in ${project}. It waits here until you send it to one.`
                  : endedOff
                    ? `No other session is running in ${project}. It waits here and goes in when the Inbox is turned back on in that session.`
                    : `No other session is running in ${project}. It waits here; a resumed session still gets it.`}
              </p>
            ) : (
              <div className="ib-gl">Live sessions in {project}</div>
            )}
            {others.map((session) => (
              <label className="ib-opt" key={session.session} data-readdress-session={session.session}>
                <input
                  type="radio"
                  name={name}
                  value={session.session}
                  checked={chosen?.session === session.session}
                  onChange={() => setSelected(session.session)}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter') return;
                    event.preventDefault();
                    void move();
                  }}
                />
                <HostMark host={session.host} agent={session.session} />
                {session.label ? (
                  // A named session (issue #2450): its label on top, cut with "…" (the whole of it on hover), the agent under it.
                  <span className="ib-opt-txt">
                    <span className="ib-t" data-session-label="" title={`${agentFirst(session.label, session.host, session.runtime)}${session.label}`}>
                      {agentFirst(session.label, session.host, session.runtime)}
                      <bdi>{session.label}</bdi>
                    </span>
                    <span className="ib-d">
                      {hostLabel(session.host, session.runtime)} · {startedLine(session)}
                      {busyWord(session) && ` · ${busyWord(session)}`}
                    </span>
                  </span>
                ) : (
                  <span>
                    <span className="ib-t">
                      {hostLabel(session.host, session.runtime)} · {startedLine(session)}
                    </span>
                    {busyWord(session) && <span className="ib-d">{busyWord(session)}</span>}
                  </span>
                )}
              </label>
            ))}
          </fieldset>
          {held.view(error, (text) => (
            <div className="ib-error ib-route-error" role="alert">
              {text}
            </div>
          ))}
          <div className="ib-acts ib-route-acts">
            {chosen && (
              <button type="submit" className="ib-btn ib-pri" disabled={busy || held.waiting || disabled} data-readdress-send="">
                <Icon name="send" size={15} />
                {chosen.label ? (
                  // One flex item, so the button's gap does not open between "Send to" and the label.
                  <span>
                    Send to {agentFirst(chosen.label, chosen.host, chosen.runtime)}
                    <bdi>{shortLabel(chosen.label, SEND_LABEL_MAX)}</bdi>
                  </span>
                ) : (
                  <>Send to {hostLabel(chosen.host, chosen.runtime)}</>
                )}
              </button>
            )}
            <button type="button" className="ib-btn ib-ghost" onClick={close}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
