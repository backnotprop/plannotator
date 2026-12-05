/**
 * The `[[` thread picker in the reply box, as the person uses it (issue #4102). What regresses: a row picked before it
 * was arrowed onto (Enter must keep its meaning), a pick that leaves the typed `[[query` in the words or puts in words
 * instead of the thread mention a drag puts in, the thread being replied in offered, an archived thread not offered
 * or not painted grey, Escape not closing the list, and the list opening where it must not (`[[1`, `a[[b`).
 *
 * Happy-dom lays nothing out; the list's placement is FloatingSkillMenu's, as for the `#` and `@` lists.
 *
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { QueryClientProvider, type QueryClient } from '@tanstack/react-query';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { isCommentSubmitKey } from '@plannotator/ui/utils/commentSubmitKey';

const hasDom = typeof document !== 'undefined';
const { InboxComposerField } = (hasDom ? await import('./components/ComposerField') : {}) as typeof import('./components/ComposerField');
const { addReplyMentions, mentionAt, mentionsFor, mentionTakerOpen, mentionTarget, resetReplyMentionsForTests } = (hasDom ? await import('./threadMentions') : {}) as typeof import('./threadMentions');
const { resetMachineRoutes, setSelfMachine } = (hasDom ? await import('./inboxUrl') : {}) as typeof import('./inboxUrl');
const { createInboxQueryClient } = (hasDom ? await import('./data/client') : {}) as typeof import('./data/client');
const { inboxKeys } = (hasDom ? await import('./data/keys') : {}) as typeof import('./data/keys');

const idOf = (seed: string) => `msg_${seed.padEnd(26, '0')}`;
const HERE = idOf('01JD5HERE');
const RATE = idOf('01JD5RATE');
const RATES_API = idOf('01JD5RAPI');
const COOKIE = idOf('01JD5C00K1E');
const NIGHTLY = idOf('01JD5N1GHT');
const SELF = `ibx_${'01JD5SE1F'.padEnd(26, '0')}`;
const FAR = `ibx_${'01JD5FAR'.padEnd(26, '0')}`;

const row = (id: string, name: string, project: string, over: Partial<InboxListRow> = {}): InboxListRow =>
  ({
    thread_id: id,
    thread_name: name,
    subject: null,
    resolved_at: null,
    project: { id: `prj_${project}`, name: project },
    project_id: `prj_${project}`,
    participants: [],
    author: { kind: 'agent', host: 'claude-code', session: 'ses_1' },
    last_at: '2026-11-27T09:00:00.000Z',
    ...over,
  }) as unknown as InboxListRow;

let root: Root | null = null;
let host: HTMLElement | null = null;
let realFetch: typeof fetch;
let words = '';
let client: QueryClient;
let archivedReads = 0;
/** The keys the list left to the field's own key handler (the host's: a newline, a send), and the sends they made. */
let hostKeys: string[] = [];
let sends = 0;
/** The host's send key: Cmd/Ctrl+Enter, and with this on a plain Enter too (a comment box with "Enter saves"). */
let enterSends = false;

beforeEach(() => {
  realFetch = globalThis.fetch;
  archivedReads = 0;
  hostKeys = [];
  sends = 0;
  enterSends = false;
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/threads/archived')) {
      archivedReads++;
      return Response.json({ serverSession: 's', cursor: 1, threads: [row(COOKIE, 'Cookie domains in staging', 'web', { resolved_at: '2026-11-20T09:00:00.000Z' })], total: 1, offset: 0, limit: 200, projects: [] });
    }
    // The field asks for the skills list when it mounts: none here.
    return Response.json({ skills: [] });
  }) as unknown as typeof fetch;
  client = createInboxQueryClient();
  client.setQueryData(inboxKeys.list(), {
    sections: [{ threads: [row(HERE, 'Retry worker', 'web'), row(RATE, 'Rate limit for the public API', 'web'), row(RATES_API, 'Rate card for the API', 'api')] }],
  });
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  resetReplyMentionsForTests();
  resetMachineRoutes();
});

/**
 * A reply box; `reply: false` is a field that takes no thread mentions (New message, a comment); `floating` is a
 * floating draft's field (FloaterBox): typed mentions, and no mention from the row menu.
 */
