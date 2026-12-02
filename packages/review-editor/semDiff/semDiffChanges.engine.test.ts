import { describe, expect, test } from 'bun:test';
import { languageForPath, semanticDiffFile } from '@plannotator/sem-jiff';
import { semDiffRows } from './semDiffChanges';

// The Semantic diff list's rows from the real engine: kind, container, name and change, per language.
const lines = (...rows: string[]) => `${rows.join('\n')}\n`;

async function rowsOf(path: string, before: string, after: string) {
  const result = await semanticDiffFile(languageForPath(path)!, before, after, path);
  const { changes, orphans } = semDiffRows(path, result.semanticOperations, before, after);
  return { rows: changes.map((c) => [c.entityType, c.container ?? '', c.entityName, c.changeType]), orphans };
}

describe('rows from the engine', () => {
  test('TypeScript: an edit and an added statement in a function with a multi-line signature are one row; a JSDoc-led method added to a class is its own row; an import is counted, not listed', async () => {
    const before = lines(
      "import { rate } from './rates';",
      '',
      'export function computeTotal(',
      '  items: number[],',
      '  scale: number,',
      '): number {',
      '  const sum = items.length;',
      '  return sum * scale * rate;',
      '}',
      '',
      'export class Greeter {',
      '  greet(name: string) {',
      '    const a = 1;',
      '    const b = 2;',
      '    const c = 3;',
      '    const d = 4;',
      '    return `${name}${a + b + c + d}`;',
      '  }',
      '}',
    );
    const after = lines(
      "import { rate, floor } from './rates';",
      '',
      'export function computeTotal(',
      '  items: number[],',
      '  scale: number,',
      '): number {',
      '  const sum = items.length + floor;',
      '  const extra = 2;',
      '  return sum * scale * rate + extra;',
      '}',
      '',
      'export class Greeter {',
      '  greet(name: string) {',
      '    const a = 10;',
      '    const b = 2;',
      '    const c = 3;',
      '    const d = 40;',
      '    return `${name}${a + b + c + d}`;',
      '  }',
      '',
      '  /** Says goodbye. */',
      '  farewell(name: string) {',
      '    return `bye ${name}`;',
      '  }',
      '}',
    );
    expect(await rowsOf('src/greeter.ts', before, after)).toEqual({
      rows: [
        ['function', '', 'computeTotal', 'modified'],
        ['method', 'Greeter', 'greet', 'modified'],
        ['method', 'Greeter', 'farewell', 'added'],
      ],
      orphans: 1,
    });
  });

  test('Python: a body edit under a black-style signature names the function; a method led by a decorator is added in its class', async () => {
    const before = lines(
      'import os',
      '',
      '',
      'def compute_total(',
      '    items,',
      '    rate,',
      '):',
      '    total = len(items)',
      '    return total * rate',
      '',
      '',
      'class Ledger:',
      '    def add(self, entry):',
      '        return entry',
    );
    const after = lines(
      'import os',
      'import sys',
      '',
      '',
      'def compute_total(',
      '    items,',
      '    rate,',
      '):',
      '    total = len(items) + 1',
      '    return total * rate',
      '',
      '',
      'class Ledger:',
      '    def add(self, entry):',
      '        return entry',
      '',
      '    @property',
      '    def size(self):',
      '        return 0',
    );
    expect(await rowsOf('ledger/totals.py', before, after)).toEqual({
      rows: [
        ['function', '', 'compute_total', 'modified'],
        ['method', 'Ledger', 'size', 'added'],
      ],
      orphans: 1,
    });
  });

  test('Go: a body edit under a multi-line signature names the function; a comment-led method is added on its receiver', async () => {
    const before = lines(
      'package ledger',
      '',
      'func ComputeTotal(',
      '\titems []int,',
      '\trate int,',
      ') int {',
      '\ttotal := len(items)',
      '\treturn total * rate',
      '}',
      '',
      'type Ledger struct{}',
      '',
      'func (l *Ledger) Add(x int) int {',
      '\treturn x',
      '}',
    );
    const after = lines(
      'package ledger',
      '',
      'func ComputeTotal(',
      '\titems []int,',
      '\trate int,',
      ') int {',
      '\ttotal := len(items) + 1',
      '\treturn total * rate',
      '}',
      '',
      'type Ledger struct{}',
      '',
      'func (l *Ledger) Add(x int) int {',
      '\treturn x',
      '}',
      '',
      '// Size reports how many entries there are.',
      'func (l *Ledger) Size() int {',
      '\treturn 0',
      '}',
    );
    expect(await rowsOf('pkg/ledger/ledger.go', before, after)).toEqual({
      rows: [
        ['function', '', 'ComputeTotal', 'modified'],
        ['method', 'Ledger', 'Size', 'added'],
      ],
      orphans: 0,
    });
  });

  test('a new file lists each of its declarations as added, a deleted file each of its declarations as deleted', async () => {
    const text = lines(
      "import { clock } from './clock';",
      '',
      '/** Tide height in metres. */',
      'export function tideHeight(hour: number): number {',
      '  return Math.sin(hour);',
      '}',
      '',
      'export class TideTable {',
      '  rows(): number[] {',
      '    return [];',
      '  }',
      '}',
      '',
      'export const SPRING_DAYS = 14;',
    );
    expect(await rowsOf('src/tides.ts', '', text)).toEqual({
      rows: [
        ['function', '', 'tideHeight', 'added'],
        ['class', '', 'TideTable', 'added'],
        ['variable', '', 'SPRING_DAYS', 'added'],
      ],
      orphans: 0,
    });
    expect((await rowsOf('src/tides.ts', text, '')).rows.map((row) => row.slice(2))).toEqual([
      ['tideHeight', 'deleted'],
      ['TideTable', 'deleted'],
      ['SPRING_DAYS', 'deleted'],
    ]);
  });
});
