/**
 * The Skills button's slash (the Inbox's Thread.tsx `openSkillsFromBox`, its insert): a real `/` at the caret, after
 * a space when it follows a word, so the field's own skill list opens, as typing `/` opens it. A host calls it from
 * its `skills.onOpen` once it knows there is a skill to pick; with none it says so instead (the Inbox shows "No
 * skills are installed" in the row through `skills.noneHint`).
 */

/** Put `/` in `field` at the caret, as typed (the browser's undo takes it back). Nothing if `field` is not the box's now. */
export function insertSkillSlash(field: HTMLTextAreaElement, textRef?: { readonly current: HTMLTextAreaElement | null }): void {
  if (textRef && textRef.current !== field) return;
  field.focus();
  const at = field.selectionStart ?? field.value.length;
  const before = field.value.slice(0, at);
  field.ownerDocument.execCommand('insertText', false, at === 0 || /\s$/.test(before) ? '/' : ' /');
}
