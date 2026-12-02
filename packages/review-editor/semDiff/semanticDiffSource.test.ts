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
