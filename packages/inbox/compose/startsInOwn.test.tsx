/**
 * New message's own start commands (config.json `inboxStarts`, issue #4209): "Starts in" lists each entry by its name
 * with a letter tile only when that computer has one, picks it with nothing to choose inside it, and the thread's run
 * line says where its start is, with Stop while it runs.
 *
 * What regresses: an entry offered with none configured (or Starts in shown for nothing), an entry with a globe or no
 * mark, its pick reading "Choose …" as a runtime would, a failed line without the command's words, Stop on a stopped
 * line, or Stop that asks nothing of the server.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, spyOn, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxComposeStartIn, InboxRun } from '@plannotator/core/inbox-types';
import { startInOffered, startInRows, startInUsable } from './startIn';

const hasDom = typeof document !== 'undefined';
const { StartsInMenu } = (hasDom ? await import('./StartsIn') : {}) as typeof import('./StartsIn');
const { OwnRunLine } = (hasDom ? await import('../components/OwnRunLine') : {}) as typeof import('../components/OwnRunLine');
const { inboxApi } = (hasDom ? await import('../api') : {}) as typeof import('../api');
const { useStartsIn } = (hasDom ? await import('./useStartsIn') : {}) as typeof import('./useStartsIn');

let root: Root | null = null;
afterEach(() => {
  act(() => root?.unmount());
  root = null;
  if (hasDom) document.body.innerHTML = '';
});

function mount(node: React.ReactNode) {
  const host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  act(() => {
    root = createRoot(host);
    root.render(node);
  });
}

const none: InboxComposeStartIn = { default: 'inbox', places: [{ id: 'rex', agents: [], here: false }], lists: true };
const boxd: InboxComposeStartIn = { ...none, own: [{ id: 'own:boxd', name: 'boxd' }] };
const places = { picked: null, canChoose: false, read: null, choose: () => {}, back: () => {}, pick: () => {} };

test.skipIf(!hasDom)('an entry is offered only when config.json has one, by its name and a letter tile, with nothing to choose in it', () => {
  expect(startInOffered(none, 'claude-code')).toBe(false);
  expect(startInOffered(boxd, 'codex')).toBe(true);
  expect(startInUsable(none, 'claude-code', 'own:boxd')).toBe(false);
  const picked: string[] = [];
  mount(<StartsInMenu rows={startInRows(boxd, 'claude-code', null)} chosen="own:boxd" place={null} places={places} cloud={null} machineName={null} phone={false} onPick={(id) => picked.push(id)} onClose={() => {}} />);
  const rows = [...document.querySelectorAll<HTMLButtonElement>('[data-compose-starts-in-value]')];
  expect(rows.map((row) => row.querySelector('.ib-cp-lchname > span')?.textContent)).toEqual(['In the background', 'boxd']);
  const own = rows[1]!;
  expect(own.getAttribute('aria-checked')).toBe('true');
  // Its mark is a letter tile of its name, nothing else (never a globe or another app's logo).
  expect(own.querySelector('.ib-cp-sinmark .ib-lm')?.textContent).toBe('BD');
  expect(own.querySelector('.ib-cp-sinmark svg')).toBeNull();
  expect(document.querySelector('[data-compose-starts-in-choose]')).toBeNull();
  expect(document.querySelector('[data-compose-starts-in-place]')?.textContent).toContain("Nothing to pick. Send runs boxd's start command.");
  act(() => rows[0]!.click());
  expect(picked).toEqual(['inbox']);
});

/** useStartsIn's button for a To in harbor; `listable` false: a scratch, new or cloned folder. */
function StartsInProbe({ listable }: { listable: boolean }) {
  const project = { id: 'prj_harbor', name: 'harbor', root: '/Users/charlie/harbor' };
  const s = useStartsIn({ agent: 'claude-code', block: boxd, machineName: null, project, home: null, listable }, { start_in: 'own:boxd' }, false);
  return <>{s.button('probe')}</>;
}

test.skipIf(!hasDom)('a scratch, new or cloned folder offers no entry (a start command runs for a project): Send never meets a refusal for it', () => {
  mount(<StartsInProbe listable={false} />);
  expect(document.querySelector('[data-compose-starts-in]')).toBeNull();
  act(() => root?.unmount());
  mount(<StartsInProbe listable />);
  expect(document.querySelector('[data-compose-starts-in]')?.getAttribute('data-compose-starts-in')).toBe('own:boxd');
});

const run = (link: NonNullable<InboxRun['own']>['link'], cause: string | null = null, stop = true): InboxRun => ({
  state: link === 'failed' ? 'failed' : link === 'stopped' ? 'stopped' : 'starting',
  launch_id: 'own_0123456789abcdef',
  agent: 'claude-code',
  project: 'harbor',
  folder: '/Users/charlie/harbor',
  since: null,
  again: false,
  stopped_by_person: link === 'stopped',
  cause,
  untrusted: false,
  attach_command: null,
  own: { name: 'boxd', link, stop_command: stop },
});

test.skipIf(!hasDom)('the run line says each state, the failure in the command’s own words, and Stop asks the server while it runs', async () => {
  const stop = spyOn(inboxApi, 'launchStop').mockResolvedValue({ run: null });
  try {
    let changed = 0;
    const line = (r: InboxRun) => mount(<OwnRunLine run={r} own={r.own!} machine={null} onChanged={() => (changed += 1)} />);
    line(run('waiting'));
    expect(document.querySelector('.ib-run-text')?.textContent).toBe('Started on boxd. Waiting for it to connect.');
    await act(async () => document.querySelector<HTMLButtonElement>('[data-run-stop]')!.click());
    expect(stop).toHaveBeenCalledWith('own_0123456789abcdef', null);
    expect(changed).toBe(1);
    act(() => root?.unmount());
    line(run('failed', 'quota exceeded for team harbor'));
    expect(document.querySelector('[role="status"]')?.textContent).toBe('Did not start on boxd: quota exceeded for team harbor');
    expect(document.querySelector('[data-run-stop]')).toBeNull();
    act(() => root?.unmount());
    line(run('stopped', null, false));
    expect(document.querySelector('.ib-run-text')?.textContent).toBe('Stopped. boxd has no stop command, so its machine may keep running.');
    expect(document.querySelector('[data-run-stop]')).toBeNull();
  } finally {
    stop.mockRestore();
  }
});
