/**
 * Stepping through files in the pane with its stage (fileStage.ts): once the open file has painted, the next one
 * is read ahead, so a step to it asks the Inbox nothing and draws from memory; a step back to a file just seen
 * does too; and closing the pane stops what it was still reading. What regresses without it: every step and
 * every step back reads the file again (an empty pane while it does). The order rules are guarded here because
 * they are what keeps read ahead out of the person's way: nothing before the open file is drawn.
 * DOM-gated: runs under DOM_TESTS=1 (happy-dom), from tests/dom-test-list.txt.
 */
import { afterEach, expect, test } from 'bun:test';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { AttachmentStep } from './stepping';
import { clearFileDrafts } from './fileCommentDrafts';

const hasDom = typeof document !== 'undefined';
const { AttachmentPane } = (hasDom ? await import('./components/AttachmentPane') : {}) as typeof import('./components/AttachmentPane');

let root: Root | null = null;
let host: HTMLElement | null = null;
const realFetch = globalThis.fetch;
afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  globalThis.fetch = realFetch;
  clearFileDrafts();
});

const M1 = 'msg_01K7M1MMMMMMMMMMMMMMMMMMMM';

function file(id: string, name: string): InboxAttachmentState {
  return {
    id,
    name,
    path: `/work/harbor/${name}`,
    kind: 'markdown',
    named_path: null,
    sent_sha256: 'a'.repeat(64),
    size: 40,
    sent_at: '2026-10-10T10:42:00.000Z',
    sent_mtime: '2026-10-10T10:42:00.000Z',
    message_id: M1,
    changed_since_sent: false,
    unavailable: null,
    current: { sha256: 'a'.repeat(64), size: 40, mtime: '2026-10-10T10:42:00.000Z' },
  };
}

const intro = file('att_01K7AAAAAAAAAAAAAAAAAAAAAA', 'intro.md');
const plan = file('att_01K7BBBBBBBBBBBBBBBBBBBBBB', 'plan.md');
const notes = file('att_01K7CCCCCCCCCCCCCCCCCCCCCC', 'notes.md');
const FILES = [intro, plan, notes];
const STEPS: AttachmentStep[] = FILES.map((attachment) => ({ attachment, sender: 'Claude', sentAt: '10:42 AM', messageId: M1, inline: false }));
const words = (a: InboxAttachmentState) => `Words of ${a.name}`;

/** The Inbox's view route, counted per file; a file in `held` answers only when released. */
function inbox(textFor: (a: InboxAttachmentState) => string = a => `# ${a.name}\n\n${words(a)}\n`) {
  const reads = new Map<string, number>();
  const signals = new Map<string, AbortSignal>();
  const held = new Map<string, () => void>();
  const holding = new Set<string>();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const match = /\/attachments\/([^/]+)\/view/.exec(url);
    const attachment = FILES.find((f) => match && decodeURIComponent(match[1]!) === f.id);
    if (!attachment) return new Response('{}', { status: 404 });
    reads.set(attachment.name, (reads.get(attachment.name) ?? 0) + 1);
    if (init?.signal) signals.set(attachment.name, init.signal);
    const answer = () => Response.json({ serverSession: 's', attachment, version: 'current', text: textFor(attachment), html: null });
    if (holding.has(attachment.name)) {
      return new Promise<Response>((resolve, reject) => {
        held.set(attachment.name, () => resolve(answer()));
        init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      });
    }
    return answer();
  }) as typeof fetch;
  return { reads, signals, held, holding, count: (a: InboxAttachmentState) => reads.get(a.name) ?? 0 };
}

function Pane({ start }: { start: InboxAttachmentState }) {
  const [open, setOpen] = useState(start);
  const noop = () => {};
  return (
    <AttachmentPane
      attachment={open}
      attachments={FILES}
      records={[]}
      agent="Claude"
      projectName="harbor"
      projectRoot="/work/harbor"
      version="current"
      onVersion={noop}
      full={false}
      onToggleFull={noop}
      focusId={null}
      readOnly={false}
      onSaved={noop}
      onRemoved={noop}
      onOpenAt={noop}
      onClose={noop}
      strip={{ picks: 0, annotations: 0, onWriteReply: noop }}
      steps={STEPS}
      onStep={(id) => setOpen(FILES.find((a) => a.id === id)!)}
    />
  );
}

async function render(start: InboxAttachmentState) {
  host = document.createElement('div');
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(<Pane start={start} />);
  });
}

/** Time for a frame, idle time (its fallback timer under happy-dom) and the reads it starts. */
async function settle(ms = 250) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

const pane = () => host!.querySelector<HTMLElement>('[data-attachment-pane]')!;
const shows = (a: InboxAttachmentState) => (host!.textContent ?? '').includes(words(a));

async function step(key: ']' | '[') {
  await act(async () => {
    pane().dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
  });
}

