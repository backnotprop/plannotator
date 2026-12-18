/**
 * A thread in its own tab (threadTab.ts): the address that marks one, and where an open goes.
 *
 * What regresses: an own tab's address not naming its thread (a reload losing the tab's kind), an address that
 * names one thread and opens another counting as that thread's tab, an open (a notification, a link in a message)
 * moving an own tab to another thread, an open of a thread with its own tab not going there, an Inbox tab's writes
 * going anywhere but where they always went, and closing the thread in an own tab not making it an Inbox tab.
 * The window's side (the menu, the title, a write from an own tab) is threadTabWindow.test.tsx.
 */
import { describe, expect, test } from 'bun:test';
import { placeForOpen, placeForWrite, threadTabHref, threadTabName, threadTabOf } from './threadTab';
import { threadTabTitle } from './tabCount';

const none = () => false;
const owns = (...threads: string[]) => (thread: string) => threads.includes(thread);

describe('the address of a thread in its own tab', () => {
  test('names the thread in its query and its hash, and reads back as that thread', () => {
    const href = threadTabHref('msg_01ABC', { origin: 'http://localhost:4321', pathname: '/' });
    expect(href).toBe('http://localhost:4321/?thread-tab=msg_01ABC#thread=msg_01ABC');
    const url = new URL(href);
    expect(threadTabOf(url.search, url.hash)).toBe('msg_01ABC');
  });

  test('is only the tab of the thread its hash opens', () => {
    expect(threadTabOf('?thread-tab=msg_a', '#thread=msg_b')).toBeNull();
    expect(threadTabOf('', '#thread=msg_a')).toBeNull();
    expect(threadTabOf('?thread-tab=msg_a', '')).toBeNull();
    expect(threadTabOf('?thread-tab=msg_a', '#thread=msg_a&file=att_1')).toBe('msg_a');
  });

  test('each thread has its own tab name', () => {
    expect(threadTabName('msg_a')).not.toBe(threadTabName('msg_b'));
  });
});

describe('where an open goes', () => {
  test('an Inbox tab shows it, as today, unless the thread has its own tab', () => {
    expect(placeForOpen('msg_b', null, none)).toBe('here');
    expect(placeForOpen('msg_b', null, owns('msg_b'))).toBe('own-tab');
  });

  test("a thread's own tab shows only its thread: another goes to that thread's tab or the Inbox tab", () => {
    expect(placeForOpen('msg_a', 'msg_a', owns('msg_a'))).toBe('here');
    expect(placeForOpen('msg_b', 'msg_a', none)).toBe('inbox-tab');
    expect(placeForOpen('msg_b', 'msg_a', owns('msg_b'))).toBe('own-tab');
  });
});

describe('where a route write goes', () => {
  test('an Inbox tab writes every route itself', () => {
    expect(placeForWrite({ page: 'inbox', thread: 'msg_b' }, null, owns('msg_b'))).toBe('here');
    expect(placeForWrite({ page: 'settings', thread: null }, null, none)).toBe('here');
  });

  test("an own tab writes its thread's places, sends other threads away, and leaves for the full Inbox otherwise", () => {
    expect(placeForWrite({ page: 'inbox', thread: 'msg_a' }, 'msg_a', none)).toBe('here');
    expect(placeForWrite({ page: 'inbox', thread: 'msg_b' }, 'msg_a', none)).toBe('inbox-tab');
    expect(placeForWrite({ page: 'inbox', thread: 'msg_b' }, 'msg_a', owns('msg_b'))).toBe('own-tab');
    expect(placeForWrite({ page: 'inbox', thread: null }, 'msg_a', none)).toBe('leave');
    expect(placeForWrite({ page: 'settings', thread: null }, 'msg_a', none)).toBe('leave');
  });
});

describe("the tab's title", () => {
  test("a thread open: its name, then the page's; none open, the page's alone", () => {
    expect(threadTabTitle('Retry jitter for fern-api', 'Plannotator Inbox')).toBe('Retry jitter for fern-api · Plannotator Inbox');
    expect(threadTabTitle(null, 'Plannotator Inbox')).toBe('Plannotator Inbox');
    expect(threadTabTitle('  ', 'Plannotator Inbox')).toBe('Plannotator Inbox');
    expect(threadTabTitle('Two\nlines', 'Plannotator Inbox')).toBe('Two lines · Plannotator Inbox');
  });
});
