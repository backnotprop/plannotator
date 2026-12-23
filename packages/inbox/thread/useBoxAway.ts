/**
 * The open reply box while its words are in a Send: off the screen from the press, in the frame in which the message is
 * in the thread, so nothing moves that message later. Only the drawing changes: the box stays in the page, hidden
 * (`ReplyBox` `away`), with its words, files, quote, tags and undo until the Send ends, so one that did not go shows the
 * box again as it was. Reply pressed meanwhile shows the box empty, for the next words once that Send has ended.
 */
import { useEffect, useRef, useState, type MouseEvent, type RefObject } from 'react';

/** A second click this soon and this near (px) after Send's is a double click on Send, not a press on what is now there. */
const SAME_PRESS_MS = 400;
const SAME_PRESS_NEAR = 12;

interface BoxAwayInput {
  persistent: boolean;
  threadId: string;
  /** The box is open (the thread's state, drawn or not). */
  open: boolean;
  /** A Send this pane pressed has the box's words; and one pressed before the thread was left and opened again. */
  mine: boolean;
  earlier: boolean;
  textRef: RefObject<HTMLTextAreaElement | null>;
  sectionRef: RefObject<HTMLElement | null>;
  /** True once: the box opens for a draft put back, without focus. */
  restoringRef: RefObject<boolean>;
  /** The Send gives focus to the reply in the thread, or it came from full screen's composer. */
  focusTaken: () => boolean;
}

const nothingFocused = () => {
  const active = document.activeElement;
  return !active || active === document.body || !active.isConnected;
};

export function useBoxAway({ persistent, threadId, open, mine, earlier, textRef, sectionRef, restoringRef, focusTaken }: BoxAwayInput) {
  const [back, setBack] = useState(false);
  const out = !persistent && (mine || earlier);
  useEffect(() => {
    if (!out) setBack(false);
  }, [out, threadId]);
  const away = open && out && !back;
  const shown = open && !away;
  const leftAt = useRef(-Infinity);
  const lastClick = useRef({ x: 0, y: 0, at: -Infinity });
  const now = useRef({ away, back, out });
  now.current = { away, back: out && back, out };
  /** The box as the focus effect last saw it, and the thread it was in: Reply takes focus only when that box closes. */
  const seen = useRef({ open: false, away: false, mine: false, thread: threadId });
  useEffect(() => {
    const before = seen.current;
    seen.current = { open, away, mine, thread: threadId };
    if (persistent || restoringRef.current) {
      restoringRef.current = false;
      return;
    }
    if (shown) {
      // Back after its Send: focus too, unless the person went elsewhere meanwhile (or never had it here).
      if (!before.away || ((before.mine || back) && nothingFocused())) textRef.current?.focus();
      return;
    }
    if (away) {
      leftAt.current = performance.now();
      // A hidden field keeps no focus (and a phone's keyboard goes with it).
      const active = document.activeElement;
      if (active instanceof HTMLElement && active.closest('.ib-rbox[hidden]')) active.blur();
      return;
    }
    // The box closed (Escape, Cancel, a Send that did not go) and took focus with it: the foot's Reply (or Edit
    // draft) has it next. A Send that went gives focus to the reply in the thread instead (send, `focusSent`).
    // Only a box that was open in THIS thread: a thread opening (this effect's first run) or another thread
    // closing the last one's box leaves focus where the person put it, so a click or a tap that opens a thread
    // never rings Reply (the browser draws a ring for a script's focus that no key or click of the page's came
    // before, as on the first thread after a load).
    if (before.open && before.thread === threadId && !focusTaken() && nothingFocused()) {
      requestAnimationFrame(() => {
        if (focusTaken() || !nothingFocused()) return;
        sectionRef.current?.querySelector<HTMLElement>('[data-reply-button]')?.focus({ preventScroll: true });
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs when the box opens, closes, goes or comes back, never on a thread change alone
  }, [open, away, persistent]);
  // A button that disappears or disables itself on click drops focus to the page.
  // Keep the keyboard up through the press. When a pick had focus, give it to
  // the editor inside this same gesture, never on a late network response.
  const keepCaret = (event: MouseEvent<HTMLElement>) => {
    if (!shown || event.button !== 0 || !(event.target instanceof Element)) return;
    const button = event.target.closest('button');
    if (!button || button.disabled || button.closest('.ib-pane') !== sectionRef.current) return;
    if (!button.hasAttribute('data-take-back') && !((persistent || back) && button.matches('.ib-pfoot [data-reply-send]'))) return;
    if (event.type === 'mousedown') event.preventDefault();
    else textRef.current?.focus({ preventScroll: true });
  };
  return {
    caretEvents: { onMouseDownCapture: keepCaret, onClickCapture: keepCaret },
    away,
    shown,
    /**
     * Reply pressed while a Send is out: the box shows, empty. False: it is not there to show (the Send has gone and
     * closed it, and is only reading the thread again), so the caller opens it, and it shows at once.
     */
    reveal: (): boolean => {
      if (now.current.out) setBack(true);
      return now.current.away;
    },
    /** Set aside while its words are in a Send: off the screen again, and nothing of it changes. False: not shown for that. */
    hide: (): boolean => {
      if (!now.current.back) return false;
      setBack(false);
      return true;
    },
    /**
     * The foot's clicks, as they come down (a key's or a script's has no `detail`): the second of a double click on
     * Send never reaches what took its place, such as Archive. A press anywhere else always counts, and so does one on
     * Reply or a reopened Send in that very place, unless the browser says it is a double click (`detail` 2).
     */
    onFootClick: (event: MouseEvent, freshDraft: boolean) => {
      if (event.detail === 0) return;
      const last = lastClick.current;
      const click = { x: event.clientX, y: event.clientY, at: performance.now() };
      const same = leftAt.current >= last.at && click.at - last.at < SAME_PRESS_MS && Math.hypot(click.x - last.x, click.y - last.y) <= SAME_PRESS_NEAR;
      const target = event.target instanceof Element ? event.target : null;
      // A chat never closes. Stop can still replace Send under a second click.
      // A fresh Send (including an immediate retry) must still work.
      const onReply = target?.closest('[data-reply-send], [data-reply-button]');
      // A phone can keep counting taps after the person filled the next draft.
      // Only that draft can bypass the double click check, and only on Send.
      const nextSend = freshDraft && target?.closest('[data-reply-send]');
      if (same && !nextSend && (event.detail > 1 || !onReply)) event.stopPropagation();
      else {
        lastClick.current = click;
        if (persistent && onReply) leftAt.current = click.at;
      }
    },
    /** The person asked for the box while its Send was out: it stays open, empty, once that one went. */
    wanted: (): boolean => now.current.back,
  };
}
