import { describe, expect, test } from 'bun:test';
import { languageForPath, semanticDiffFile } from '@plannotator/sem-jiff';
import type { SemanticDiffOkResponse } from '@plannotator/shared/semantic-diff-types';
import { formatSummary } from '../dock/panels/ReviewSemanticDiffPanel';
import { statusWord } from '../dock/panels/semanticDiffShared';
import { semDiffRows } from './semDiffChanges';
import type { SemDiffClient } from './semDiffClient';
import { computeReviewSemanticDiff } from './semanticDiffSource';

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

  // A local declared in a function's body is an edit of that function, never a row of its own.
  const locals: [path: string, before: string, after: string, row: string[]][] = [
    ['a.ts', lines('export function compute(items: number[]): number {', '  const sum = items.length;', '  return sum;', '}'), lines('export function compute(items: number[]): number {', '  const sum = items.length;', '  const total = sum * 2;', '  let more = total + 1;', '  return sum;', '}'), ['function', '', 'compute', 'modified']],
    ['a.tsx', lines('export function View() {', '  const a = 1;', '  return <div>{a}</div>;', '}'), lines('export function View() {', '  const a = 1;', '  const b = a + 1;', '  return <div>{a}</div>;', '}'), ['function', '', 'View', 'modified']],
    ['a.js', lines('class A {', '  run() {', '    let a = 1;', '    return a;', '  }', '}'), lines('class A {', '  run() {', '    let a = 1;', '    var b = a + 1;', '    return a;', '  }', '}'), ['method', 'A', 'run', 'modified']],
    ['a.py', lines('class A:', '    def run(self):', '        a = 1', '        return a'), lines('class A:', '    def run(self):', '        a = 1', '        b: int = a + 1', '        c, d = 1, 2', '        return a'), ['method', 'A', 'run', 'modified']],
    ['a.go', lines('package a', '', 'func Compute(items []int) int {', '\ts := len(items)', '\treturn s', '}'), lines('package a', '', 'func Compute(items []int) int {', '\ts := len(items)', '\ttotal := s * 2', '\tvar more int = total', '\treturn s', '}'), ['function', '', 'Compute', 'modified']],
    ['a.rs', lines('fn compute(items: &[i32]) -> usize {', '    let s = items.len();', '    s', '}'), lines('fn compute(items: &[i32]) -> usize {', '    let s = items.len();', '    let mut total = s * 2;', '    s', '}'), ['function', '', 'compute', 'modified']],
    ['A.java', lines('class A {', '    int compute(int[] items) {', '        int s = items.length;', '        return s;', '    }', '}'), lines('class A {', '    int compute(int[] items) {', '        int s = items.length;', '        final List<String> names = new ArrayList<>();', '        Map<String, List<Integer>> m = new HashMap<>();', '        var u = compute(items);', '        return s;', '    }', '}'), ['method', 'A', 'compute', 'modified']],
    ['A.cs', lines('class A {', '    int Compute(int[] items) {', '        var s = items.Length;', '        return s;', '    }', '}'), lines('class A {', '    int Compute(int[] items) {', '        var s = items.Length;', '        List<int> xs = new List<int>();', '        var more = s;', '        return s;', '    }', '}'), ['method', 'A', 'Compute', 'modified']],
    ['a.php', lines('<?php', 'class A {', '    public function run() {', '        $a = 1;', '        return $a;', '    }', '}'), lines('<?php', 'class A {', '    public function run() {', '        $a = 1;', '        $b = $a + 1;', '        $c[] = 2;', '        return $a;', '    }', '}'), ['method', 'A', 'run', 'modified']],
    ['a.rb', lines('def compute(items)', '  s = items.length', '  s', 'end'), lines('def compute(items)', '  s = items.length', '  total = s * 2', '  s', 'end'), ['function', '', 'compute', 'modified']],
    ['a.kt', lines('fun compute(items: List<Int>): Int {', '    val s = items.size', '    return s', '}'), lines('fun compute(items: List<Int>): Int {', '    val s = items.size', '    val total = s * 2', '    var more = total', '    return s', '}'), ['function', '', 'compute', 'modified']],
    ['a.swift', lines('func compute(items: [Int]) -> Int {', '    let s = items.count', '    return s', '}'), lines('func compute(items: [Int]) -> Int {', '    let s = items.count', '    let total = s * 2', '    var more = total', '    return s', '}'), ['function', '', 'compute', 'modified']],
  ];
  for (const [path, before, after, row] of locals) {
    test(`${path.split('.').at(-1)}: a local added to or removed from a function marks the function modified`, async () => {
      expect(await rowsOf(path, before, after)).toEqual({ rows: [row], orphans: 0 });
      expect(await rowsOf(path, after, before)).toEqual({ rows: [row], orphans: 0 });
    });
  }

  test('Kotlin and Swift: a property added to a class is its own row; a local in a nested block of a method is an edit of the method', async () => {
    expect(await rowsOf(
      'cart.kt',
      lines('class Cart {', '    val items = listOf<Int>()', '', '    fun compute(): Int {', '        val s = items.size', '        return s', '    }', '}'),
      lines('class Cart {', '    val items = listOf<Int>()', '    val discount = 2', '', '    fun compute(): Int {', '        val s = items.size', '        if (s > 0) {', '            val total = s * 2', '        }', '        return s', '    }', '}'),
    )).toEqual({ rows: [['property', 'Cart', 'discount', 'added'], ['method', 'Cart', 'compute', 'modified']], orphans: 0 });
    expect(await rowsOf(
      'cart.swift',
      lines('struct Cart {', '    var items: [Int] = []', '    func compute() -> Int {', '        let s = items.count', '        return s', '    }', '}'),
      lines('struct Cart {', '    var items: [Int] = []', '    var discount: Int = 0', '    func compute() -> Int {', '        let s = items.count', '        let total = s * 2', '        return s', '    }', '}'),
    )).toEqual({ rows: [['property', 'Cart', 'discount', 'added'], ['method', 'Cart', 'compute', 'modified']], orphans: 0 });
  });

  test('two classes each with render: an edit the engine names in A.render and a statement added to B.render are two rows, each in its own class', async () => {
    const before = lines(
      'export class A {', '  render() {', '    const a = 1;', '    return a;', '  }', '}', '',
      'export class B {', '  render() {', '    const b = 1;', '    return b;', '  }', '}',
    );
    const after = lines(
      'export class A {', '  render() {', '    const a = 2;', '    return a;', '  }', '}', '',
      'export class B {', '  render() {', '    const b = 1;', '    console.log(b);', '    return b;', '  }', '}',
    );
    expect(await rowsOf('src/views.ts', before, after)).toEqual({
      rows: [
        ['method', 'A', 'render', 'modified'],
        ['method', 'B', 'render', 'modified'],
      ],
      orphans: 0,
    });
  });

  test('declarations sharing a name stay apart: a const and a type of one name, and overloads', async () => {
    expect(await rowsOf(
      'src/user.ts',
      lines("import { z } from 'zod';", '', 'export const User = z.object({ name: z.string() });'),
      lines("import { z } from 'zod';", '', 'export const User = z.object({ name: z.string(), age: z.number() });', '', 'export type User = z.infer<typeof User>;'),
    )).toEqual({ rows: [['variable', '', 'User', 'modified'], ['type', '', 'User', 'added']], orphans: 0 });
    const one = lines('class Calc {', '    int add(int a) {', '        return a + 1;', '    }', '}');
    const two = (...body: string[]) => lines('class Calc {', '    int add(int a) {', '        return a + 2;', '    }', '', '    String add(String a) {', ...body, '        return a;', '    }', '}');
    // One overload edited, one added; then one edited by the engine and one given a statement.
    expect((await rowsOf('src/Calc.java', one, two())).rows).toEqual([
      ['method', 'Calc', 'add', 'modified'],
      ['method', 'Calc', 'add', 'added'],
    ]);
    const both = lines('class Calc {', '    int add(int a) {', '        return a + 1;', '    }', '', '    String add(String a) {', '        return a;', '    }', '}');
    expect((await rowsOf('src/Calc.java', both, two('        String b = a;'))).rows).toEqual([
      ['method', 'Calc', 'add', 'modified'],
      ['method', 'Calc', 'add', 'modified'],
    ]);
    // Two edits far apart in one overload are still one row.
    const far = (x: string, y: string) => lines('class Calc {', '    int add(int a) {', `        int s = ${x};`, '        s += 1;', '        s += 2;', '        s += 3;', '        s += 4;', `        return s + ${y};`, '    }', '', '    int add(String a) {', '        return 0;', '    }', '}');
    expect((await rowsOf('src/Calc.java', far('a', '1'), far('a * 2', '7'))).rows).toEqual([['method', 'Calc', 'add', 'modified']]);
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

  // A variable in a block that is not a class body (a field's arrow function, Kotlin `init`, a JS `static` block) is a local.
  test('a local in a class field arrow function, a Kotlin init block or a JS static block is an edit of that member or of the class, never a field', async () => {
    const field = (...body: string[]) => lines('export class A {', '  private onClick = async (e: Event) => {', '    const x = 1;', ...body, '    return x;', '  };', '}');
    expect(await rowsOf('src/a.ts', field(), field('    const y = 2;'))).toEqual({ rows: [['method', 'A', 'onClick', 'modified']], orphans: 0 });
    expect(await rowsOf('src/a.ts', field('    const y = 2;'), field())).toEqual({ rows: [['method', 'A', 'onClick', 'modified']], orphans: 0 });
    const init = (...body: string[]) => lines('class A {', '    init {', '        val x = 1', ...body, '    }', '}');
    expect(await rowsOf('a.kt', init(), init('        val y = 2'))).toEqual({ rows: [['class', '', 'A', 'modified']], orphans: 0 });
    const block = (...body: string[]) => lines('class A {', '  static {', '    let x = 1;', ...body, '  }', '}');
    expect(await rowsOf('a.js', block(), block('    let y = 2;'))).toEqual({ rows: [['class', '', 'A', 'modified']], orphans: 0 });
    // A companion object holds members: its property is its own row.
    const companion = (...body: string[]) => lines('class A {', '    companion object {', '        val X = 1', ...body, '    }', '}');
    expect(await rowsOf('a.kt', companion(), companion('        val Y = 2'))).toEqual({ rows: [['property', 'A.Companion', 'Y', 'added']], orphans: 0 });
  });

  test('Go: a method appended where the engine reports each line apart (the old file has no final newline) is added; a deleted one is deleted; an edited one stays modified', async () => {
    const base = ['package dock', '', 'type Dock struct {', '\tslots []int', '}', '', 'func (d *Dock) Take() int {', '\treturn len(d.slots)', '}'];
    const free = ['', 'func (d *Dock) Free(i int) {', '\td.slots = append(d.slots, i)', '\tif len(d.slots) > 8 {', '\t\td.slots = d.slots[1:]', '\t}', '}'];
    const free_ = (rows: string[][]) => rows.filter((row) => row[2] === 'Free');
    expect(free_((await rowsOf('dock.go', base.join('\n'), [...base, ...free].join('\n'))).rows)).toEqual([['method', 'Dock', 'Free', 'added']]);
    expect(free_((await rowsOf('dock.go', [...base, ...free].join('\n'), base.join('\n'))).rows)).toEqual([['method', 'Dock', 'Free', 'deleted']]);
    const edited = [...base, ...free.map((line) => line.replace('> 8', '> 16')), '', 'func (d *Dock) Len() int {', '\treturn len(d.slots)', '}'];
    expect(free_((await rowsOf('dock.go', lines(...base, ...free), lines(...edited))).rows)).toEqual([['method', 'Dock', 'Free', 'modified']]);
  });

  const alpha = (name: string, ...extra: string[]) => [`export function ${name}(items: number[]) {`, '  const total = items.length;', ...extra, '  log(total);', '  return total + 1;', '}'];
  const others = ['export function beta() {', '  return 1;', '}', '', 'export function gamma() {', '  return 2;', '}'];

  test('TypeScript: a function moved and edited is one "moved, edited" row, and the summary counts it as moved & edited', async () => {
    const before = lines(...others, '', ...alpha('alpha'));
    const after = lines(...alpha('alpha', '  if (total > 10) {', '    warn(total);', '    audit(total);', '  }'), '', ...others);
    const client: SemDiffClient = {
      supports: (path) => path.endsWith('.ts'),
      diff: async () => null,
      attempt: async (path, oldText, newText) => ({ result: null, failed: false, operations: (await semanticDiffFile(languageForPath(path)!, oldText, newText, path)).semanticOperations }),
      dispose: () => {},
    };
    const answer = (await computeReviewSemanticDiff([{ path: 'src/a.ts', status: 'modified', patch: '@@ -1 +1 @@' }], client, async () => ({ oldContent: before, newContent: after }), new AbortController().signal)) as SemanticDiffOkResponse;
    expect(answer.changes.map((c) => `${c.entityType} ${c.entityName} ${statusWord(c.changeType)}`)).toEqual(['function alpha moved, edited']);
    expect(formatSummary(answer)).toBe('Summary: 0 added, 0 modified, 0 deleted, 1 moved & edited across 1 files');
  });

  test('TypeScript and Python: a function moved and renamed, up or down, is one row, old -> new, never also a deleted or added one', async () => {
    const named = async (path: string, before: string, after: string) => {
      const result = await semanticDiffFile(languageForPath(path)!, before, after, path);
      return semDiffRows(path, result.semanticOperations, before, after).changes.map((c) => [c.entityType, c.oldEntityName, c.entityName, c.changeType]);
    };
    const moved = ['function', 'alpha', 'first', 'moved & edited'];
    // Down: the engine reports the old first line deleted and the rest moved and edited.
    expect((await named('src/a.ts', lines(...alpha('alpha'), '', ...others), lines(...others, '', ...alpha('first')))).filter((row) => row[3] !== 'moved')).toEqual([moved]);
    // Up, with an edit too: the new first line comes as added.
    expect(await named('src/a.ts', lines(...others, '', ...alpha('alpha')), lines(...alpha('first', '  warn(total);'), '', ...others))).toEqual([moved]);
    const py = (name: string) => [`def ${name}(items):`, '    total = len(items)', '    log(total)', '    return total + 1'];
    const pyOthers = ['def beta():', '    return 1', '', '', 'def gamma():', '    return 2'];
    expect((await named('a.py', lines(...py('alpha'), '', '', ...pyOthers), lines(...pyOthers, '', '', ...py('first')))).filter((row) => row[3] !== 'moved')).toEqual([moved]);
  });

  test('TypeScript: a block moved between a function and the module is never called a rename of the function', async () => {
    const named = async (path: string, before: string, after: string) => {
      const result = await semanticDiffFile(languageForPath(path)!, before, after, path);
      return semDiffRows(path, result.semanticOperations, before, after).changes.map((c) => [c.entityType, c.oldEntityName, c.entityName, c.changeType]);
    };
    const z = ['export function z() {', '  return 0;', '}'];
    // A multi-line const moved out of function a (which stays) to module level: it is the const, moved, not `a -> opts`.
    const opts = ['const opts = {', '  retries: 3,', '  timeoutMs: 5000,', '  backoff: 2,', '  jitter: true,', '};'];
    expect(await named('src/a.ts',
      lines('export function a() {', ...opts.map((row) => `  ${row}`), '  return run(opts);', '}', '', ...z),
      lines('export function a() {', '  return run(opts);', '}', '', ...z, '', ...opts))).toEqual([['variable', null, 'opts', 'moved & edited']]);
    // A module-level arrow function moved into function b (which was there before) as a local: b is modified, not `helper -> b`.
    const helper = ['const helper = (x: number) => {', '  const y = x * 2;', '  log(y);', '  return y + 1;', '};'];
    expect(await named('src/b.ts',
      lines(...helper, '', ...z, '', 'export function b() {', '  return 1;', '}'),
      lines(...z, '', 'export function b() {', ...helper.map((row) => `  ${row}`), '  return helper(1);', '}'))).toEqual([['function', null, 'b', 'modified']]);
    // Function a's local helper moved to module level and a deleted: the engine reports a's first line apart, but helper
    // was declared before (as a local), so it is helper moved and a deleted, not `a -> helper`.
    // b is added: since sem-jiff 0.2.4 (rule EDIT_WHOLE) the engine drops an edit pairing b with a line helper's move owns.
    expect(await named('src/a.ts',
      lines(...others, '', 'export function a() {', ...helper.map((row) => `  ${row}`), '  return helper(2);', '}'),
      lines(...helper, '', ...others, '', 'export const b = helper(2);'))).toEqual([['variable', null, 'helper', 'moved & edited'], ['function', null, 'a', 'deleted'], ['variable', null, 'b', 'added']]);
  });
});
