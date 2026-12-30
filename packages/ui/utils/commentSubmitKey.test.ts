/**
 * The one rule every comment composer asks (#1934). Guards: the default
 * (Enter is a new line) drifting, Cmd/Ctrl+Enter lost with the setting on,
 * Shift+Enter or Alt+Enter saving, and an IME Enter saving, in both the DOM
 * event shape and React's synthetic shape (`nativeEvent`).
 */
import { describe, expect, test } from 'bun:test';
import { inOpenCodeFence, isCommentSubmitKey, isImeCompositionKey, isSendEnter } from './commentSubmitKey';

const enter = (extra: Record<string, unknown> = {}) => ({ key: 'Enter', ...extra });

describe('isCommentSubmitKey', () => {
  test('off: only Cmd/Ctrl+Enter saves', () => {
    expect(isCommentSubmitKey(enter(), false)).toBe(false);
    expect(isCommentSubmitKey(enter({ metaKey: true }), false)).toBe(true);
    expect(isCommentSubmitKey(enter({ ctrlKey: true }), false)).toBe(true);
  });

  test('on: plain Enter saves; Shift+Enter and Alt+Enter do not', () => {
    expect(isCommentSubmitKey(enter(), true)).toBe(true);
    expect(isCommentSubmitKey(enter({ shiftKey: true }), true)).toBe(false);
    expect(isCommentSubmitKey(enter({ altKey: true }), true)).toBe(false);
    expect(isCommentSubmitKey(enter({ ctrlKey: true }), true)).toBe(true);
    expect(isCommentSubmitKey(enter({ metaKey: true, shiftKey: true }), true)).toBe(true);
  });

  test('never another key', () => {
    expect(isCommentSubmitKey({ key: 'a', ctrlKey: true }, true)).toBe(false);
    expect(isCommentSubmitKey({ key: 'NumpadEnter' }, true)).toBe(false);
  });

  test('an IME Enter never saves, in either event shape and in either mode', () => {
    for (const enterSaves of [false, true]) {
      expect(isCommentSubmitKey(enter({ isComposing: true }), enterSaves)).toBe(false);
      expect(isCommentSubmitKey(enter({ keyCode: 229 }), enterSaves)).toBe(false);
      expect(isCommentSubmitKey(enter({ nativeEvent: { isComposing: true } }), enterSaves)).toBe(false);
      expect(isCommentSubmitKey(enter({ nativeEvent: { keyCode: 229 }, ctrlKey: true }), enterSaves)).toBe(false);
    }
    expect(isImeCompositionKey(enter({ keyCode: 13 }))).toBe(false);
  });
});

describe('isSendEnter', () => {
  test('a plain Enter only: never with Shift, a chord, or an input method composing', () => {
    expect(isSendEnter(enter())).toBe(true);
    for (const held of [{ shiftKey: true }, { metaKey: true }, { ctrlKey: true }, { isComposing: true }, { keyCode: 229 }, { nativeEvent: { isComposing: true } }]) expect(isSendEnter(enter(held))).toBe(false);
  });
});

describe('inOpenCodeFence', () => {
  /** `|` is the caret. */
  const at = (marked: string) => inOpenCodeFence(marked.replace('|', ''), marked.indexOf('|'));
  test.each([
    ['```|', true],
    ['Run this:\n```sh\nbun test|\n```', true],
    ['~~~\nls|', true],
    ['- one\n    ```\n    ls|', true],
    // A fence of another kind, or a shorter one, does not close it.
    ['````\n```|', true],
    ['```\n~~~|', true],
    ['```\nls\n```|', false],
    ['```\nls\n```\nthen ship|', false],
    ['before|\n```\nls\n```', false],
    // One line of it is a code span, and a stray backtick is nothing.
    ['```ls```|', false],
    ['`ls`|', false],
    ['|', false],
  ])('%j: %p', (marked, inside) => expect(at(marked)).toBe(inside));
});
