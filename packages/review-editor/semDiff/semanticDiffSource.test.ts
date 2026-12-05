import { expect, test } from 'bun:test';
import type { SemanticDiffOkResponse } from '@plannotator/shared/semantic-diff-types';
import type { SemDiffAttempt, SemDiffClient } from './semDiffClient';
import { computeReviewSemanticDiff, SEM_DIFF_MAX_CHARS } from './semanticDiffSource';

test('a file with only ordinary edits is listed, its unnamed edits are counted as orphans, binary files are rows, and the summary counts them all', async () => {
  const before = "import { db } from './db';\n\nexport function total(items) {\n  return items.length;\n}\n";
  const after = "import { db, log } from './db';\n\nexport function total(items) {\n  return items.length + 1;\n}\n";
  const client: SemDiffClient = {
    supports: (path) => path.endsWith('.ts'),
    diff: async () => null,
    // What the engine answers for a file with nothing to draw: no result, its operations alongside.
    attempt: async () => ({
      result: null,
      failed: false,
      operations: [
        { type: 'edited', lines: { old: [{ start: 1, end: 1 }], new: [{ start: 1, end: 1 }] } },
        { type: 'edited', lines: { old: [{ start: 4, end: 4 }], new: [{ start: 4, end: 4 }] } },
      ] as never,
    }),
    dispose: () => {},
  };
  const binary = (path: string) => `diff --git a/${path} b/${path}\nindex 1111111..2222222 100644\nBinary files a/${path} and b/${path} differ\n`;
  const files = [
    { path: 'src/total.ts', status: 'modified', patch: '@@ -1 +1 @@' },
    { path: 'assets/logo.png', status: 'modified', patch: binary('assets/logo.png') },
    { path: 'data/huge.bin', status: 'modified', patch: `${binary('data/huge.bin')}#plannotator-oversized-file\n` },
    { path: 'docs/notes.toml', status: 'modified', patch: '@@ -1 +1 @@' },
  ];
  const answer = (await computeReviewSemanticDiff(files, client, async () => ({ oldContent: before, newContent: after }), new AbortController().signal)) as SemanticDiffOkResponse;
  expect(answer.changes.map((change) => [change.filePath, change.entityName, change.changeType])).toEqual([['src/total.ts', 'total', 'modified']]);
  expect(answer.binaryChanges).toEqual([{ changeType: 'binary', filePath: 'assets/logo.png', oldFilePath: null, fileStatus: 'modified' }]);
  expect(answer.summary).toMatchObject({ modified: 1, binary: 1, orphan: 1, fileCount: 2 });
});

test('a binary file with a code extension is one binary row: never read by the engine, counted once', async () => {
  const asked: string[] = [];
  const client: SemDiffClient = {
    supports: (path) => path.endsWith('.js'),
    diff: async () => null,
    attempt: async (path) => {
      asked.push(path);
      return { result: null, failed: false, operations: [{ type: 'added', lines: { old: [], new: [{ start: 1, end: 3 }] } }] as never };
    },
    dispose: () => {},
  };
  const patch = 'diff --git a/dist/app.min.js b/dist/app.min.js\nnew file mode 100644\nindex 0000000..2222222\nBinary files /dev/null and b/dist/app.min.js differ\n';
  // Were it read, the text would name a function.
  const read = async () => ({ oldContent: null, newContent: 'function boot() {\n  return 1;\n}\n' });
  const answer = (await computeReviewSemanticDiff([{ path: 'dist/app.min.js', status: 'added', patch }], client, read, new AbortController().signal)) as SemanticDiffOkResponse;
  expect(asked).toEqual([]);
  expect(answer.changes).toEqual([]);
  expect(answer.binaryChanges).toEqual([{ changeType: 'binary', filePath: 'dist/app.min.js', oldFilePath: null, fileStatus: 'added' }]);
  expect(answer.summary).toMatchObject({ binary: 1, added: 0, total: 1, fileCount: 1 });
});

const moved: SemDiffAttempt = {
  failed: false,
  result: {
    semanticOperations: [{ type: 'moved', lines: { old: [{ start: 1, end: 3 }], new: [{ start: 5, end: 7 }] } }] as never,
    semanticFolds: [],
    patch: '',
    summary: { skim: [], read: [] } as never,
  },
};

