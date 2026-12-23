/**
 * An agent tagged in a sent reply is painted whole when its name has spaces. The Viewer draws a reply's words
 * with InlineMarkdown, which puts a GitHub-style `@handle` in a span of its own, so "@Offload bridge sessions to
 * boxd" reaches the page as "@Offload" in one text node and " bridge sessions to boxd …" in the next. The failure
 * this catches: only "@Offload" reads as the tag (InlineMarkdown's colour) and the rest of the name as plain text.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { InlineMarkdown, SoftLineBreaksContext } from '@plannotator/ui/components/InlineMarkdown';
import { tagReferences } from './tagHighlight';

const hasDom = typeof document !== 'undefined';
const NAME = 'Offload bridge sessions to boxd';

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  if (hasDom) document.body.innerHTML = '';
});

/** The reply's words as the Viewer draws them, and the tokens painted in them. */
async function painted(words: string, labels: readonly string[], ownReply = false): Promise<{ token: string; at: string }[]> {
  const host = document.createElement('p');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host);
    // The person's own reply draws each newline as a `<br>` (MessageBody's SoftLineBreaksContext).
    root.render(
      <SoftLineBreaksContext.Provider value={ownReply}>
        <InlineMarkdown text={words} />
      </SoftLineBreaksContext.Provider>,
    );
  });
  return tagReferences(host, labels).map((r) => ({ token: r.range.toString(), at: r.at.toString() }));
}

test.skipIf(!hasDom)('a name with spaces is painted whole, with punctuation or more words after it', async () => {
  expect(await painted(`@${NAME} qq: why did this thread not open on a boxd session?`, [NAME])).toEqual([{ token: `@${NAME}`, at: '@' }]);
  expect(await painted(`Thanks (@${NAME}), and @${NAME}.`, [NAME])).toEqual([
    { token: `@${NAME}`, at: '@' },
    { token: `@${NAME}`, at: '@' },
  ]);
});

test.skipIf(!hasDom)('a name that starts another is painted only where it stands alone', async () => {
  expect(await painted(`@${NAME} and @Offload, please`, ['Offload', NAME]).then((t) => t.map((x) => x.token))).toEqual([`@${NAME}`, '@Offload']);
  // Only the start of the longer name follows: the shorter name is the tag, and nothing more.
  expect(await painted('@Offload bridge sessions, then', ['Offload', NAME]).then((t) => t.map((x) => x.token))).toEqual(['@Offload']);
});

test.skipIf(!hasDom)('an email, and words split by code, are never a tag', async () => {
  expect(await painted(`mail a@${NAME} now`, [NAME])).toEqual([]);
  expect(await painted('@Offload `bridge` sessions to boxd', [NAME])).toEqual([]);
});

test.skipIf(!hasDom)('a tag at the end of a line is painted, and the next line never joins it', async () => {
  expect(await painted('@Pi\ncan you check the retry?', ['Pi'], true)).toEqual([{ token: '@Pi', at: '@' }]);
  expect(await painted('@Pi  \ncan you check the retry?', ['Pi'])).toEqual([{ token: '@Pi', at: '@' }]);
  // A name with spaces mid-line, on a later line, is still painted whole.
  expect(await painted(`Before you start\nThanks @${NAME}, see the log`, [NAME], true)).toEqual([{ token: `@${NAME}`, at: '@' }]);
});
