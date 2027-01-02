/**
 * A spreadsheet attached in the Inbox, in the file pane (DOM_TESTS=1): its bytes come from the download route and
 * open in the sheet viewer; selecting cells and writing a comment saves a sheet comment through the annotations
 * route; its cell carries the badge; opened again from the saved records, the badge is back. A file the reader
 * refuses (not a workbook, password-protected) or a window with no reader shows the Download card with the reason.
 *
 * Words belong to the cell they were written on: they never move to another one because a comment was saved, a save was
 * refused, or the file changed under them, and they are never out of reach.
 *
 * What would regress: an `.xlsx` offered only as a download, a comment saved without its `sheetAnchor`, a badge
 * lost on reopening, or a refused file shown as an empty grid instead of the Download card.
 */
import { afterEach, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { parseSheetWorkbook } from '@plannotator/ui/components/sheet/sheetModel';
import { setSheetParser } from '@plannotator/ui/utils/sheet';
import { resetCommentDrafts } from '@plannotator/ui/components/CommentPopover';
import { clearFileDrafts } from './fileCommentDrafts';
import { fileCommentsUnsaved } from './fileCommentsUnsaved';
import { dealsWorkbook, pipelineWorkbook, revenueWorkbook } from '../ui/test-setup/sheetWorkbook';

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
  setSheetParser(null);
  clearFileDrafts();
  resetCommentDrafts();
  if (hasDom) document.body.replaceChildren();
});

const sheetFile: InboxAttachmentState = {
  id: 'att_01K7SSSSSSSSSSSSSSSSSSSSSS',
  name: 'revenue.xlsx',
  path: '/work/api/finance/revenue.xlsx',
  named_path: null,
  kind: 'file',
  sent_sha256: 'a'.repeat(64),
  sent_at: '2026-12-07T10:00:00.000Z',
  sent_mtime: '2026-12-07T10:00:00.000Z',
  message_id: 'msg_01K7ZZZZZZZZZZZZZZZZZZZZZZ',
  changed_since_sent: false,
  unavailable: null,
  size: 9_000,
  current: { sha256: 'a'.repeat(64), size: 9_000, mtime: '2026-12-07T10:00:00.000Z' },
};

type Call = { url: string; method: string; body: Record<string, unknown> | null };

/**
 * The download route answers with `bytes`; the annotations route keeps what it is sent, as the store would, once
 * `answer` lets it (false: refused).
 */
function serve(bytes: Uint8Array, answer: () => Promise<boolean> = async () => true): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    calls.push({ url, method, body });
    if (url.includes('/download')) return new Response(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer, { status: 200, headers: { 'Content-Type': 'application/octet-stream' } });
    if (url.includes('/annotations') && method === 'POST' && body) {
      if (!(await answer())) return new Response(JSON.stringify({ error: { code: 'internal', message: 'no' } }), { status: 500, headers: { 'Content-Type': 'application/json' } });
      const annotation = body.annotation as InboxAnnotationRecord['annotation'];
      const record: InboxAnnotationRecord = {
        id: (annotation as { id: string }).id,
        project_id: 'prj_x',
        thread_id: sheetFile.message_id,
        message_id: sheetFile.message_id,
        attachment_id: sheetFile.id,
        path: sheetFile.path,
        version: 'current',
        annotation,
        created_at: '2026-12-07T11:00:00.000Z',
        updated_at: '2026-12-07T11:00:00.000Z',
        removed_at: null,
        sent_reply_id: null,
      };
      return new Response(JSON.stringify({ annotation: record }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    }
    return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } });
  }) as unknown as typeof fetch;
  return calls;
}

/** The file is written again on disk: its new hash reaches the open pane. */
let rewrite: (sha: string) => void = () => {};

type PaneProps = Parameters<typeof AttachmentPane>[0];
/** The thread around the pane: it lists what is saved, and passes on the file as it is now. */
function Thread({ first, onSaved, ...props }: Omit<PaneProps, 'attachment' | 'attachments' | 'records'> & { first: InboxAnnotationRecord[] }) {
  const [records, setRecords] = useState(first);
  const [file, setFile] = useState(sheetFile);
  rewrite = (sha256) => setFile({ ...sheetFile, current: { ...sheetFile.current!, sha256 } });
  const saved = (record: InboxAnnotationRecord) => {
    setRecords((was) => [...was, record]);
    onSaved(record);
  };
  return <AttachmentPane {...props} attachment={file} attachments={[file]} records={records} onSaved={saved} />;
}

