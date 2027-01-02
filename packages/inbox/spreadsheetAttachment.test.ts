/**
 * A spreadsheet attached in the Inbox: an `.xlsx` or `.xlsm` file is stored as a plain `file` and shown as its
 * sheets (`inboxViewKind` → `spreadsheet`); any other plain file stays a download. A comment on it is on cells: the
 * store keeps one only with `blockId: "sheet"` and a valid `sheetAnchor`, and the agent's feedback names the sheet,
 * the cells, their row and column headers and the formula.
 */
import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { InboxAnnotationRecord, InboxAttachmentState } from '@plannotator/core/inbox-types';
import { inboxAttachmentKindLabel, isInboxAnnotatableAttachment } from '@plannotator/core/inbox-types';
import type { SheetAnchor } from '@plannotator/core/sheet-anchor';
import { recordInboxAttachments } from '../shared/inbox/attachments';
import { InboxStore } from '../shared/inbox/store';
import { attachmentBlocks, attachmentFeedback, inboxViewKind } from './attachments';
import { commentsEmptyHint } from './components/commentsEmptyHint';
import { fileSwipeMode } from './fileSwipe';

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const anchor: SheetAnchor = {
  v: 1,
  sheet: 'Revenue',
  range: 'C7',
  fingerprint: '1,350,000',
  headers: { row: 'EMEA', col: 'Q3' },
  formula: '=SUM(C2:C6)',
};

test('an .xlsx or .xlsm file is shown as a spreadsheet; any other plain file, or a text kind, is not', () => {
  expect(inboxViewKind('file', 'revenue.xlsx')).toBe('spreadsheet');
  expect(inboxViewKind('file', 'Budget 2027.XLSM')).toBe('spreadsheet');
  expect(inboxViewKind('file', 'fixtures.zip')).toBe('file');
  expect(inboxViewKind('file', 'legacy.xls')).toBe('file');
  expect(inboxViewKind('file', 'sheet.ods')).toBe('file');
  expect(inboxViewKind('file', 'binary.xlsb')).toBe('file');
  expect(inboxViewKind('pdf', 'revenue.xlsx')).toBe('pdf');
  expect(isInboxAnnotatableAttachment('file', 'revenue.xlsx')).toBe(true);
  expect(isInboxAnnotatableAttachment('file', 'fixtures.zip')).toBe(false);
  // One name everywhere (tile, Download card, Artifacts): a spreadsheet, never "XLSX file".
  expect(inboxAttachmentKindLabel('file', 'Budget 2027.XLSM')).toBe('Spreadsheet');
  expect(inboxAttachmentKindLabel('file', 'fixtures.zip')).toBe('ZIP file');
  expect(attachmentBlocks('spreadsheet', '', 'revenue.xlsx')).toEqual([]);
  expect(commentsEmptyHint('spreadsheet', 'revenue.xlsx', false)).toBe('Select cells to comment');
  expect(fileSwipeMode('spreadsheet', false)).toBe('none');
});

const sheetFile: InboxAttachmentState = {
  id: 'att_01K7SSSSSSSSSSSSSSSSSSSSSS',
  name: 'revenue.xlsx',
  path: '/work/shop/finance/revenue.xlsx',
  named_path: null,
  kind: 'file',
  sent_sha256: 'a'.repeat(64),
  size: 9_000,
  sent_at: '2026-12-07T10:00:00.000Z',
  sent_mtime: '2026-12-07T10:00:00.000Z',
  message_id: 'msg_a',
  current: null,
  changed_since_sent: false,
  unavailable: null,
};

function sheetComment(id: string, text: string, sheetAnchor: SheetAnchor): InboxAnnotationRecord {
  return {
    id,
    project_id: 'prj_x',
    thread_id: 'msg_a',
    message_id: 'msg_a',
    attachment_id: sheetFile.id,
    path: sheetFile.path,
    version: 'current',
    annotation: { id, blockId: 'sheet', startOffset: 0, endOffset: 0, type: 'COMMENT', text, originalText: 'Revenue!C7 = 1,350,000', createdA: 1, sheetAnchor } as InboxAnnotationRecord['annotation'],
    created_at: '2026-12-07T11:00:00.000Z',
    updated_at: '2026-12-07T11:00:00.000Z',
    removed_at: null,
    sent_reply_id: null,
  };
}