test('generated and oversized files are skipped before the worker, a failed file does not stop the rest, and the answer says which files were not read', async () => {
  const asked: string[] = [];
  const client: SemDiffClient = {
    supports: () => true,
    diff: async () => null,
    attempt: async (path) => {
      asked.push(path);
      return path === 'src/slow.ts' ? { result: null, failed: true } : moved;
    },
    dispose: () => {},
  };
  const text = 'function a() {}\n'.repeat(4);
  const huge = 'x'.repeat(SEM_DIFF_MAX_CHARS);
  const read = async (file: { path: string }) =>
    file.path === 'src/gone.ts'
      ? null
      : { oldContent: file.path === 'src/huge.ts' ? huge : text, newContent: file.path === 'src/huge.ts' ? `${huge}y` : `${text}\n` };
  const files = ['src/a.ts', 'src/gen.ts', 'src/huge.ts', 'src/slow.ts', 'src/gone.ts', 'src/b.ts'].map((path) => ({ path }));
  const answer = (await computeReviewSemanticDiff(files, client, read, new AbortController().signal, new Set(['src/gen.ts']))) as SemanticDiffOkResponse;
  expect(asked.sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/slow.ts']);
  expect(answer.summary.fileCount).toBe(2);
  expect(answer.changes.map((change) => change.filePath).sort()).toEqual(['src/a.ts', 'src/b.ts']);
  expect(Object.fromEntries((answer.unreadFiles ?? []).map((file) => [file.path, file.reason]))).toEqual({
    'src/gen.ts': 'generated',
    'src/huge.ts': 'too-large',
    'src/slow.ts': 'timed-out',
    'src/gone.ts': 'unreadable',
  });
});

test('a new or deleted file too big or too slow for the engine has no rows and is not a file that could not be read', async () => {
  const asked: string[] = [];
  const client: SemDiffClient = {
    supports: () => true,
    diff: async () => null,
    attempt: async (path) => {
      asked.push(path);
      return { result: null, failed: true };
    },
    dispose: () => {},
  };
  const huge = 'function a() {}\n'.repeat(SEM_DIFF_MAX_CHARS / 8);
  const read = async (file: { path: string }) =>
    file.path === 'src/big-new.ts' ? { oldContent: null, newContent: huge }
      : file.path === 'src/big-gone.ts' ? { oldContent: huge, newContent: null }
        : { oldContent: null, newContent: 'export function slow() {}\n' };
  const files = ['src/big-new.ts', 'src/big-gone.ts', 'src/slow-new.ts'].map((path) => ({ path }));
  const answer = (await computeReviewSemanticDiff(files, client, read, new AbortController().signal)) as SemanticDiffOkResponse;
  expect(asked).toEqual(['src/slow-new.ts']);
  expect(answer.changes).toEqual([]);
  expect(answer.unreadFiles).toBeUndefined();
  expect(answer.summary).toMatchObject({ fileCount: 0, total: 0 });
});

test('a new file is read against nothing and a deleted one the other way, so each of their declarations is listed and counted', async () => {
  const text = 'export function springTide() {\n  return 14;\n}\n\nexport class TideTable {}\n';
  const asked: [string, string, string][] = [];
  const client: SemDiffClient = {
    supports: () => true,
    diff: async () => null,
    // What the engine answers for a whole file against an empty side: one block, no symbol.
    attempt: async (path, oldText, newText) => {
      asked.push([path, oldText, newText]);
      const lines = { start: 1, end: 5 };
      return { result: null, failed: false, operations: [oldText === '' ? { type: 'added', lines: { old: [], new: [lines] } } : { type: 'deleted', lines: { old: [lines], new: [] } }] as never };
    },
    dispose: () => {},
  };
  const read = async (file: { path: string }) => (file.path === 'src/new.ts' ? { oldContent: null, newContent: text } : { oldContent: text, newContent: null });
  const answer = (await computeReviewSemanticDiff([{ path: 'src/new.ts' }, { path: 'src/old.ts' }], client, read, new AbortController().signal)) as SemanticDiffOkResponse;
  expect(asked.map(([path, oldText, newText]) => [path, oldText === '', newText === ''])).toEqual([['src/new.ts', true, false], ['src/old.ts', false, true]]);
  expect(answer.changes.map((change) => [change.filePath, change.entityType, change.entityName, change.changeType])).toEqual([
    ['src/new.ts', 'function', 'springTide', 'added'],
    ['src/new.ts', 'class', 'TideTable', 'added'],
    ['src/old.ts', 'function', 'springTide', 'deleted'],
    ['src/old.ts', 'class', 'TideTable', 'deleted'],
  ]);
  expect(answer.summary).toMatchObject({ added: 2, deleted: 2, fileCount: 2 });
});
