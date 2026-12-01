/**
 * The reply box's row (components/ReplyRow.tsx, ui's row with the Inbox's text size) tries its fit again when the
 * person changes the text size: a row drawn folded (the one summary line) is unfolded and measured again at the new
 * size. Failures this catches: the Inbox wrapper, or a caller, drawing ui's row without `textSize`, so after a text
 * size change the row keeps the fold it had (a summary line where the chips would now fit, or chips that no longer
 * fit) until something else measures it.
 *
 * Assertions compare strings and booleans, never elements (a failed `expect(element)` can take bun down).
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const hasDom = typeof document !== 'undefined';
const { ReplyRow } = (hasDom ? await import('./ReplyRow') : {}) as typeof import('./ReplyRow');
const textSize = (hasDom ? await import('../textSize') : {}) as typeof import('../textSize');

let root: Root | null = null;
let host: HTMLElement | null = null;
/** Every fold the row asked for. */
let folds: boolean[] = [];

beforeEach(() => {
  if (!hasDom) return;
  folds = [];
  textSize.resetInboxTextSizeForTests();
});

afterEach(() => {
  if (!hasDom) return;
  act(() => root?.unmount());
  root = null;
  host?.remove();
  host = null;
  textSize.resetInboxTextSizeForTests();
});

/** A box's row as Thread.tsx keeps it: the fold is the host's, set from what the row asks for. Starts folded. */
function Row() {
  const [fold, setFold] = useState(true);
  return (
    <ReplyRow
      phone={false}
      keepOpen={false}
      send={<button type="button">Send</button>}
      clip={null}
      skills={null}
      mic={null}
      status={null}
      files={null}
      chips={<span className="ib-rchip">2 answers</span>}
      summary={<span data-summary="">2 answers</span>}
      pill={null}
      discard={null}
      fold={fold}
      onFold={(next) => {
        folds.push(next);
        setFold(next);
      }}
      fitKey="2 answers"
    />
  );
}

const folded = () => document.querySelector('[data-reply-row] .ib-rmid')!.hasAttribute('data-fold');

test.skipIf(!hasDom)('a text size change unfolds the row and measures it again', () => {
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.append(host);
  root = createRoot(host);
  act(() => root!.render(<Row />));
  // Nothing changed since it was drawn folded: it stays folded.
  expect(folded()).toBe(true);
  expect(folds).toEqual([]);
  // The person's size, as the first settings read brings it (no request).
  act(() => textSize.adoptSavedTextSize(15));
  // Unfolded first, then measured at 15 (happy-dom lays nothing out, so the chips fit and it stays unfolded).
  expect(folds).toEqual([false]);
  expect(folded()).toBe(false);
});