async function openPane(records: InboxAnnotationRecord[], onSaved: (record: InboxAnnotationRecord) => void = () => {}) {
  const noop = () => {};
  host = document.createElement('div');
  host.className = 'pn-inbox';
  document.body.appendChild(host);
  await act(async () => {
    root = createRoot(host!);
    root.render(
      <Thread
        first={records}
        agent="Claude Code"
        projectName="api"
        projectRoot="/work/api"
        version="current"
        onVersion={noop}
        full={false}
        onToggleFull={noop}
        focusId={null}
        readOnly={false}
        onSaved={onSaved}
        onRemoved={noop}
        onOpenAt={noop}
        onClose={noop}
        strip={{ picks: 0, annotations: 0, onWriteReply: noop }}
      />,
    );
  });
  for (let i = 0; i < 200 && !host.querySelector('[data-sheet-viewer], [data-download-card]'); i++) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  }
}

async function close() {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
}

const cell = (name: string) => host!.querySelector<HTMLElement>(`[data-sheet-cell="${name}"]`)!;
const popover = () => document.querySelector<HTMLElement>('[data-comment-popover]');
const field = () => popover()!.querySelector<HTMLTextAreaElement>('textarea')!;
const settle = (ms = 10) => act(async () => new Promise((resolve) => setTimeout(resolve, ms)));

