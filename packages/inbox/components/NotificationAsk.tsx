import { type MouseEvent, type ReactNode, useEffect, useRef } from 'react';
import type { AskKind, TabSlept, TurnOnResult } from '../notify';
import { addressOf, browserName } from '../notifyStatus';
import { phonePlace } from '../phonePush';
import { Icon } from '../icons';
import { turnOnTriedText, useTurnOnAsk } from './turnOnAsk';

/**
 * One line above the list: the icon, the words, the actions. The line is a
 * size container (inbox.css): beside an open thread the list is a 380 px
 * column, so the actions go on their own row under the words, lined up with
 * them, instead of squeezing the words into a narrow column between the icon
 * and the buttons. Only a wide line puts them side by side.
 */
function AskShell({
  className,
  icon,
  label,
  data,
  children,
  actions,
}: {
  className: string;
  icon: 'bell' | 'warn' | 'info';
  label: string;
  data: Record<string, string>;
  children: ReactNode;
  actions: ReactNode;
}) {
  return (
    <div className={className} role="region" aria-label={label} {...data}>
      <div className="ib-ask-in">
        <Icon name={icon} />
        <p className="ib-ask-text">{children}</p>
        <div className="ib-ask-acts">{actions}</div>
      </div>
    </div>
  );
}

/**
 * The line at the top of the list (record 6.1), in words that say why. It
 * stays on every load until it is resolved (askKind in notify.ts):
 * - `ask`: Turn on raises the browser's own prompt.
 * - `moved`: notifications were allowed at another address of this computer
 *   (the Inbox changed port, or was opened at 127.0.0.1), and this address has
 *   none. Drawn prominently: notifications are silently off until Allow.
 * - `blocked`: the browser blocked this address; a quiet line pointing at
 *   Settings, where the steps are.
 */
