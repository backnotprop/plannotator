import { useEffect, useRef } from 'react';
import { Icon } from '../icons';
import { Modal } from './Updates';
import type { TurnOnResult } from '../notify';
import { browserName } from '../notifyStatus';
import { turnOnTriedText, useTurnOnAsk } from './turnOnAsk';

/**
 * What the notification line says: nothing when notifications are on (or the
 * browser has none), else what needs fixing. Derived the way Settings reads
 * them: the browser's answer first, then the Inbox's switch.
 */
export type NotificationLine = 'on' | 'not-allowed' | 'off' | 'blocked';

export function notificationLine(enabled: boolean, permission: NotificationPermission | 'unsupported'): NotificationLine {
  if (permission === 'unsupported') return 'on';
  if (permission === 'denied') return 'blocked';
  if (!enabled) return 'off';
  return permission === 'granted' ? 'on' : 'not-allowed';
}

export interface SoundIntroDialogProps {
  line: NotificationLine;
  playing: boolean;
  onPlay: () => void;
  /** Allow (not allowed) or Turn on (off): the browser's own prompt when it has not decided (notify.ts `setEnabled`, settling with what came of it). */
  onTurnOnNotifications: () => Promise<TurnOnResult | void> | void;
  onKeep: () => void;
  onTurnOff: () => void;
}

/**
 * The one-time dialog after the update that brings the sound (design of
 * record: .product/approved/inbox-sound/, kept privately). A title with Play,
 * one sentence, a notification line only when something needs fixing, and
 * Turn it off · Keep it on. Keep it on has the first focus, Escape and the
 * backdrop keep it on, and Tab stays inside. No entrance motion.
 */
export function SoundIntroDialog({ line, playing, onPlay, onTurnOnNotifications, onKeep, onTurnOff }: SoundIntroDialogProps) {
  const wrap = useRef<HTMLDivElement>(null);
  const shownLine = useRef(line);
  // The line changed under the person (Allow, Block, a change in another tab): focus follows it.
  useEffect(() => {
    if (shownLine.current === line) return;
    shownLine.current = line;
    const dialog = wrap.current?.closest('dialog');
    const target =
      (wrap.current?.querySelector('button') as HTMLElement | null) ??
      (wrap.current?.querySelector('[data-sound-nline]') as HTMLElement | null) ??
      (dialog?.querySelector('[data-sound-keep]') as HTMLElement | null);
    target?.focus();
  }, [line]);
  // Allow / Turn on asks the browser the way the line above the list does: busy, then what came of it, never standing still.
  const [tried, ask] = useTurnOnAsk();
  const unanswered = tried === 'no-answer' || tried === 'unavailable' ? tried : null;
  const turnOnLink = (label: string) => (
    <>
      {unanswered !== 'unavailable' && (
        // aria-disabled, not disabled, while it asks: a disabled button drops keyboard focus to the page.
        <button
          type="button"
          className="ib-lnk"
          aria-busy={tried === 'asking' || undefined}
          aria-disabled={tried === 'asking' || undefined}
          onClick={() => ask(onTurnOnNotifications)}
        >
          {tried === 'asking' ? 'Turning on…' : label}
        </button>
      )}
      {/* Under the line, which stays as it was: what came of the ask. */}
      {unanswered && (
        <span className="ib-nline-said" role="status">
          {turnOnTriedText(unanswered, browserName(), window.location.host)}
        </span>
      )}
    </>
  );

  return (
    <Modal
      labelledBy="ib-sound-title"
      describedBy="ib-sound-desc"
      testId="sound-intro"
      onClose={onKeep}
      ownKeys
      fallbackFocus={pageHeading}
    >
      <div className="ib-dlg-head" data-notif={line}>
        <h2 id="ib-sound-title">The Inbox can ring now</h2>
        <button type="button" className="ib-btn ib-sm" data-sound-play="" onClick={onPlay}>
          <Icon name="play" />
          <span>{playing ? 'Playing…' : 'Play'}</span>
        </button>
      </div>
      <p className="ib-sum" id="ib-sound-desc">
        A soft doorbell when an agent asks you something or starts a thread, and for replies while this tab is hidden.
      </p>
      <div aria-live="polite" ref={wrap}>
        {line === 'not-allowed' && (
          <div className="ib-nline" data-sound-nline="not-allowed" data-sound-tried={tried ?? undefined} tabIndex={-1}>
            Notifications aren&apos;t allowed yet.
            {turnOnLink('Allow')}
          </div>
        )}
        {line === 'off' && (
          <div className="ib-nline" data-sound-nline="off" data-sound-tried={tried ?? undefined} tabIndex={-1}>
            Notifications are off.
            {turnOnLink('Turn on')}
          </div>
        )}
        {line === 'blocked' && (
          <div className="ib-nline" data-sound-nline="blocked" tabIndex={-1}>
            Notifications are blocked. Allow them from the address bar.
          </div>
        )}
      </div>
      <div className="ib-acts-row">
        <button type="button" className="ib-btn ib-ghost ib-left" data-sound-off="" onClick={onTurnOff}>
          Turn it off
        </button>
        <button type="button" className="ib-btn ib-pri" data-sound-keep="" onClick={onKeep}>
          Keep it on
        </button>
      </div>
    </Modal>
  );
}

/** Focus after the dialog when nothing focusable opened it: the page's heading. */
function pageHeading(): HTMLElement | null {
  const heading = document.querySelector<HTMLElement>('.ib-main h1');
  if (heading && !heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  return heading;
}