async function pick(name: string) {
  await act(async () => {
    cell(name).dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    cell(name).dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
}

async function type(words: string) {
  const area = field();
  await act(async () => {
    area.focus();
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(area, words);
    area.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function send() {
  await act(async () => {
    field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', metaKey: true, ctrlKey: true, bubbles: true, cancelable: true }));
  });
}

test.skipIf(!hasDom)('an .xlsx opens as its sheets; a comment on a cell is saved with its anchor, badged, and back on reopening', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  const calls = serve(await revenueWorkbook());
  const saved: InboxAnnotationRecord[] = [];
  await openPane([], (record) => saved.push(record));

  expect(host!.querySelector('[data-download-card]')).toBeNull();
  expect(calls[0]!.url).toBe(`/api/inbox/attachments/${sheetFile.id}/download`);
  expect(cell('C7').textContent).toBe('1,350,000');

  await act(async () => {
    cell('C7').dispatchEvent(new MouseEvent('mousedown', { bubbles: true, button: 0 }));
    cell('C7').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  // The shared comment box, as on every other file.
  expect(popover()!.textContent).toContain('Revenue!C7 = 1,350,000');
  await type('Exclude the one-off Acme deal from this total.');
  await send();
  for (let i = 0; i < 50 && saved.length === 0; i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));

  const post = calls.find((c) => c.method === 'POST' && c.url.includes('/annotations'))!;
  expect(post.body).toMatchObject({ attachment_id: sheetFile.id, version: 'current' });
  expect(post.body!.annotation).toMatchObject({
    blockId: 'sheet',
    text: 'Exclude the one-off Acme deal from this total.',
    originalText: 'Revenue!C7 = 1,350,000',
    sheetAnchor: { v: 1, sheet: 'Revenue', range: 'C7', fingerprint: '1,350,000', headers: { row: 'EMEA', col: 'Q3' }, formula: '=SUM(C2:C6)' },
  });
  expect(saved).toHaveLength(1);

  // Opened again from the saved records (a reload): the badge is on its cell.
  await close();
  serve(await revenueWorkbook());
  await openPane(saved);
  const badges = [...host!.querySelectorAll('[data-sheet-badge]')];
  expect(badges.map((b) => b.getAttribute('data-sheet-badge'))).toEqual(['1']);
  // Nothing was reported unanchored: the comment landed on its cell again.
  expect(host!.textContent).not.toContain('Unanchored');
});

test.skipIf(!hasDom)('a file the reader refuses, or a window with no reader, shows the Download card with the reason', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  // Not a zip at all.
  serve(new TextEncoder().encode('this is not a workbook'));
  await openPane([]);
  for (let i = 0; i < 50 && !host!.querySelector('[data-download-card]'); i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  let card = host!.querySelector('[data-download-card]')!;
  expect(card.getAttribute('data-sheet-refusal')).toBe('not-a-zip');
  expect(card.textContent).toContain('It could not be read as a workbook here; download it to open it.');
  await close();

  // A password-protected workbook is an OLE compound file, not a zip.
  serve(new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, ...new Array(504).fill(0)]));
  await openPane([]);
  for (let i = 0; i < 50 && !host!.querySelector('[data-download-card]'); i++) await act(async () => new Promise((resolve) => setTimeout(resolve, 10)));
  card = host!.querySelector('[data-download-card]')!;
  expect(card.getAttribute('data-sheet-refusal')).toBe('encrypted');
  expect(card.textContent).toContain('It is password-protected; download it to open it.');
  // Named as its tile names it, not by its extension.
  expect(card.textContent).toContain('Spreadsheet, ');
  expect(card.textContent).not.toContain('XLSX file');
  await close();

  // No reader registered (a host that does not carry one): a download, nothing fetched.
  setSheetParser(null);
  const calls = serve(await revenueWorkbook());
  await openPane([]);
  card = host!.querySelector('[data-download-card]')!;
  expect(card.getAttribute('data-sheet-refusal')).toBe('no-reader');
  expect(calls.filter((c) => c.url.includes('/download'))).toEqual([]);
});

test.skipIf(!hasDom)('in a narrow pane the grid starts at its left edge and the sheet tabs stay in the viewer and switch sheets', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  serve(await revenueWorkbook());
  await openPane([]);
  // The file area stretches the viewer and scrolls only inside the grid (inbox.css): no centred, overflowing column.
  const view = host!.querySelector<HTMLElement>('[data-sheet-view]')!;
  expect(view.classList.contains('ib-sheetview')).toBe(true);
  const css = readFileSync(join(import.meta.dir, 'inbox.css'), 'utf8');
  expect(css).toContain('.ib-docscroll.ib-sheetview { overflow: hidden; align-items: stretch; }');
  expect(css).toContain('.ib-sheetview > [data-sheet-viewer] { flex: 1 1 0; min-height: 0; min-width: 0; }');
  // A desktop toast rises above the sheet tabs. Written as the file's desktop query: the CSS build turns a
  // `not (a or b)` query into `not all`, which matches nothing. The window's build keys it on the page mark the
  // sheet view holds on `.pn-inbox` (pageMarks.ts), never on a `:has()` over the whole window.
  expect(css).toContain(
    '@media (min-width: 1024px), (min-width: 768px) and (min-height: 501px), (min-width: 768px) and (pointer: fine) {\n  .pn-inbox:has([data-sheet-view]) .ib-toast { bottom: 64px; }',
  );
  expect(host!.hasAttribute('data-ib-sheet-view')).toBe(true);
  view.style.width = '360px';
  const viewer = view.querySelector<HTMLElement>('[data-sheet-viewer]')!;
  const grid = viewer.querySelector<HTMLElement>('.overflow-auto')!;
  expect(grid.scrollLeft).toBe(0);
  // The tabs are the viewer's own last row, after the grid, never inside the scrolled area.
  const tabs = viewer.querySelector<HTMLElement>('[role="tablist"]')!;
  expect(viewer.lastElementChild).toBe(tabs);
  expect(grid.contains(tabs)).toBe(false);
  const scratch = tabs.querySelector<HTMLButtonElement>('[data-sheet-tab="Scratch"]')!;
  expect(scratch.textContent).toBe('Scratch (hidden)');
  grid.scrollLeft = 500;
  await act(async () => scratch.click());
  expect(scratch.getAttribute('aria-selected')).toBe('true');
  expect(cell('A1').textContent).toBe('hidden');
  expect(grid.scrollLeft).toBe(0);
});

test.skipIf(!hasDom)('words being written when the spreadsheet closes are back in the box on its cells when it opens again', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  const calls = serve(await revenueWorkbook());
  await openPane([]);
  await pick('C7');
  await type('Exclude the one-off Acme deal');
  // The file closes with the words unsent: no comment is saved.
  await close();
  expect(calls.filter((c) => c.method === 'POST' && c.url.includes('/annotations'))).toEqual([]);
  expect(popover()).toBeNull();

  serve(await revenueWorkbook());
  await openPane([]);
  for (let i = 0; i < 100 && !popover(); i++) await settle();
  expect(field().value).toBe('Exclude the one-off Acme deal');
  expect(popover()!.textContent).toContain('Revenue!C7');
});

const openTab = () => host!.querySelector('[role="tab"][aria-selected="true"]')!.getAttribute('data-sheet-tab');
const tab = (name: string) => act(async () => host!.querySelector<HTMLButtonElement>(`[data-sheet-tab="${name}"]`)!.click());
const until = async (done: () => boolean) => {
  for (let i = 0; i < 100 && !done(); i++) await settle();
  expect(done()).toBe(true);
};
const comments = (calls: Call[]) => calls.filter((c) => c.method === 'POST' && c.url.includes('/annotations')).map((c) => c.body!.annotation as InboxAnnotationRecord['annotation'] & { text: string });
/** Long enough for a kept comment's box to have opened, for the tests where none may. */
const LONG_ENOUGH = 400;

test.skipIf(!hasDom)('a comment saved meanwhile never moves the box being written in', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  let release = () => {};
  let held: Promise<void> = Promise.resolve();
  const calls = serve(await dealsWorkbook(), async () => held.then(() => true));
  await openPane([]);
  await pick('B2');
  await type('Who owns this?');
  await send();
  await until(() => host!.querySelector('[data-sheet-badge="1"]') !== null);
  await act(async () => host!.querySelector<HTMLButtonElement>('[data-sheet-badge="1"]')!.click());

  await tab('Costs');
  held = new Promise((resolve) => (release = resolve));
  await pick('B2');
  await type('Rent is out of date');
  await send();
  await pick('B3');
  await type('Travel needs');
  release();
  await until(() => host!.querySelector('[data-sheet-badge="2"]') !== null);
  await settle(50);

  expect(openTab()).toBe('Costs');
  expect(popover()!.textContent).toContain('Costs!B3');
  expect(field().value).toBe('Travel needs');
  await type('Travel needs a receipt');
  await send();
  await until(() => comments(calls).length === 3);
  expect(comments(calls)[2]).toMatchObject({ text: 'Travel needs a receipt', sheetAnchor: { sheet: 'Costs', range: 'B3' } });
});

