/**
 * The empty Comments column beside an open drawing says how to comment on a drawing (there is no text to select);
 * a text document keeps the panel's own words, and a linked page on top still says where comments go.
 */
import { expect, test } from 'bun:test';
import { commentsEmptyHint } from './commentsEmptyHint';
import { inboxViewKind } from '../attachments';

test('a drawing asks for a click on a part; a text document keeps the panel’s own words', () => {
  const drawing = inboxViewKind('text', 'harbor-release.diagram.json');
  expect(commentsEmptyHint(drawing, 'harbor-release.diagram.json', false)).toBe('Click a part of the drawing to comment');
  for (const [kind, name] of [['markdown', 'plan.md'], ['text', 'notes.txt']] as const) {
    expect(commentsEmptyHint(inboxViewKind(kind, name), name, false)).toBeUndefined();
  }
  expect(commentsEmptyHint(drawing, 'harbor-release.diagram.json', true)).toBe('Comment on harbor-release.diagram.json, not on this page');
});
