import { useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import { Icon, type IconName } from '../icons';
import { hintText, ShortcutHint, useShortcutAria } from '../shortcuts/hint';
import { shortcutPrefs } from '../shortcuts/prefs';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import { liveReviewKeys, useLiveReviewKeys } from '../shortcuts/review';
import { useTouchPhone } from '../phone';
import { Tip } from './Tip';
import { returnFocus } from './toastFocus';
import { useSwipeAway } from './toastSwipe';
import { useTouchPress } from './touchPress';

/** `thumb`: 👍 Looks good (the emoji itself, as plan review's button draws it). */
export type InboxToastIcon = 'check' | 'warn' | 'archive' | 'mute' | 'thumb' | 'unpin' | 'clock' | 'unread';

export interface InboxToastModel {
  id: number;
  /** `warn`: a problem, or something to look at. `clock`: it waits for another machine, or a time was set. */
  icon: InboxToastIcon;
  /** Kept but never drawn (a reaction's: the emoji on the message is its confirmation): `Z` still undoes it and the live region still says it. */
  hidden?: boolean;
  /** What happened ("Marked read"). */
  lead: string;
  /** What a phone says instead ("Read"). */
  phoneLead?: string;
  /** What it happened to (a thread's or a tag's name). The one part a line may cut, at its end; the pointer shows it whole. */
  name?: string;
  /** More news. Always whole: on the line where it fits, else in the card. */
  detail?: string;
  /** Words to be read whole, whatever they are (an error's): the card. */
  wrap?: boolean;
  /** Undoes it. A promise keeps the toast up until it ends; one that did not go ends with the id of the problem it raised (app/useWindowToast.ts). */
  onUndo?: () => unknown;
  /** What it is about, where its Undo can stop working while it is up (`card <id>`): a newer toast about the same takes its place. */
  about?: string;
  /** Undo by its button only, no `Z`. */
  noKey?: boolean;
  /** When its Undo stops working, by the server (epoch ms): the toast is gone by then, held or not. */
  until?: number;
  /** A problem that trying again cannot change: no Try again. */
  final?: true;
  /** It went without its Undo (its time, its ×, another toast): what the Undo held can be let go. */
  onGone?: () => void;
  /** Not on a touch phone (its thread foot has Reply). */
  onReply?: () => void;
  /** One more action (compose: Open the thread just sent, or Drafts). */
  /** `back`: it takes back what the toast says (Take back, Cancel), so the toast lies with the Undos, `Z` presses it, and a promise keeps the toast up until it ends. */
  action?: { label: string; onPress: () => unknown; back?: true };
  /** What the live region says in place of the words on screen, where a listener needs the whole sentence. */
  speech?: string;
}

/** What showing a toast answers: its id, or nothing when it was not kept. */
export type ToastShown = number | void;

const ICONS: Record<Exclude<InboxToastIcon, 'thumb'>, IconName> = { check: 'checkCircle', warn: 'warn', archive: 'archive', mute: 'mute', unpin: 'star', clock: 'clock', unread: 'envelope' };

/**
 * What the window's live region says for a toast, as sentences, and how to undo it when it can be undone: "Archived.
 * “Release notes”. Press Z to undo." (`noKeys`: a phone, or a dialog that has the keys: "Undo is available.").
 */
export function toastSpeech(toast: Pick<InboxToastModel, 'lead' | 'name' | 'detail' | 'onUndo' | 'action' | 'noKey' | 'speech'>, noKeys = false, singleKeys = shortcutPrefs().singleKeys): string {
  const sentence = (text: string) => (/[.!?…”"]$/.test(text) ? text : `${text}.`);
  const said = toast.speech ? sentence(toast.speech) : [toast.lead, toast.name && `“${toast.name}”`, toast.detail].flatMap((part) => (part ? sentence(part) : [])).join(' ');
  const back = toast.onUndo ? 'Undo' : toast.action?.back && toast.action.label;
  if (!back) return said;
  // With single keys off Z does nothing, so it is not offered; nor for an Undo by its button only, nor while a review on screen has Z (re-expand).
  return `${said} ${noKeys || toast.noKey || !singleKeys || liveReviewKeys() ? `${back} is available.` : `Press ${hintText({ scope: inboxThreadShortcuts, action: 'undo' })} to ${back.toLowerCase()}.`}`;
}

/** An error's message at its first sentence: what happened, then the rest. A quoted name is never cut in two. */
export function splitFirst(message: string): { first: string; end: string; rest: string } {
  for (const m of message.matchAll(/[.:]\s+(?=\S)/g)) {
    const first = message.slice(0, m.index);
    const straight = (first.match(/"/g) ?? []).length % 2 === 1;
    if (straight || (first.match(/“/g) ?? []).length > (first.match(/”/g) ?? []).length) continue;
    return { first, end: m[0]!.trim(), rest: message.slice(m.index + m[0]!.length) };
  }
  return message.endsWith('.') ? { first: message.slice(0, -1), end: '.', rest: '' } : { first: message, end: '', rest: '' };
}

/** News with this much to say is read in the card, not along the line. */
const LINE_CHARS = 72;
/** The same on a phone, beside Undo; a narrower one wraps it. */
const PHONE_LINE_CHARS = 34;

/** Words to be read whole: a problem, or a wait. */
const mustRead = (toast: Omit<InboxToastModel, 'id'>) => toast.wrap || ((toast.icon === 'warn' || toast.icon === 'clock') && !toast.onUndo && !toast.onReply);

/** One line wherever the words fit (`named`: its name gives way first); the card for more than a line of them, and for a phone's problems. */
export function toastShape(toast: Omit<InboxToastModel, 'id'>, phone: boolean): 'line' | 'named' | 'card' {
  if (mustRead(toast)) return phone || [toast.lead, toast.name, toast.detail].join(' ').length > LINE_CHARS ? 'card' : 'line';
  const kind = toast.name ? 'named' : 'line';
  if (!toast.detail) return kind;
  if (phone && toast.name) return 'card';
  return toast.lead.length + toast.detail.length > (phone ? PHONE_LINE_CHARS : toast.name ? LINE_CHARS - 24 : LINE_CHARS) ? 'card' : kind;
}

const cut = (el: Element | null) => !!el && el.scrollWidth > el.clientWidth + 1;

export interface ToastProps {
  toast: InboxToastModel;
  phone?: boolean;
  busy?: boolean;
  /** Inside a dialog, which has the keys: no `Z`. */
  noKeys?: boolean;
  /** How many toasts of its place lie on it: any, and only its card is drawn, with nothing to read or press, unless `open`. */
  behind?: number;
  /** Its place is open: they are listed above each other, each whole. */
  open?: boolean;
  /** On its way out: by itself or closed, under the one that took its place, or from under others. */
  leaving?: 'out' | 'replaced' | 'behind';
  /** `swiped`: by a swipe, not its ×. */
  onDismiss?: (swiped?: boolean) => void;
  onUndo?: () => void;
  onAction?: () => unknown;
  onHold?: (why: 'pointer' | 'focus' | 'swipe', held: boolean) => void;
  /** Where focus was before it came to the toasts, kept for all of the window's together. */
  origin?: RefObject<HTMLElement | null>;
}

const nothing = () => {};

/** A toast of the window (toast.css has its look). It never takes focus; the live region says it, whole. */
export function InboxToast({ toast, phone = false, busy = false, noKeys = false, behind = 0, open = false, leaving, onDismiss = nothing, onUndo = toast.onUndo, onAction = toast.action?.onPress, onHold = nothing, origin }: ToastProps) {
  const ref = useRef<HTMLDivElement>(null);
  const own = useRef<HTMLElement | null>(null);
  const cameFrom = origin ?? own;
  const away = !!leaving || (behind > 0 && !open);
  const swipe = useSwipeAway(ref, () => onDismiss(true), (held) => !away && onHold('swipe', held));
  // Gone, on its way, or under another: what it held is let go, and focus inside it goes back where it came from, never to the page.
  const letGo = useRef(nothing);
  letGo.current = () => {
    for (const why of ['pointer', 'focus', 'swipe'] as const) onHold(why, false);
    if (!ref.current?.contains(document.activeElement)) return;
    const from = cameFrom.current;
    cameFrom.current = null;
    returnFocus(from);
  };
  useLayoutEffect(() => {
    if (away) letGo.current();
    if (ref.current) ref.current.inert = away;
  }, [away]);
  const left = useRef(away);
  left.current = away;
  useLayoutEffect(() => () => void (left.current || letGo.current()), []);

  const touchPhone = useTouchPhone() && phone;
  // A review on screen has Z (re-expand a file) while its keys act: Undo offers no key then.
  const reviewKeys = useLiveReviewKeys();
  const undoKeys = useShortcutAria({ scope: inboxThreadShortcuts, action: 'undo' });
  const undoPress = useTouchPress(busy ? undefined : onUndo);
  const keys = !toast.noKey && !noKeys && !reviewKeys && !touchPhone;
  const shape = toastShape(toast, phone);
  const lead = phone ? (toast.phoneLead ?? toast.lead) : toast.lead;
  const words = (shape === 'card' || mustRead(toast)) && !toast.detail && !toast.name ? splitFirst(lead) : { first: lead, end: '', rest: toast.detail ?? '' };
  return (
    <div
      ref={ref}
      className="ib-tell"
      data-inbox-toast={away ? undefined : ''}
      data-behind={open ? undefined : behind || undefined}
      data-listed={open && behind > 0 ? '' : undefined}
      data-shape={shape}
      data-tone={toast.icon === 'warn' ? 'warn' : undefined}
      data-leaving={leaving}
      aria-hidden={away ? true : undefined}
      onPointerEnter={(event) => event.pointerType !== 'touch' && !away && onHold('pointer', true)}
      onPointerLeave={() => !away && onHold('pointer', false)}
      onFocus={(event) => {
        const from = event.relatedTarget;
        if (from instanceof HTMLElement && !from.closest('.ib-tell')) cameFrom.current = from;
        if (!away) onHold('focus', true);
      }}
      onBlur={(event) => !away && !event.currentTarget.contains(event.relatedTarget) && onHold('focus', false)}
      {...swipe}
    >
      <ToastIcon icon={toast.icon} />
      <Tip content={toast.name ?? lead} when={(say) => shape === 'named' && [...say.children].some(cut)}>
        <span className="ib-tell-say">
          <span className="ib-tell-lead" data-toast-lead="">
            {words.first}
            {/* The bold part ends without its stop on screen; read out, or copied, it is a sentence. */}
            {words.end && <span className="ib-sr">{`${words.end} `}</span>}
          </span>
          {/* The spaces are for a copy; the layout has its own. */}
          {toast.name && ' '}
          {toast.name && (
            <bdi className="ib-tell-name" data-toast-name="">
              {toast.name}
            </bdi>
          )}
          {words.rest && !words.end && ' '}
          {words.rest && (
            <span className="ib-tell-rest" data-toast-detail="">
              {words.rest}
            </span>
          )}
        </span>
      </Tip>
      <span className="ib-tell-acts">
        {toast.action && (
          <button type="button" className="ib-tell-btn" onClick={busy ? undefined : () => void onAction?.()} aria-disabled={busy || undefined} data-toast-action="" aria-keyshortcuts={keys && toast.action.back ? undoKeys : undefined}>
            <span>{toast.action.label}</span>
            {keys && toast.action.back && <ShortcutHint scope={inboxThreadShortcuts} action="undo" className="" touchOnly />}
          </button>
        )}
        {toast.onReply && !touchPhone && (
          <button type="button" className="ib-tell-btn" onClick={busy ? undefined : toast.onReply} aria-disabled={busy || undefined} data-toast-reply="">
            Reply
          </button>
        )}
        {toast.onUndo && (
          <button type="button" className="ib-tell-btn" {...undoPress} aria-disabled={busy || undefined} data-toast-undo="" aria-keyshortcuts={keys ? undoKeys : undefined}>
            Undo
            {keys && <ShortcutHint scope={inboxThreadShortcuts} action="undo" className="" touchOnly />}
          </button>
        )}
      </span>
      {/* A touch phone swipes a line away; a card, which may stay, has its × there too. */}
      {!(touchPhone && shape !== 'card') && (
        <button type="button" className="ib-tell-x" onClick={() => onDismiss()} aria-label="Dismiss" data-toast-dismiss="">
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  );
}

function ToastIcon({ icon }: { icon: InboxToastIcon }): ReactNode {
  return icon === 'thumb' ? (
    <span className="ib-tell-emoji" aria-hidden="true">
      👍
    </span>
  ) : (
    <Icon name={ICONS[icon]} size={16} />
  );
}

/** The toast as a picture of itself (the Snooze announcement): its look at rest, nothing to press. */
export function ToastPicture({ icon, lead, detail }: Pick<InboxToastModel, 'icon' | 'lead' | 'detail'>) {
  return (
    <div className="ib-tell" data-shape="line" data-still="">
      <ToastIcon icon={icon} />
      <span className="ib-tell-say">
        <span className="ib-tell-lead">{lead}</span>
        <span className="ib-tell-rest">{detail}</span>
      </span>
      <span className="ib-tell-acts">
        <span className="ib-tell-btn">
          Undo
          <ShortcutHint scope={inboxThreadShortcuts} action="undo" className="" listing />
        </span>
      </span>
      <span className="ib-tell-x">
        <Icon name="x" size={14} />
      </span>
    </div>
  );
}