test.skipIf(!hasDom)('words whose save is refused go back on their own cell, whatever sheet is open by then', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  let refuse = () => {};
  const held = new Promise<boolean>((resolve) => (refuse = () => resolve(false)));
  serve(await dealsWorkbook(), () => held);
  await openPane([]);
  await pick('B3');
  await type('Beta is wrong');
  await send();
  await tab('Costs');
  refuse();
  await until(() => popover() !== null);
  expect(openTab()).toBe('Deals');
  expect(popover()!.textContent).toContain('Deals!B3 = Beta');
  expect(field().value).toBe('Beta is wrong');
});

const rewriteWith = async (change: Parameters<typeof dealsWorkbook>[0], sha: string) => {
  serve(await dealsWorkbook(change));
  await act(async () => rewrite(sha.repeat(64)));
};
const escape = () => act(async () => void field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true, cancelable: true })));
const unsent = () => [...host!.querySelectorAll<HTMLElement>('[data-unsent-comment]')];
const press = (within: HTMLElement, name: string) => act(async () => [...within.querySelectorAll('button')].find((b) => b.textContent === name)!.click());

test.skipIf(!hasDom)('words kept from a closed file open where their value is now', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  serve(await dealsWorkbook());
  await openPane([]);
  await pick('B3');
  await type('Beta is wrong');
  await close();

  // The agent inserted a row: B3 is Acme now, Beta is B4.
  serve(await dealsWorkbook({ inserted: true }));
  await openPane([]);
  await until(() => popover() !== null);
  expect(popover()!.textContent).toContain('Deals!B4 = Beta');
  expect(field().value).toBe('Beta is wrong');
  await pick('B3');
  expect(field().value).toBe('');
});

