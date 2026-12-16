/** The reply box's constants and its press rule (components/Thread.tsx). The press rule is ui's, with the box. */
export { focusReplyFromBox, REPLY_BOX_CONTROLS, REPLY_FILES_SUMMARY_FROM } from '@plannotator/ui/components/inbox-thread/reply';

/** What a press of Send is for: full screen's (`stayFull`), the route choice's (`routed`), the replaced pick's guard's. */
export type SendOptions = { despiteReplaced?: boolean; routed?: boolean; stayFull?: boolean; endedChecked?: ReadonlySet<string> };

/**
 * The in-thread New message button (record 5.1 to 5.3) is off since 👍 Looks
 * good (approval "inbox-acknowledge", 2026-10-15). Its route, phone door row
 * and code paths stay, so it comes back by turning this on.
 */
export const SHOW_NEW_MESSAGE_BUTTON = false;

/** `/side`, the reply box's built-in command for the side chat: its name in the "/" list and the list's one line. */
export const SIDE_COMMAND_NAME = 'side';
export const SIDE_COMMAND_DESCRIPTION = 'Start a side conversation with your agent';
/** How long "No skills are installed" stays in the reply box's row after a press on Skills with none to pick. */
export const NO_SKILLS_HINT_MS = 2000;

export const THREAD_GONE_TEXT = 'This thread was deleted, so nothing was sent.';

/**
 * The reply box's side of the thread's canvas, passed on from here so Thread.tsx holds no import line of its own for
 * it (Thread.tsx is at its size ceiling, tests/inbox-size-ceilings.json). It stays a hook of ThreadPane, not of
 * ReplyBox.tsx: `send()` reads it, and a part from the canvas opens the box while the box is closed.
 */
export { useCanvasReply } from '../canvas/useCanvasReply';
