/**
 * `selectionSourceLines`: the lines an Ask AI question names for a text
 * selection (#1731). Failure to catch: the question naming a line the
 * selection is not on, or a different span than the exported annotation
 * made from the same selection would name.
 */
import { describe, expect, test } from 'bun:test';
import { codeDocumentBlocks, exportAnnotations, parseMarkdownToBlocks, selectionSourceLines } from './parser';
import { buildDefaultPrompt } from '../hooks/useAIChat';
import { AnnotationType } from '../types';

describe('Markdown table comment export', () => {
  const tableBlocks = parseMarkdownToBlocks([
    '---',
    'title: Rollout',
    '---',
    'Review the rollout',
    'before shipping.',
    '',
    '| Check | Status |',
    '| --- | --- |',
    '| Lint | Open |',
    '| Unit | Open |',
    '| Smoke | Open |',
  ].join('\n'));
  const [paragraph, table] = tableBlocks;
  const comment = (blockId: string, originalText: string) => ({
    id: 'a1', blockId, originalText, startOffset: 0, endOffset: originalText.length,
    type: AnnotationType.COMMENT, text: 'Decided.', createdA: 0,
  });

  test('identical cell text exports the selected row on each comment', () => {
    const exported = exportAnnotations(tableBlocks, [
      { ...comment(table.id, 'Open'), tableRowLineRange: { first: 2, last: 2 } },
      { ...comment(table.id, 'Open'), id: 'a2', tableRowLineRange: { first: 3, last: 3 } },
    ]);
    expect(exported).toContain('(line 9) Feedback on: "Open"');
    expect(exported).toContain('(line 10) Feedback on: "Open"');
  });

  test('a multi-row selection exports only the selected rows', () => {
    const exported = exportAnnotations(tableBlocks, [{
      ...comment(table.id, 'Open\nUnit\tOpen'),
      tableRowLineRange: { first: 2, last: 3 },
    }]);
    expect(exported).toContain('(lines 9–10) Feedback on: "Open\nUnit\tOpen"');
  });

  test('a table without outer pipes exports the selected row', () => {
    const blocks = parseMarkdownToBlocks(['Check | Status', '--- | ---', 'Lint | Open', 'Unit | Open'].join('\n'));
    const exported = exportAnnotations(blocks, [{ ...comment(blocks[0].id, 'Open'), tableRowLineRange: { first: 3, last: 3 } }]);
    expect(exported).toContain('(line 4) Feedback on: "Open"');
  });

  test('a table comment saved without row information still exports the table span', () => {
    expect(exportAnnotations(tableBlocks, [comment(table.id, 'Open')]))
      .toContain('(lines 7–11) Feedback on: "Open"');
  });

  test('a non-table comment exports the same feedback bytes', () => {
    expect(exportAnnotations(tableBlocks, [comment(paragraph.id, 'rollout')])).toBe(
      '# Plan Feedback\n\n' +
      "I've reviewed this plan and have 1 piece of feedback:\n\n" +
      '## 1. (lines 4–5) Feedback on: "rollout"\n' +
      '> Decided.\n\n---\n',
    );
  });
});

const DOC = [
  '---',
  'title: Frontmatter shifts every line',
  '---',
  '# Rollout',
  '',
  'Retry the job once.',
  '',
  'A paragraph that wraps',
  'over two source lines.',
  '',
  '- Retry the job once.',
  '',
  '```ts',
  'retry();',
  '```',
].join('\n');

const blocks = parseMarkdownToBlocks(DOC);
const idOf = (pred: (content: string, type: string) => boolean) => {
  const block = blocks.find((b) => pred(b.content, b.type));
  if (!block) throw new Error('block not found');
  return block.id;
};