test.skipIf(!hasDom)('a step to the next file asks the Inbox nothing (it was read ahead), and a step back draws what was seen', async () => {
  const route = inbox();
  await render(intro);
  await settle();
  expect(shows(intro)).toBe(true);
  // The open file painted: its next one was read ahead, once.
  expect(route.count(plan)).toBe(1);

  // Held: the Inbox answers nothing for it from here, so what is drawn was read ahead.
  route.holding.add(plan.name);
  await step(']');
  // Drawn from memory, but not inside the step's own task: the step's frame paints first.
  expect(shows(plan)).toBe(false);
  await untilShown(plan);
  expect(pane().getAttribute('data-attachment-pane')).toBe(plan.id);
  // Then, in idle time, it is read again once (the file may have changed on disk without the window hearing); unchanged, it stays as drawn.
  // Two waits: an update made inside act() renders when that act() ends, so the draw and the read ahead it lets
  // start each get their own.
  await settle();
  await settle();
  expect(route.count(plan)).toBe(2);
  expect(shows(plan)).toBe(true);
  // And now the one after it.
  expect(route.count(notes)).toBe(1);

  // The Inbox answers nothing for it from here: drawn, it came from memory. (Counting requests instead races the idle
  // read, which a slow machine starts before the count.)
  route.holding.add(intro.name);
  await step('[');
  await untilShown(intro);
});

/** Short waits until `a` is drawn (each wait too short for idle time, which comes after the draw). */
async function untilShown(a: InboxAttachmentState) {
  for (let i = 0; i < 100 && !shows(a); i++) await settle(5);
  expect(shows(a)).toBe(true);
}

test.skipIf(!hasDom)('nothing is read ahead while the open file is still on its way', async () => {
  const route = inbox();
  route.holding.add(intro.name);
  await render(intro);
  await settle();
  expect(shows(intro)).toBe(false);
  expect(route.count(plan)).toBe(0);
  await act(async () => route.held.get(intro.name)!());
  await settle();
  expect(shows(intro)).toBe(true);
  expect(route.count(plan)).toBe(1);
});

test.skipIf(!hasDom)('closing the pane stops a read ahead still in flight', async () => {
  const route = inbox();
  route.holding.add(plan.name);
  await render(intro);
  await settle();
  expect(route.count(plan)).toBe(1);
  const signal = route.signals.get(plan.name)!;
  expect(signal.aborted).toBe(false);
  act(() => root!.unmount());
  root = null;
  expect(signal.aborted).toBe(true);
});

// The overlay's keys belong to the document pictures, not the file stepper behind it.
test.skipIf(!hasDom)('the Markdown attachment lightbox steps through document images without switching files', async () => {
  const image = (n: number) => `data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='200'%20height='${800+n}'%3E%3C/svg%3E`;
  const pictures = `## Screens\n\n![First](${image(1)}) ![Second](${image(2)}) ![Third](${image(3)})\n`;
  inbox(a => `# ${a.name}\n\n${words(a)}\n\n${a.id === intro.id ? pictures : ''}`);
  await render(intro);
  await settle();
  const middle = host!.querySelector<HTMLImageElement>('img[alt="Second"]')!;
  expect(middle).not.toBeNull();
  await act(async () => middle.click());
  const box = () => document.querySelector<HTMLElement>('[data-image-lightbox]')!;
  expect(box().querySelector('[data-lightbox-count]')?.textContent).toBe('2 of 3');
  await act(async () => box().dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true })));
  expect(box().querySelector('[data-lightbox-count]')?.textContent).toBe('3 of 3');
  await act(async () => box().querySelector<HTMLButtonElement>('[data-lightbox-prev]')!.click());
  expect(box().querySelector('[data-lightbox-count]')?.textContent).toBe('2 of 3');
  await act(async () => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(document.querySelector('[data-image-lightbox]')).toBeNull();
  expect(pane().getAttribute('data-attachment-pane')).toBe(intro.id);
});

// The same source can appear twice in a Markdown file. The clicked occurrence, not its URL or caption, identifies the start.
test.skipIf(!hasDom)('the Markdown lightbox opens the last of three repeated-picture occurrences', async () => {
  const image = (n: number) => `data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='200'%20height='${800+n}'%3E%3C/svg%3E`;
  const pictures = `## Before\n\n![Repeated](${image(1)})\n\n## During\n\n![Middle](${image(2)})\n\n## After\n\n![Repeated](${image(1)})\n`;
  inbox(a => `# ${a.name}\n\n${words(a)}\n\n${a.id === intro.id ? pictures : ''}`);
  await render(intro);
  await settle();
  const repeated = [...host!.querySelectorAll<HTMLImageElement>('img[alt="Repeated"]')];
  expect(repeated.length).toBe(2);
  await act(async () => repeated[1]!.click());
  const box = () => document.querySelector<HTMLElement>('[data-image-lightbox]')!;
  expect(box().querySelector('[data-lightbox-count]')?.textContent).toBe('3 of 3');
  await act(async () => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true, cancelable: true })));
  expect(box().querySelector('[data-lightbox-count]')?.textContent).toBe('2 of 3');
  expect(box().querySelector('[data-lightbox-image]')?.getAttribute('alt')).toBe('Middle');
  await act(async () => box().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
  expect(pane().getAttribute('data-attachment-pane')).toBe(intro.id);
});