test.skipIf(!hasDom)('the file rewritten under an open box: the box stays, and goes with its value', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  serve(await dealsWorkbook());
  await openPane([]);
  await pick('B3');
  await type('Beta is wrong');
  const box = field();

  await rewriteWith({ added: true }, 'b');
  await until(() => cell('B5')?.textContent === 'Delta');
  expect(field()).toBe(box);
  expect(popover()!.textContent).toContain('Deals!B3 = Beta');

  const calls = serve(await dealsWorkbook({ inserted: true }));
  await act(async () => rewrite('c'.repeat(64)));
  await until(() => cell('B3')?.textContent === 'Acme');
  expect(field()).toBe(box);
  expect(field().value).toBe('Beta is wrong');
  expect(popover()!.textContent).toContain('Deals!B4 = Beta');
  await send();
  await until(() => comments(calls).length === 1);
  expect(comments(calls)[0]).toMatchObject({ text: 'Beta is wrong', originalText: 'Deals!B4 = Beta', sheetAnchor: { range: 'B4', fingerprint: 'Beta' } });
});

test.skipIf(!hasDom)('the cell written on is gone: the box stays and says so, and its comment is saved Unanchored', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  serve(await dealsWorkbook());
  await openPane([]);
  await pick('B3');
  await type('Beta is wrong');
  const box = field();

  // Half written, it cannot be read: nothing closes.
  serve(new TextEncoder().encode('half a file'));
  await act(async () => rewrite('b'.repeat(64)));
  await settle(LONG_ENOUGH);
  expect(field()).toBe(box);

  const bytes = await dealsWorkbook({ removed: true });
  const calls = serve(bytes);
  await act(async () => rewrite('c'.repeat(64)));
  await until(() => cell('B3')?.textContent === 'Core');
  expect(field()).toBe(box);
  expect(field().value).toBe('Beta is wrong');
  expect(popover()!.textContent).toContain('Deals!B3 = Beta');
  expect(popover()!.querySelector('[data-sheet-box-lost]')).not.toBeNull();
  await send();
  await until(() => comments(calls).length === 1);
  expect(comments(calls)[0]).toMatchObject({ originalText: 'Deals!B3 = Beta', sheetAnchor: { range: 'B3', fingerprint: 'Beta' } });
  await until(() => host!.textContent!.includes('Unanchored'));
  expect(host!.querySelector('[data-sheet-badge]')).toBeNull();
});

test.skipIf(!hasDom)('words in a closed box: their cell opens them wherever it is; with no such cell they are listed, to finish or discard', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  serve(await dealsWorkbook());
  await openPane([]);
  await pick('B3');
  await type('Beta is wrong');
  await escape();
  expect(popover()).toBeNull();

  await rewriteWith({ inserted: true }, 'b');
  await until(() => cell('B3')?.textContent === 'Acme');
  expect(unsent()).toEqual([]);
  await pick('B3');
  expect(field().value).toBe('');
  await pick('B4');
  expect(field().value).toBe('Beta is wrong');
  await escape();

  await rewriteWith({ removed: true }, 'c');
  await until(() => unsent().length === 1);
  expect(unsent()[0]!.textContent).toContain('Deals!B4 = Beta');
  expect(unsent()[0]!.textContent).toContain('Beta is wrong');
  expect(fileCommentsUnsaved()).toBe(true);
  await press(unsent()[0]!, 'Finish');
  expect(field().value).toBe('Beta is wrong');
  expect(unsent()).toEqual([]);
  await escape();
  await press(unsent()[0]!, 'Discard');
  expect(unsent()).toEqual([]);
  expect(fileCommentsUnsaved()).toBe(false);
});

test.skipIf(!hasDom)('a comment kept for a cell that is gone opens and says so', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  serve(await dealsWorkbook());
  await openPane([]);
  await pick('B3');
  await type('Beta is wrong');
  await close();
  serve(await dealsWorkbook({ removed: true }));
  await openPane([]);
  await until(() => popover() !== null);
  expect(field().value).toBe('Beta is wrong');
  expect(popover()!.textContent).toContain('Deals!B3 = Beta');
  expect(popover()!.querySelector('[data-sheet-box-lost]')).not.toBeNull();
});

const PIPELINE = [['Owner', 'Deal', 'Status'], ['Ann', 'Acme', 'Open'], ['Ann', 'Beta', 'Open']];
const rewritePipeline = async (rows: (string | number)[][], sha: string) => {
  const calls = serve(await pipelineWorkbook(rows));
  await act(async () => rewrite(sha.repeat(64)));
  return calls;
};

