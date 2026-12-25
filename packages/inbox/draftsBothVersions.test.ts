/**
 * Both versions of a file hold half-written words in the same box, and then only one version is left (the file is
 * deleted, or changed back to the one sent): the words of both are there, the sent version's first.
 */
import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import { commentBoxDrafts, resetCommentDrafts } from '@plannotator/ui/utils/commentDraftStore';
import type { AttachmentView } from './api';
import { boxDraftScope, settleDrafts } from './boxDraftsReload';
import { clearFileDrafts, fileDraftKey, keepFileDrafts, keepRowWords, peekFileDrafts, readRowWords, type RowDraft } from './fileCommentDrafts';

const own = Object.getOwnPropertyDescriptor(globalThis, 'window');
beforeAll(() => {
  if (own) return;
  const kept = new Map<string, string>();
  const sessionStorage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  Object.defineProperty(globalThis, 'window', { value: { sessionStorage }, configurable: true });
});
afterAll(() => {
  if (!own) Reflect.deleteProperty(globalThis, 'window');
});

const SENT = 'a'.repeat(64);
const NOW = 'b'.repeat(64);
const changed = { id: 'att_1', sent_sha256: SENT, current: { sha256: NOW }, changed_since_sent: true, unavailable: null } as unknown as InboxAttachmentState;
const left = [
  ['deleted', 'sent', { ...changed, current: null, unavailable: 'missing' } as unknown as InboxAttachmentState],
  ['changed back', 'current', { ...changed, current: { sha256: SENT }, changed_since_sent: false } as unknown as InboxAttachmentState],
] as const;
const keyOf = (version: 'sent' | 'current') => fileDraftKey(changed.id, version === 'sent' ? SENT : 'current');

afterEach(() => {
  resetCommentDrafts();
  clearFileDrafts();
  for (const version of ['sent', 'current'] as const) keepRowWords(keyOf(version), null);
});

for (const [what, shown, file] of left) {
  test(`${what}: a comment box on the same words, or on the whole file, has both`, () => {
    const box = (version: 'sent' | 'current') =>
      `plan:${boxDraftScope({ attachment: changed, version: version === 'sent' ? SENT : 'current', content_sha256: version === 'sent' ? SENT : NOW } as unknown as AttachmentView)}:global`;
    const picture = (name: string) => ({ path: `/${name}.png`, name });
    commentBoxDrafts.set(box('sent'), { text: 'On the first', images: [picture('one')] });
    commentBoxDrafts.set(box('current'), { text: 'On the second', images: [picture('two')] });
    settleDrafts(file, shown);
    expect(commentBoxDrafts.get(box(shown))).toEqual({ text: 'On the first\n\nOn the second', images: [picture('one'), picture('two')] });
  });

  test(`${what}: a film's row has both, also when one version closed and the other's window was ended`, () => {
    const row = (text: string, time: number, sha: string): RowDraft => ({ kind: 'row', sha, text, markup: null, time, end: null, mark: null, files: [] });
    const [first, second] = [row('On the first', 1, SENT), row('On the second', 2, NOW)];
    keepRowWords(keyOf('sent'), first);
    keepRowWords(keyOf('current'), second);
    keepFileDrafts(keyOf('sent'), [first]);
    settleDrafts(file, shown);
    expect(readRowWords(keyOf(shown))).toMatchObject({ text: 'On the first\n\nOn the second', time: 1 });
    // The row takes this one before the stored words.
    expect(peekFileDrafts(keyOf(shown)).map((one) => one.kind === 'row' && one.text)).toEqual(['On the first\n\nOn the second']);
    settleDrafts(file, shown);
    expect(readRowWords(keyOf(shown))?.text).toBe('On the first\n\nOn the second');
  });
}