function Box({ reply = true, floating = false }: { reply?: boolean; floating?: boolean }) {
  const [value, setValue] = useState('');
  words = value;
  return (
    <QueryClientProvider client={client}>
      <div className="pn-inbox">
        <div className="ib-rbox">
          <InboxComposerField
            value={value}
            onChange={setValue}
            placeholder="Write a reply"
            ariaLabel="Reply"
            destination="your reply"
            mentionThread={reply ? HERE : undefined}
            mentionReach={floating ? 'typed' : 'all'}
            textareaRef={{ current: null }}
            onKeyDown={(event) => {
              hostKeys.push(`${event.metaKey || event.ctrlKey ? 'Mod+' : ''}${event.key}`);
              if (isCommentSubmitKey(event, enterSends)) sends++;
            }}
          />
        </div>
      </div>
    </QueryClientProvider>
  );
}

function draw(reply = true, floating = false) {
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(<Box reply={reply} floating={floating} />));
}

const field = () => document.querySelector<HTMLTextAreaElement>('textarea')!;
const list = () => document.querySelector<HTMLElement>('[data-thread-picker]');
const titles = () => [...document.querySelectorAll('[data-thread-pick]')].map((o) => o.querySelector('[data-thread-pick-part="title"]')?.textContent);
const tokens = () => [...document.querySelectorAll('[data-skill-ref-token^="ib-mention"]')].map((t) => [t.getAttribute('data-skill-ref-token'), t.textContent]);

/** The person's typing: the field's words become `text`, the caret at their end (or at `caret`). */
async function type(text: string, caret = text.length) {
  await act(async () => {
    const el = field();
    el.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, text);
    el.setSelectionRange(caret, caret);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    await new Promise((r) => setTimeout(r, 0));
  });
}

function key(name: string, init: KeyboardEventInit & { keyCode?: number } = {}): boolean {
  const event = new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true, ...init });
  act(() => void field().dispatchEvent(event));
  return event.defaultPrevented;
}

