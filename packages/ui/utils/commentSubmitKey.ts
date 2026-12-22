/**
 * Which key saves a comment (#1934).
 *
 * Every comment composer (the plan / annotate comment popover, the panel's
 * edit box, code review's line, file and general comments, the Inbox's file
 * comments) asks this one question, so a single setting governs them all.
 *
 * - Cmd/Ctrl+Enter always saves, whatever the setting says.
 * - With `enterSaves` (Settings → General → "Enter saves a comment", the
 *   cookie-only `enterSavesComment`, off by default) a plain Enter saves too
 *   and Shift+Enter is left to the field, which adds a new line.
 * - An Enter that belongs to an input method (Japanese, Chinese, Korean IME)
 *   never saves: `isComposing`, or the legacy `keyCode` 229 Safari reports for
 *   the Enter that commits a composition.
 *
 * The skill and mention menus are offered the key BEFORE this check by every
 * caller, so an arrowed-to row still takes Enter.
 */

export interface CommentSubmitKeyEvent {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  ctrlKey?: boolean;
  isComposing?: boolean;
  keyCode?: number;
  /** React's synthetic events carry the DOM event here. */
  nativeEvent?: { isComposing?: boolean; keyCode?: number };
}

/** The Enter (or any key) belongs to an input method's composition. */
export function isImeCompositionKey(event: CommentSubmitKeyEvent): boolean {
  return (
    event.isComposing === true ||
    event.nativeEvent?.isComposing === true ||
    event.keyCode === 229 ||
    event.nativeEvent?.keyCode === 229
  );
}

/** Whether this keydown saves the comment being written. */
export function isCommentSubmitKey(event: CommentSubmitKeyEvent, enterSaves: boolean): boolean {
  if (event.key !== 'Enter') return false;
  if (isImeCompositionKey(event)) return false;
  if (event.metaKey || event.ctrlKey) return true;
  return enterSaves && !event.shiftKey && !event.altKey;
}

/**
 * A plain Enter where Enter sends (the Inbox's Ask and a coordinator's chat, on a computer): no Shift, which adds a
 * line, and never the Enter that commits an input method's word. ⌘/Ctrl+Enter is each box's own.
 */
export function isSendEnter(event: CommentSubmitKeyEvent): boolean {
  return event.key === 'Enter' && !isImeCompositionKey(event) && !event.shiftKey && !event.metaKey && !event.ctrlKey;
}

/**
 * Whether a new line at `caret` would be inside a code block still open there (``` or ~~~, indented or not): Enter is
 * part of the code. On the closing fence's own line the block is over. ```` ```words``` ```` on one line opens none.
 */
export function inOpenCodeFence(text: string, caret: number): boolean {
  let fence: string | null = null;
  for (const line of text.slice(0, caret).split('\n')) {
    const match = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (!match) continue;
    const [, marks, rest] = match as unknown as [string, string, string];
    if (fence === null) {
      if (marks[0] === '~' || !rest.includes('`')) fence = marks;
    } else if (marks[0] === fence[0] && marks.length >= fence.length && rest.trim() === '') fence = null;
  }
  return fence !== null;
}

export function holdsImeEscape(event: CommentSubmitKeyEvent & { stopPropagation(): void }): boolean {
  if (event.key !== 'Escape' || !isImeCompositionKey(event)) return false;
  event.stopPropagation();
  return true;
}
