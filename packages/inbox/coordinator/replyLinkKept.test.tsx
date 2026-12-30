import { expect, test } from 'bun:test';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { expectFocusOn } from '../../../tests/helpers/focus';

test.skipIf(typeof document === 'undefined')('a new reply: the link down to the newest reply is updated in place, so focus and the reader stay put', async () => {
  const { ReplyContext } = await import('./ReplyContext');
  const reply = (id: string) => ({ message: { id, created_at: '2026-12-26T10:00:00.000Z' } as InboxMessageWire, text: `Words of ${id}` });
  const jumps: string[] = [];
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const draw = (...ids: string[]) => act(async () => root.render(<ReplyContext down originals={ids.map(reply)} name={() => 'Claude'} jump={(quote) => jumps.push(quote.of)} />));
  try {
    await draw('one');
    const link = host.querySelector<HTMLButtonElement>('[data-reply-link]')!;
    link.focus();
    await draw('one', 'two');
    expect(host.querySelector('[data-reply-link]')).toBe(link);
    expectFocusOn(link);
    expect(link.textContent).toContain('Words of two');
    act(() => link.click());
    expect(jumps).toEqual(['two']);
  } finally {
    act(() => root.unmount());
    host.remove();
  }
});
