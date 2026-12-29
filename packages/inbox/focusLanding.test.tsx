import { afterEach, expect, test } from 'bun:test';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { focusFirst } from './focusLanding';
import { holdListRows, makeListRows } from './listRows';
import { useListWindow } from './listWindow/listWindow';

const dom = process.env.DOM_TESTS === '1';
let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  root?.unmount();
  host?.remove();
});

const IDS = Array.from({ length: 200 }, (_, i) => `r${i}`);

function List({ shown, onShown }: { shown: boolean; onShown: () => void }) {
  const body = useRef<HTMLDivElement>(null);
  const mount = useListWindow(body, { open: null, beside: false, scope: '', epoch: '' });
  mount.look('', IDS.length);
  useLayoutEffect(() => {
    const store = makeListRows();
    store.say('list', () => [{ at: 'list', name: null, head: null, ids: IDS }]);
    holdListRows(body.current!, store);
  }, []);
  useEffect(() => {
    if (shown) onShown();
  }, [shown, onShown]);
  return (
    <div className="ib-listcol">
      <div className="ib-lbody" ref={body}>
        <div className="ib-group">
          {mount.rows('list', ITEMS, (row) => row.thread_id, (row) => <button key={row.thread_id} type="button" data-thread-id={row.thread_id} ref={(el) => void (el && (el.getClientRects = () => [{}] as never))} />)}
        </div>
      </div>
    </div>
  );
}
const ITEMS = IDS.map((thread_id) => ({ thread_id, questions: { open: 0 } }));

test.skipIf(!dom)('asked from an effect for a row of the list that is not drawn, focus lands on it, not on the next choice', async () => {
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
  const land = () => void focusFirst([{ row: 'r120' }, { row: 'r0' }]);
  flushSync(() => root!.render(<List shown={false} onShown={land} />));
  await new Promise((done) => setTimeout(done, 5));
  root.render(<List shown onShown={land} />);
  await new Promise((done) => setTimeout(done, 50));
  expect(document.activeElement?.getAttribute('data-thread-id')).toBe('r120');
});