describe.skipIf(!hasDom)('the [[ thread picker', () => {
  test('`[[` and letters list the matching threads, this project first, never the thread you reply in; nothing is active, so Enter keeps its meaning', async () => {
    draw();
    await type('Same as [[rate');
    expect(list()).not.toBeNull();
    expect(titles()).toEqual(['Rate limit for the public API', 'Rate card for the API']);
    expect([...document.querySelectorAll('[data-thread-pick-heading]')].map((h) => h.textContent)).toEqual(['This project', 'Other projects']);
    // The other project's row says where it is.
    expect(document.querySelector(`[data-thread-pick="${RATES_API}"] [data-thread-pick-part="where"]`)?.textContent).toBe('api');
    expect(field().getAttribute('aria-controls')).toBe(list()!.id);
    expect(key('Enter')).toBe(false);
    expect(words).toBe('Same as [[rate');
  });

  test('an arrowed row picked with Enter becomes the thread mention, the typed `[[query` gone', async () => {
    draw();
    await type('Same as [[rate');
    expect(key('ArrowDown')).toBe(true);
    expect(field().getAttribute('aria-activedescendant')).toMatch(/-option-0$/);
    expect(key('Enter')).toBe(true);
    expect(words).toBe('Same as Rate limit for the public API ');
    expect(tokens()).toEqual([[`ib-mention:${RATE}`, 'Rate limit for the public API']]);
    expect(list()).toBeNull();
    // Mentioned once: the next `[[` offers it no more.
    await type(`${words}and [[rate`);
    expect(titles()).toEqual(['Rate card for the API']);
  });

  test("with no row active Enter goes on to the field's own key handler; with one active Enter picks it, and Cmd or Ctrl+Enter still goes on to send", async () => {
    draw();
    await type('Same as [[rate');
    expect(key('Enter')).toBe(false);
    expect(hostKeys).toEqual(['Enter']);
    expect(words).toBe('Same as [[rate');
    // The arrow is the list's.
    expect(key('ArrowDown')).toBe(true);
    expect(hostKeys).toEqual(['Enter']);
    expect(key('Enter', { metaKey: true })).toBe(false);
    expect(key('Enter', { ctrlKey: true })).toBe(false);
    expect(hostKeys).toEqual(['Enter', 'Mod+Enter', 'Mod+Enter']);
    expect(sends).toBe(2);
    expect(tokens()).toEqual([]);
    // A plain Enter picks the active row, and the field's handler never sees it.
    expect(key('Enter')).toBe(true);
    expect(hostKeys).toHaveLength(3);
    expect(tokens()).toEqual([[`ib-mention:${RATE}`, 'Rate limit for the public API']]);
  });

  test("the Enter that accepts an input method's word neither picks the active row nor sends (isComposing, and Safari's keyCode 229)", async () => {
    // The strictest host: one where a plain Enter sends.
    enterSends = true;
    draw();
    await type('Same as [[rate');
    key('ArrowDown');
    const imeEnters: (KeyboardEventInit & { keyCode?: number })[] = [{ isComposing: true }, { keyCode: 229 }];
    for (const init of imeEnters) {
      expect(key('Enter', init)).toBe(false);
      expect(words).toBe('Same as [[rate');
      expect(tokens()).toEqual([]);
    }
    expect(sends).toBe(0);
    // The row stays active: the plain Enter after the word is accepted picks it.
    expect(key('Enter')).toBe(true);
    expect(tokens()).toEqual([[`ib-mention:${RATE}`, 'Rate limit for the public API']]);
    expect(sends).toBe(0);
  });

  test('a pick inside punctuation, with words after it, stays where it was typed: no space after the opener, none before the closer', async () => {
    draw();
    const text = 'see ([[rate) ok';
    await type(text, text.indexOf(')'));
    key('ArrowDown');
    key('Enter');
    expect(words).toBe('see (Rate limit for the public API) ok');
    expect(tokens()).toEqual([[`ib-mention:${RATE}`, 'Rate limit for the public API']]);
  });

  test('a field that takes no thread mentions opens nothing; a reply box reads the archived threads only once `[[` is typed', async () => {
    draw(false);
    await type('see [[rate');
    expect(list()).toBeNull();
    act(() => root?.unmount());
    host?.remove();
    draw();
    await type('see the rate limit');
    expect(archivedReads).toBe(0);
    await type('see [[rate');
    expect(archivedReads).toBe(1);
  });

  test('archived threads are offered, marked Archived, and paint grey once picked', async () => {
    draw();
    await type('see [[cook');
    // The archived read answers after the list first opens.
    await act(async () => {
      for (let i = 0; i < 5 && titles().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    });
    expect(archivedReads).toBe(1);
    expect(titles()).toEqual(['Cookie domains in staging']);
    expect(document.querySelector(`[data-thread-pick="${COOKIE}"] [data-thread-pick-part="where"]`)?.textContent).toBe('Archived');
    key('ArrowDown');
    key('Tab');
    expect(tokens()).toEqual([[`ib-mention-archived:${COOKIE}`, 'Cookie domains in staging']]);
  });

  test("a linked machine's thread is offered as this machine's are, says its machine, and its mention names that machine", async () => {
    setSelfMachine(SELF, [
      { id: SELF, self: true, name: 'MacBook' },
      { id: FAR, name: 'Mac mini', marks: ['agent-read'], both_ways: true, list_cursor: 3 },
    ]);
    client.setQueryData(inboxKeys.list(), {
      sections: [{ threads: [row(HERE, 'Retry worker', 'web', { machine: SELF } as Partial<InboxListRow>), row(NIGHTLY, 'Nightly build on the mini', 'web', { machine: FAR } as Partial<InboxListRow>)] }],
    });
    draw();
    await type('like [[nightly');
    expect(titles()).toEqual(['Nightly build on the mini']);
    // Same project as the reply: only the machine is named.
    expect(document.querySelector(`[data-thread-pick="${NIGHTLY}"] [data-thread-pick-part="where"]`)?.textContent).toBe('Mac mini');
    key('ArrowDown');
    key('Enter');
    expect(tokens()).toEqual([[`ib-mention:${NIGHTLY}`, 'Nightly build on the mini']]);
    expect(mentionsFor(HERE, words).map((m) => m.machine)).toEqual([FAR]);
  });

  test("a floating draft's field takes a typed pick, and is no target for the row menu's Mention in reply", async () => {
    draw(true, true);
    expect(mentionTakerOpen(HERE)).toBe(false);
    await type('Same as [[rate');
    key('ArrowDown');
    key('Enter');
    expect(tokens()).toEqual([[`ib-mention:${RATE}`, 'Rate limit for the public API']]);
    // Nor is it the reply a phone's Mention in reply goes to: the pick leaves the phone's last reply alone.
    expect(mentionTarget(true, () => true)).toBeNull();
  });

  test('a fresh `[[` reads the archived threads again once the last read is a minute old; typing on in one query does not', async () => {
    client.setQueryData(['inbox', 'thread-picker', 'archived'], { threads: [] }, { updatedAt: Date.now() - 61_000 });
    draw();
    await type('see [[cook');
    await act(async () => {
      for (let i = 0; i < 5 && titles().length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    });
    expect(archivedReads).toBe(1);
    expect(titles()).toEqual(['Cookie domains in staging']);
    await type('see [[cooki');
    expect(archivedReads).toBe(1);
  });

  test("a `[[` inside a mention's own label opens nothing, whatever is typed after it", async () => {
    client.setQueryData(inboxKeys.list(), {
      sections: [{ threads: [row(HERE, 'Retry worker', 'web'), row(RATE, 'Review [[Rate draft', 'web')] }],
    });
    draw();
    await type('See [[rev');
    key('ArrowDown');
    key('Enter');
    expect(words).toBe('See Review [[Rate draft ');
    await type(`${words}x`);
    expect(list()).toBeNull();
  });

  test('a reply that holds the most mentions a reply keeps opens no list', async () => {
    draw();
    // 40 mentions standing in the words, as 40 picks would leave them.
    const labels = Array.from({ length: 40 }, (_, i) => `Thread ${i}`);
    const text = `${labels.join(', ')} `;
    let at = 0;
    const mentions = labels.map((label, i) => {
      const m = mentionAt({ id: idOf(`01JD5M${String(i).padStart(2, '0')}`), title: label, project: null }, label, at);
      at += label.length + 2;
      return m;
    });
    await type(text);
    act(() => addReplyMentions(HERE, text, mentions));
    expect(mentionsFor(HERE, text)).toHaveLength(40);
    await type(`${text}and [[rate`);
    expect(list()).toBeNull();
  });

  test('a touch on a row picks only as a tap: a pointer press alone (a swipe starting) picks nothing', async () => {
    draw();
    await type('Same as [[rate');
    const row = document.querySelector<HTMLElement>(`[data-thread-pick="${RATE}"]`)!;
    act(() => void row.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true, pointerType: 'touch' })));
    expect(words).toBe('Same as [[rate');
    act(() => void row.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true })));
    expect(tokens()).toEqual([[`ib-mention:${RATE}`, 'Rate limit for the public API']]);
  });

  test('a pick made for words that have changed since (not yet through React) writes nothing', async () => {
    draw();
    await type('Same as [[rate');
    key('ArrowDown');
    // The field moves on before React hears it: `[[rate` became `[[rent`.
    act(() => void Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field(), 'Same as [[rent'));
    key('Enter');
    // Nothing written over the newer words (React may write its own words back afterwards; no title, no chip).
    expect(field().value).not.toContain('Rate limit');
    expect(words).not.toContain('Rate limit');
    expect(tokens()).toEqual([]);
  });

  test("in a floating draft the list is drawn inside the draft's own layer, which a phone raises over the page", async () => {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    const layer = document.createElement('div');
    layer.className = 'ib-rf-layer ib-rf-over';
    host.appendChild(layer);
    root = createRoot(layer);
    act(() => root!.render(<Box floating />));
    await type('Same as [[rate');
    expect(list()).not.toBeNull();
    // The layer itself holds the list's anchor (not the `.pn-inbox` the box draws inside the layer).
    expect(list()!.closest('.ib-skanchor')?.parentElement).toBe(layer);
  });

  test("on a computer a floating draft's list is drawn at the Inbox's root, as every other field's is, not in the draft's layer", async () => {
    host = document.createElement('div');
    host.className = 'pn-inbox';
    document.body.appendChild(host);
    // No `ib-rf-over`: only a phone with a draft open raises the layer.
    const layer = document.createElement('div');
    layer.className = 'ib-rf-layer';
    host.appendChild(layer);
    root = createRoot(layer);
    act(() => root!.render(<Box floating />));
    await type('Same as [[rate');
    const anchor = list()!.closest('.ib-skanchor')!;
    expect(anchor.parentElement).not.toBe(layer);
    expect(anchor.parentElement).toBe(field().closest<HTMLElement>('.pn-inbox'));
  });

  test('a pick made for a query that has grown since (dictation, not yet through React) writes nothing', async () => {
    draw();
    await type('Same as [[rate');
    key('ArrowDown');
    act(() => {
      const el = field();
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(el, 'Same as [[rated');
      el.setSelectionRange(el.value.length, el.value.length);
    });
    key('Enter');
    expect(field().value).not.toContain('Rate limit');
    expect(words).not.toContain('Rate limit');
    expect(tokens()).toEqual([]);
  });

  test('Escape closes the list and keeps the words; it opens on no digit, no space and never inside a word', async () => {
    draw();
    await type('see [[rate');
    expect(key('Escape')).toBe(true);
    expect(list()).toBeNull();
    expect(words).toBe('see [[rate');
    for (const text of ['see [[1', 'see [[ rate', 'see a[[rate', 'see [[nothing like it']) {
      await type(text);
      expect(list()).toBeNull();
    }
  });
});