describe('selectionSourceLines', () => {
  test('a one-line block names its own file line (frontmatter counted)', () => {
    const id = idOf((c, t) => t === 'paragraph' && c === 'Retry the job once.');
    expect(selectionSourceLines(blocks, [id])).toEqual({ lineStart: 6, lineEnd: 6 });
  });

  test('the same phrase in another block names that block\'s line', () => {
    const id = idOf((c, t) => t === 'list-item' && c === 'Retry the job once.');
    expect(selectionSourceLines(blocks, [id])).toEqual({ lineStart: 11, lineEnd: 11 });
  });

  test('a wrapped paragraph names its full span, like its exported annotation', () => {
    const id = idOf((c) => c.startsWith('A paragraph'));
    expect(selectionSourceLines(blocks, [id])).toEqual({ lineStart: 8, lineEnd: 9 });
  });

  test('a code block spans its fences', () => {
    const id = idOf((_, t) => t === 'code');
    expect(selectionSourceLines(blocks, [id])).toEqual({ lineStart: 13, lineEnd: 15 });
  });

  test('a selection over several blocks runs from the first start to the last end', () => {
    const first = idOf((c, t) => t === 'paragraph' && c === 'Retry the job once.');
    const last = idOf((c) => c.startsWith('A paragraph'));
    expect(selectionSourceLines(blocks, [last, first])).toEqual({ lineStart: 6, lineEnd: 9 });
  });

  // The question and the exported annotation from the same single-block
  // selection must name the same lines (multi-block selections are a range,
  // while the export names only the first block).
  test.each([
    ['a one-line paragraph after frontmatter', (c: string, t: string) => t === 'paragraph' && c === 'Retry the job once.', 'Retry the job'],
    ['a wrapped paragraph', (c: string) => c.startsWith('A paragraph'), 'A paragraph'],
  ])('for %s the question names the span the export heading prints', (_name, pred, quote) => {
    const id = idOf(pred);
    const lines = selectionSourceLines(blocks, [id])!;
    const prompt = buildDefaultPrompt({
      prompt: 'q',
      scope: { kind: 'selection', text: quote, sourcePath: '/d.md', ...lines },
    });
    const label = /Source: \/d\.md, (lines? [\d–]+)\n/.exec(prompt)?.[1];
    expect(label).toBeDefined();
    const exported = exportAnnotations(blocks, [{
      id: 'a1', blockId: id, startOffset: 0, endOffset: quote.length, type: AnnotationType.COMMENT,
      text: 'why?', originalText: quote, createdA: 0,
    }]);
    expect(exported).toContain(`(${label}) `);
  });

  // A config file is ONE code block (`codeDocumentBlocks`): the block's span
  // is the whole file, so a question naming it would point at every line.
  // The selection's own lines, matching its exported annotation, must win.
  test('in a whole-file code document the selection names its own lines, like its export', () => {
    const yaml = 'apiVersion: v1\nkind: Service\nmetadata:\n  name: web\n---\nkind: ConfigMap\n';
    const codeBlocks = codeDocumentBlocks(yaml, 'yaml');
    expect(selectionSourceLines(codeBlocks, ['block-0'], 'kind: ConfigMap')).toEqual({ lineStart: 6, lineEnd: 6 });
    expect(selectionSourceLines(codeBlocks, ['block-0'], 'metadata:\n  name: web')).toEqual({ lineStart: 3, lineEnd: 4 });
    const exported = exportAnnotations(codeBlocks, [{
      id: 'a1', blockId: 'block-0', startOffset: yaml.indexOf('kind: ConfigMap'), endOffset: yaml.length - 1,
      type: AnnotationType.COMMENT, text: 'why?', originalText: 'kind: ConfigMap', createdA: 0,
    }]);
    expect(exported).toContain('(line 6) ');
    // No selected text (the whole-block code toolbar): the file's span.
    expect(selectionSourceLines(codeBlocks, ['block-0'])).toEqual({ lineStart: 1, lineEnd: 6 });
  });

  // The same line twice in a code document: only a measured offset can tell
  // the copies apart. Without one (or with one that no longer holds the
  // quote) the label must not guess the first copy; it names the file's span.
  test('a repeated line in a code document names the copy at the offset, or the span without one', () => {
    const yaml = 'a:\n  enabled: true\nb:\n  enabled: true\n';
    const codeBlocks = codeDocumentBlocks(yaml, 'yaml');
    const second = yaml.lastIndexOf('enabled: true');
    expect(selectionSourceLines(codeBlocks, ['block-0'], 'enabled: true', second)).toEqual({ lineStart: 4, lineEnd: 4 });
    expect(selectionSourceLines(codeBlocks, ['block-0'], 'enabled: true')).toEqual({ lineStart: 1, lineEnd: 4 });
    const label = (startOffset: number) => exportAnnotations(codeBlocks, [{
      id: 'a1', blockId: 'block-0', startOffset, endOffset: startOffset + 13,
      type: AnnotationType.COMMENT, text: 'why?', originalText: 'enabled: true', createdA: 0,
    }]);
    expect(label(second)).toContain('(line 4) ');
    expect(label(0)).toContain('(lines 1–4) ');
    // A quote that appears once still names its line without an offset.
    expect(selectionSourceLines(codeBlocks, ['block-0'], 'b:')).toEqual({ lineStart: 3, lineEnd: 3 });
  });

  test('unknown and diff-view block ids name no line', () => {
    expect(selectionSourceLines(blocks, [])).toBeNull();
    expect(selectionSourceLines(blocks, ['nope', 'diff-block-3'])).toBeNull();
  });
});
