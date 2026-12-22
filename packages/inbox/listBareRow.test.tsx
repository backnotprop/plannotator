import { afterEach, expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { catchRenderErrorsInTests } from '@plannotator/ui/components/RegionBoundary';

const hasDom = typeof document !== 'undefined';
const { InboxList } = hasDom ? await import('./components/InboxList') : ({} as typeof import('./components/InboxList'));
const { SidebarProvider } = hasDom ? await import('./shell/sidebar') : ({} as typeof import('./shell/sidebar'));

const AT = '2026-11-25T14:00:00.000Z';
const row = (id: string, words: string): InboxListRow =>
  ({ thread_id: id, project_id: 'prj_1', subject: `Thread ${id}`, author: { kind: 'agent', host: 'claude-code', session: `ses_${id}`, name: null }, created_at: AT, last_at: AT, last_agent_at: AT, last_author: 'agent', message_count: 3, resolved_at: null, questions: { open: 0, picked: 0, stopped: false, holds_up: [], prompt: null, actions: 0 }, waiting_on_person: false, project: { id: 'prj_1', name: 'Field notes' }, thread_name: null, latest_preview: words, section: 'new', unread: true, answered_not_sent: false, waiting_since: null, unseen: 1, sent: null, guide: false }) as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
afterEach(() => {
  if (root) act(() => root!.unmount());
  host?.remove();
  root = host = null;
});

const textOf = (id: string) => host!.querySelector(`[data-thread-id="${id}"]`)?.textContent ?? '';

for (const phone of [false, true])
  test.skipIf(!hasDom)(`a row that cannot be drawn costs that row${phone ? ', on a phone too' : ''}: its title stays and opens the thread, the others draw, and it comes back once the row is repaired`, () => {
    const restore = catchRenderErrorsInTests();
    const error = console.error;
    console.error = () => {};
    try {
      const opened: string[] = [];
      host = document.body.appendChild(document.createElement('div'));
      root = createRoot(host);
      const draw = (middle: InboxListRow) =>
        act(() =>
          root!.render(
            <SidebarProvider>
              <div className="pn-inbox">
                <InboxList title="Inbox" path={null} sections={[{ id: 'new', label: 'New', threads: [row('t_a', 'First words'), middle, row('t_b', 'Last words')] }]} filtered={false} narrow={false} phone={phone} selectedThreadId={null} notice={null} onShowNew={() => {}} onOpen={(one: InboxListRow) => opened.push(one.thread_id)} />
              </div>
            </SidebarProvider>,
          ),
        );
      draw({ ...row('t_broken', 'x'), questions: null } as unknown as InboxListRow);
      expect(textOf('t_a')).toContain('First words');
      expect(textOf('t_b')).toContain('Last words');
      expect(textOf('t_broken')).toBe('Thread t_broken');
      act(() => host!.querySelector<HTMLElement>('[data-thread-id="t_broken"]')!.click());
      expect(opened).toEqual(['t_broken']);
      draw(row('t_broken', 'Whole again')); // Repaired with no new message: its time and counts are the same.
      expect(textOf('t_broken')).toContain('Whole again');
    } finally {
      console.error = error;
      restore();
    }
  });