test.skipIf(!hasDom)('rows that share a label: words never go over to the other row', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  serve(await pipelineWorkbook(PIPELINE));
  await openPane([]);
  await pick('C2');
  await type('Acme signed on Friday');
  const box = field();
  await rewritePipeline([PIPELINE[0]!, ['Ann', 'Acme', 'Won'], PIPELINE[2]!], 'b');
  await until(() => cell('C2').textContent === 'Won');
  expect(field()).toBe(box);
  expect(popover()!.textContent).toContain('Pipeline!C2 = Open');
  expect(popover()!.querySelector('[data-sheet-box-lost]')).not.toBeNull();
  await escape();

  await pick('C3');
  expect(field().value).toBe('');
  await type('Beta is on hold');
  const calls = await rewritePipeline([PIPELINE[0]!, ['Bob', 'Zenith', 'Open'], ['Ann', 'Acme', 'Won'], PIPELINE[2]!], 'c');
  await until(() => cell('B4')?.textContent === 'Beta');
  expect(popover()!.textContent).toContain('Pipeline!C4 = Open');
  await rewritePipeline([PIPELINE[0]!, ['Bob', 'Zenith', 'Open'], ['Ann', 'Acme', 'Won'], ['Ann', 'Core', 'Open'], PIPELINE[2]!], 'd');
  await until(() => cell('B5')?.textContent === 'Beta');
  expect(popover()!.textContent).toContain('Pipeline!C5 = Open');
  expect(calls.filter((c) => c.method === 'POST')).toEqual([]);
});

test.skipIf(!hasDom)('words whose cell is gone never open on another row that reads the same at their address', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  const head = ['Owner', 'Seats', 'Status'];
  serve(await pipelineWorkbook([head, ['Ann', 5, 'Open'], ['Ann', 7, 'Open']]));
  await openPane([]);
  await pick('C2');
  await type('Five seats is too few');
  await rewritePipeline([head, ['Ann', 9, 'Open'], ['Ann', 6, 'Open'], ['Ann', 7, 'Open']], 'b');
  await until(() => cell('B2').textContent === '9');
  await until(() => popover()!.querySelector('[data-sheet-box-lost]') !== null);
  await escape();
  await pick('C2');
  expect(field().value).toBe('');
  await type('Nine seats is fine');
  await escape();
  await pick('C2');
  expect(field().value).toBe('Nine seats is fine');
  expect(unsent().map((entry) => entry.textContent).join()).toContain('Five seats is too few');
});

test.skipIf(!hasDom)('a rewrite that leaves the cell where it was does not scroll', async () => {
  setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes));
  const rows = [PIPELINE[0]!, ...Array.from({ length: 200 }, (_, i) => ['Ann', `Deal ${i}`, 'Open'])];
  serve(await pipelineWorkbook(rows));
  await openPane([]);
  await pick('C3');
  await type('On hold');
  const grid = host!.querySelector<HTMLElement>('[data-sheet-viewer] .overflow-auto')!;
  grid.scrollTop = 700;
  await rewritePipeline([...rows, ['Bob', 'Last', 'Won']], 'b');
  await settle(LONG_ENOUGH);
  expect(popover()!.textContent).toContain('Pipeline!C3 = Open');
  expect(grid.scrollTop).toBe(700);
});

test.skipIf(!hasDom)("a comment on a date holds on a computer in another language, and the agent gets the date in none", async () => {
  const inLanguage = (locale: string) => setSheetParser(async () => (bytes) => parseSheetWorkbook(bytes, undefined, { locale }));
  inLanguage('de-DE');
  const calls = serve(await dealsWorkbook());
  const saved: InboxAnnotationRecord[] = [];
  await openPane([], (record) => saved.push(record));
  expect(cell('C3').textContent).toBe('9.12.2025');
  await pick('C3');
  await type('Too late');
  await send();
  await until(() => saved.length === 1);
  expect(comments(calls)[0]).toMatchObject({ originalText: 'Deals!C3 = 2025-12-09', sheetAnchor: { fingerprint: '2025-12-09' } });
  await close();

  inLanguage('en-US');
  serve(await dealsWorkbook());
  await openPane(saved);
  expect(cell('C3').textContent).toBe('12/9/2025');
  expect(host!.querySelector('[data-sheet-badge="1"]')).not.toBeNull();
  expect(host!.textContent).not.toContain('Unanchored');
});