test('the feedback names the sheet, the cells, their headers and the formula', () => {
  const range: SheetAnchor = { v: 1, sheet: 'Q1 Data', range: 'B4:D9', fingerprint: 'North, 12, 14' };
  const records = [sheetComment('c1', 'Exclude the one-off Acme deal from this total.', anchor), { ...sheetComment('c2', 'These rows double-count returns.', range), annotation: { ...sheetComment('c2', 'These rows double-count returns.', range).annotation, originalText: "'Q1 Data'!B4:D9 = North, 12, 14" } as InboxAnnotationRecord['annotation'] }];
  const text = attachmentFeedback(records, [sheetFile], new Map(), '/work/shop');
  expect(text).toContain(
    [
      '### 1. Feedback on: `Revenue!C7 = 1,350,000`',
      'Sheet `Revenue`, cell C7 (row `EMEA`, column `Q3`), formula `=SUM(C2:C6)`',
      '> Exclude the one-off Acme deal from this total.',
    ].join('\n'),
  );
  expect(text).toContain(["### 2. Feedback on: `'Q1 Data'!B4:D9 = North, 12, 14`", 'Sheet `Q1 Data`, cells B4:D9', '> These rows double-count returns.'].join('\n'));
});

async function world() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'plannotator-inbox-sheet-')));
  roots.push(root);
  const store = InboxStore.open(join(root, 'data'));
  const project = store.ensureProject({ name: 'shop', root });
  writeFileSync(join(root, 'revenue.xlsx'), Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]));
  writeFileSync(join(root, 'fixtures.zip'), Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array(18).fill(0)]));
  const attachments = await recordInboxAttachments(store.dir, ['revenue.xlsx', 'fixtures.zip'], { base: root, at: new Date().toISOString() });
  const message = store.sendMessage({
    project_id: project.id,
    author: { kind: 'agent', host: 'claude-code', session: 'a', name: 'Claude Code' },
    subject: 'Revenue',
    body: 'The Q3 numbers.',
    attachments,
  }).message;
  const [sheet, zip] = message.attachments!;
  return { store, sheet: sheet!, zip: zip! };
}

const base = { startOffset: 0, endOffset: 0, type: 'COMMENT', text: 'Exclude the Acme deal.', originalText: 'Revenue!C7 = 1,350,000', createdA: 1 };

test('the store keeps a comment on cells of a spreadsheet, and refuses one without a valid anchor or with another blockId', async () => {
  const { store, sheet, zip } = await world();
  expect(sheet.kind).toBe('file');
  const saved = store.saveAnnotation({ attachment_id: sheet.id, version: 'current', annotation: { id: 'ann-sheet', blockId: 'sheet', ...base, sheetAnchor: anchor } });
  expect((saved.annotation as { sheetAnchor?: unknown }).sheetAnchor).toEqual(anchor);

  expect(() => store.saveAnnotation({ attachment_id: sheet.id, version: 'current', annotation: { id: 'ann-none', blockId: 'sheet', ...base } })).toThrow(/annotation\.sheetAnchor/);
  expect(() => store.saveAnnotation({ attachment_id: sheet.id, version: 'current', annotation: { id: 'ann-bad', blockId: 'sheet', ...base, sheetAnchor: { ...anchor, range: 'C0' } } })).toThrow(/annotation\.sheetAnchor/);
  expect(() => store.saveAnnotation({ attachment_id: sheet.id, version: 'current', annotation: { id: 'ann-block', blockId: 'block-0', ...base, sheetAnchor: anchor } })).toThrow(/annotation\.blockId: "sheet" on a spreadsheet/);
  // Any other plain file is still a download: it takes no comments.
  expect(() => store.saveAnnotation({ attachment_id: zip.id, version: 'current', annotation: { id: 'ann-zip', blockId: 'sheet', ...base, sheetAnchor: anchor } })).toThrow(/offered as a download/);
});