export function NotificationAsk({
  kind,
  onTurnOn,
  onNotNow,
  onSettings,
  movedFrom = null,
  soundOn = false,
  firstRun = false,
}: {
  kind: AskKind;
  /** The browser's answer (notify.ts `turnOn`): the line says what came of it, never standing still. */
  onTurnOn: () => Promise<TurnOnResult> | void;
  onNotNow: () => void;
  /** Settings → General, where the blocked steps are. */
  onSettings?: () => void;
  /** The address notifications were allowed at (`moved`). */
  movedFrom?: string | null;
  /** The sound is on (sound.ts): a fresh install learns it here, not from a dialog. */
  soundOn?: boolean;
  /** Drawn on the first-run screen, before any agent wrote: the words speak of the first question. */
  firstRun?: boolean;
}) {
  const browser = browserName();
  const onPhone = phonePlace() !== null;
  const needsYou = `Get a ${onPhone ? 'notification' : 'desktop notice'} when an agent needs you.`;
  // Allowed: the line goes. Blocked: it turns into the blocked line (notify.ts). Otherwise it says so here.
  const [tried, ask] = useTurnOnAsk();
  // Pressed while focused (a keyboard, or a click that focuses): if the ask ends `unavailable` the button goes, so
  // focus moves to Not now instead of dropping to the page.
  const pressedFocused = useRef(false);
  const notNowRef = useRef<HTMLButtonElement>(null);
  const turnOn = (event: MouseEvent<HTMLButtonElement>) => {
    pressedFocused.current = document.activeElement === event.currentTarget;
    ask(onTurnOn);
  };
  useEffect(() => {
    if (tried !== 'unavailable' || !pressedFocused.current) return;
    pressedFocused.current = false;
    const active = document.activeElement;
    if (!active || active === document.body) notNowRef.current?.focus();
  }, [tried]);
  const triedText = tried === 'no-answer' || tried === 'unavailable' ? turnOnTriedText(tried, browser, window.location.host) : null;
  if (kind === 'blocked') {
    return (
      <AskShell
        className="ib-askline ib-askquiet"
        icon="bell"
        label={onPhone ? 'Notifications' : 'Desktop notifications'}
        data={{ 'data-notification-ask': kind }}
        actions={
          <>
            {onSettings && (
              <button type="button" className="ib-btn ib-ghost ib-sm" onClick={onSettings}>
                How to allow
              </button>
            )}
            <button type="button" className="ib-btn ib-ghost ib-sm" onClick={onNotNow}>
              Hide
            </button>
          </>
        }
      >
        <span className="ib-mut">
          {browser === 'this browser' ? 'This browser' : browser} blocks notifications for {window.location.host}, so you get no notice when an agent {firstRun ? 'asks you its first question' : 'stops on you'}.
        </span>
      </AskShell>
    );
  }
  return (
    <AskShell
      className={kind === 'moved' ? 'ib-askline ib-askmoved' : 'ib-askline'}
      icon={kind === 'moved' ? 'warn' : tried === 'no-answer' || tried === 'unavailable' ? 'info' : 'bell'}
      label={onPhone ? 'Notifications' : 'Desktop notifications'}
      data={{ 'data-notification-ask': kind, ...(tried && { 'data-notification-tried': tried }) }}
      actions={
        <>
          {tried !== 'unavailable' && (
            // aria-disabled, not disabled, while it asks: a disabled button drops keyboard focus to the page.
            <button
              type="button"
              className="ib-btn ib-pri ib-sm"
              aria-busy={tried === 'asking' || undefined}
              aria-disabled={tried === 'asking' || undefined}
              onClick={turnOn}
            >
              {tried === 'asking' ? 'Turning on…' : kind === 'moved' ? 'Allow' : 'Turn on'}
            </button>
          )}
          <button ref={notNowRef} type="button" className="ib-btn ib-ghost ib-sm" onClick={onNotNow}>
            Not now
          </button>
        </>
      }
    >
      {triedText ? (
        <>
          <b>{kind === 'moved' ? 'Notifications are off at this address.' : firstRun ? 'Get a desktop notice when the first question arrives.' : needsYou}</b>{' '}
        </>
      ) : kind === 'ask' && firstRun ? (
        <>
          <b>Get a desktop notice when the first question arrives.</b>{' '}
          <span className="ib-mut">
            Turn it on before you try it, so you hear from your agent while this tab is in the background. Your browser asks once.{soundOn && ' Sound is on.'}
          </span>
        </>
      ) : kind === 'ask' ? (
        <>
          <b>{needsYou}</b>{' '}
          <span className="ib-mut">
            When an agent starts a thread or asks you something. Your browser asks once.{soundOn && ' Sound is on.'}
          </span>
        </>
      ) : (
        <>
          <b>Notifications are off at this address.</b>{' '}
          <span className="ib-mut">
            You allowed them at {movedFrom ? addressOf(movedFrom) : 'another address'}; the Inbox is now at {window.location.host}. Allow them again. Reload or close any tab still open on the old address, so notices don't arrive twice.
          </span>
        </>
      )}
      {/* Always here, empty until there is something to say: a screen reader announces a live region that already
          exists, and often skips one inserted together with its words. */}
      <span className="ib-mut" role="status">
        {triedText}
      </span>
    </AskShell>
  );
}

/**
 * The browser put this tab to sleep in the background, so it could not
 * notify (notify.ts `TabSlept`). Said once, with how to keep it awake.
 */
export function TabSleptLine({ slept, onDismiss }: { slept: Exclude<TabSlept, null>; onDismiss: () => void }) {
  const chrome = browserName() === 'Chrome' || browserName() === 'Edge';
  return (
    <AskShell
      className="ib-askline ib-askquiet"
      icon="info"
      label="Notifications paused"
      data={{ 'data-tab-slept': slept }}
      actions={
        <button type="button" className="ib-btn ib-ghost ib-sm" onClick={onDismiss}>
          Got it
        </button>
      }
    >
      <span className="ib-mut">
        {slept === 'discarded'
          ? 'Your browser closed this tab in the background to save memory, so it could not notify you meanwhile.'
          : 'Your browser paused this tab in the background, so notices came late or not at all.'}
        {chrome && ` To keep it running: Settings → Performance → "Always keep these sites active" → add ${window.location.hostname}.`}
      </span>
    </AskShell>
  );
}
