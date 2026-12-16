import { describe, expect, test } from 'bun:test';
import { semDiffRows } from './semDiffChanges';

type Range = [number, number] | null;
const op = (type: string, oldLines: Range, newLines: Range, extra: Record<string, unknown> = {}) =>
  ({ type, lines: { old: oldLines ? [{ start: oldLines[0], end: oldLines[1] }] : [], new: newLines ? [{ start: newLines[0], end: newLines[1] }] : [] }, ...extra }) as never;
const rows = (path: string, ops: never[], before: string[], after: string[]) => semDiffRows(path, ops, before.join('\n'), after.join('\n'));
const named = (result: ReturnType<typeof semDiffRows>) => result.changes.map((c) => [c.entityName, c.changeType]);

describe('the Semantic diff list names each change by its declaration', () => {
  test("an operation that carries the engine's symbol shows its kind, its name, its old name and its container", () => {
    const text = ['class Greeter {', '  greet() {', '    return 1;', '  }', '}'];
    const result = rows('src/greeter.ts', [op('renamed', [2, 4], [2, 4], { symbol: { name: 'greet', kind: 'method', oldName: 'hello', container: 'Greeter' } })], text, text);
    expect(result.changes.map((c) => [c.entityType, c.entityName, c.oldEntityName, c.container])).toEqual([['method', 'greet', 'hello', 'Greeter']]);
  });

  test('a symbol without a kind is not trusted: the row is named, and kinded, from the code as before', () => {
    const text = ['export function total(items) {', '  return items.length;', '}'];
    const result = rows('src/total.ts', [op('moved', [1, 3], [1, 3], { symbol: { name: 'wrong' } })], text, text);
    expect(result.changes.map((c) => [c.entityType, c.entityName])).toEqual([['function', 'total']]);
  });

  test('statements moved out of a function that stays, into a new function, are that function moved and edited, never a rename of the old one', () => {
    const before = ['def a(items):', '    total = len(items)', '    scaled = total * 2', '    return scaled', '', '', 'def z():', '    return 0'];
    const after = ['def a(items):', '    return helper(items)', '', '', 'def z():', '    return 0', '', '', 'def helper(items):', '    total = len(items)', '    scaled = total * 3', '    return scaled'];
    const result = rows('a.py', [op('movedWithEdit', [2, 4], [9, 12])], before, after);
    expect(result.changes.map((c) => [c.entityType, c.oldEntityName, c.entityName, c.changeType])).toEqual([['function', null, 'helper', 'moved & edited']]);
    // With `a` gone from the new text it is the rename it looks like.
    const renamed = ['def z():', '    return 0', '', '', 'def helper(items):', '    total = len(items)', '    scaled = total * 3', '    return scaled'];
    const gone = rows('a.py', [op('movedWithEdit', [2, 4], [5, 8]), op('deleted', [1, 1], null)], before, renamed);
    expect(gone.changes.map((c) => [c.oldEntityName, c.entityName, c.changeType])).toEqual([['a', 'helper', 'moved & edited']]);
    // The same statements moved into a new helper whose first line came as an added line of its own: still helper moved and edited.
    const split = rows('a.py', [op('movedWithEdit', [2, 4], [10, 12]), op('added', null, [9, 9])], before, after);
    expect(split.changes.map((c) => [c.entityType, c.oldEntityName, c.entityName, c.changeType])).toEqual([['function', null, 'helper', 'moved & edited']]);
  });

  test('a name the other side keeps as a local is not gone: a local unwrapped to the module, or a module const wrapped into a new function, is no rename', () => {
    const helper = ['const helper = (x: number) => {', '  const y = x * 2;', '  log(y);', '  return y + 1;', '};'];
    const z = ['export function z() {', '  return 0;', '}'];
    // Function a (gone) held only the local helper, which is now at module level; a's first and last lines come as deleted.
    const unwrapped = rows('src/a.ts', [op('movedWithEdit', [2, 6], [5, 9]), op('deleted', [1, 1], null), op('deleted', [7, 7], null)],
      ['export function a() {', ...helper.map((row) => `  ${row}`), '}', '', ...z], [...z, '', ...helper]);
    expect(unwrapped.changes.map((c) => [c.entityType, c.oldEntityName, c.entityName, c.changeType])).toEqual([['variable', null, 'helper', 'moved & edited'], ['function', null, 'a', 'deleted']]);
    // The module's helper (gone) is now a local of a new function b, whose first and last lines come as added.
    const wrapped = rows('src/b.ts', [op('movedWithEdit', [1, 5], [5, 9]), op('added', null, [4, 4]), op('added', null, [10, 10])],
      [...helper, '', ...z], [...z, '', 'export function b() {', ...helper.map((row) => `  ${row}`), '}']);
    expect(wrapped.changes.map((c) => [c.entityType, c.oldEntityName, c.entityName, c.changeType])).toEqual([['function', null, 'b', 'moved & edited']]);
  });

  test('checking that a renamed name is gone reads each side once, in time that grows with its lines: 20,000 locals in one function take well under half a second', () => {
    const big = ['function big() {', ...Array.from({ length: 20_000 }, (_, i) => `  const v${i} = ${i};`), '}'];
    const before = ['export function alpha() {', '  return 1;', '}', '', ...big];
    const after = [...big, '', 'export function first() {', '  return 1;', '}'];
    const started = performance.now();
    const result = rows('src/a.ts', [op('moved', [1, 3], [big.length + 2, big.length + 4])], before, after);
    const took = performance.now() - started;
    expect(result.changes.map((c) => [c.oldEntityName, c.entityName, c.changeType])).toEqual([['alpha', 'first', 'moved']]);
    expect(took).toBeLessThan(500);
  });

  test('a plain edit of a declaration the engine calls moved and edited is part of that row, which stays "moved & edited"', () => {
    const before = ['export function a() {', '  return 1;', '}', '', 'export function total(items) {', '  const n = items.length;', '  return n;', '}'];
    const after = ['export function total(items) {', '  const n = items.length + 1;', '  return n * 2;', '}', '', 'export function a() {', '  return 1;', '}'];
    const symbol = { name: 'total', kind: 'function' };
    const result = rows('src/total.ts', [op('movedWithEdit', [5, 8], [1, 4], { symbol }), op('edited', [7, 7], [3, 3], { symbol })], before, after);
    expect(result.changes.map((c) => [c.entityType, c.entityName, c.changeType, c.startLine, c.endLine])).toEqual([['function', 'total', 'moved & edited', 1, 4]]);
    // A statement added to it, named from the code, too.
    const added = rows('src/total.ts', [op('movedWithEdit', [5, 8], [1, 4], { symbol }), op('added', null, [3, 3])], before, after);
    expect(added.changes.map((c) => [c.entityName, c.changeType])).toEqual([['total', 'moved & edited']]);
  });

  test('a block that starts with the blank line above it is named by its own declaration, not the one before it', () => {
    const before = ['def late_fee(hours):', '    return 50 * hours'];
    const after = [...before, '', '', 'def night_surcharge(hour):', '    return 25'];
    expect(named(rows('ledger/fees.py', [op('added', null, [3, 6])], before, after))).toEqual([['night_surcharge', 'added']]);
  });

  test('a deleted function whose block starts with a blank line is still listed', () => {
    const before = ['export function a() {', '  return 1;', '}', '', 'export function legacyCode(name: string) {', '  return name;', '}'];
    const after = before.slice(0, 3);
    expect(named(rows('src/codes.ts', [op('deleted', [4, 7], null)], before, after))).toEqual([['legacyCode', 'deleted']]);
  });

  test('statements added inside a method make the method modified, not added', () => {
    const before = ['class Manifest:', '    def add(self, cargo):', '        self.items.append(cargo)'];
    const after = ['class Manifest:', '    def add(self, cargo):', '        if cargo.weight <= 0:', '            raise ValueError("no weight")', '        self.items.append(cargo)'];
    const result = rows('ledger/manifest.py', [op('added', null, [3, 4])], before, after);
    expect(result.changes.map((c) => [c.entityType, c.container, c.entityName, c.changeType])).toEqual([['method', 'Manifest', 'add', 'modified']]);
  });

  test('a module-level edit with no declaration is counted, not listed; a block led by a comment is named by the declaration under it', () => {
    const before = ["import { clock } from './clock';", '', 'export const A = 1;'];
    const after = ["import { clock, tz } from './clock';", '', 'export const A = 1;', '', '// The spring tides.', 'export function springTide(day: number) {', '  return day % 14 === 0;', '}'];
    const result = rows('src/tides.ts', [op('edited', [1, 1], [1, 1]), op('added', null, [4, 8])], before, after);
    expect(named(result)).toEqual([['springTide', 'added']]);
    expect(result.orphans).toBe(1);
  });

  describe('where the engine names nothing, a change under a multi-line signature belongs to that declaration', () => {
    test('TypeScript method: the method, not its class', () => {
      const before = ['export class Greeter {', '  greet(', '    name: string,', '  ): string {', '    return name;', '  }', '}'];
      const after = ['export class Greeter {', '  greet(', '    name: string,', '  ): string {', '    const shout = name.toUpperCase();', '    return shout;', '  }', '}'];
      expect(named(rows('src/greeter.ts', [op('added', null, [5, 5]), op('edited', [5, 5], [6, 6])], before, after))).toEqual([['greet', 'modified']]);
    });

    test('Python function: the function, and a local is not listed as its own entity', () => {
      const before = ['def compute_total(', '    items,', '    rate,', '):', '    total = len(items)', '    return total * rate'];
      const after = ['def compute_total(', '    items,', '    rate,', '):', '    total = len(items)', '    bonus = 1', '    return total * rate + bonus'];
      const result = rows('ledger/totals.py', [op('added', null, [6, 6]), op('edited', [6, 6], [7, 7])], before, after);
      expect(named(result)).toEqual([['compute_total', 'modified']]);
      expect(result.orphans).toBe(0);
    });

    test('Go method: the method on its receiver', () => {
      const before = ['package ledger', '', 'func (l *Ledger) Add(', '\tx int,', ') int {', '\treturn x', '}'];
      const after = ['package ledger', '', 'func (l *Ledger) Add(', '\tx int,', ') int {', '\treturn x + 1', '}'];
      expect(named(rows('pkg/ledger.go', [op('edited', [6, 6], [6, 6])], before, after))).toEqual([['Add', 'modified']]);
    });
  });

  test('where the engine names nothing, a class member led by a JSDoc comment or a decorator is added by its own name, in its class', () => {
    const tsBefore = ['export class Greeter {', '  greet() {', '    return 1;', '  }', '}'];
    const tsAfter = ['export class Greeter {', '  greet() {', '    return 1;', '  }', '', '  /** Says goodbye. */', '  farewell() {', '    return 2;', '  }', '}'];
    const ts = rows('src/greeter.ts', [op('added', null, [5, 9])], tsBefore, tsAfter);
    expect(ts.changes.map((c) => [c.entityType, c.container, c.entityName, c.changeType])).toEqual([['method', 'Greeter', 'farewell', 'added']]);
    const pyBefore = ['class Ledger:', '    def add(self, entry):', '        return entry'];
    const pyAfter = [...pyBefore, '', '    @property', '    def size(self):', '        return 0'];
    const py = rows('ledger/ledger.py', [op('added', null, [4, 7])], pyBefore, pyAfter);
    expect(py.changes.map((c) => [c.entityType, c.container, c.entityName, c.changeType])).toEqual([['method', 'Ledger', 'size', 'added']]);
  });

  test('several engine operations about one declaration are one row; a rename of it keeps its own row', () => {
    const text = ['class Greeter {', '  greet() {', '    const a = 1;', '    const b = 2;', '    return a + b;', '  }', '}'];
    const greet = { name: 'greet', kind: 'method', container: 'Greeter' };
    const result = rows('src/greeter.ts', [
      op('edited', [3, 3], [3, 3], { symbol: greet }),
      op('edited', [4, 4], [4, 4], { symbol: greet }),
      op('renamed', [2, 6], [2, 6], { symbol: { ...greet, oldName: 'hello' } }),
    ], text, text);
    expect(result.changes.map((c) => [c.entityName, c.oldEntityName, c.changeType])).toEqual([['greet', null, 'modified'], ['greet', 'hello', 'renamed']]);
  });

  test("where the engine names nothing, an edit of a method's signature and a statement added to its body are one row", () => {
    const before = ['class A {', '  run(a) {', '    return a;', '  }', '}'];
    const after = ['class A {', '  run(a, b) {', '    const c = b;', '    return a;', '  }', '}'];
    const result = rows('src/a.ts', [op('edited', [2, 2], [2, 2]), op('added', null, [3, 3])], before, after);
    expect(result.changes.map((c) => [c.entityType, c.container, c.entityName, c.changeType])).toEqual([['method', 'A', 'run', 'modified']]);
  });

  test('where the engine names nothing, a function added in a Rust impl or a Swift extension is a method of that type', () => {
    const rsBefore = ['struct S;', '', 'impl S {', '    fn a(&self) -> i32 {', '        1', '    }', '}'];
    const rsAfter = ['struct S;', '', 'impl S {', '    fn a(&self) -> i32 {', '        1', '    }', '', '    fn b(&self) -> i32 {', '        2', '    }', '}'];
    const rs = rows('src/s.rs', [op('added', null, [7, 10])], rsBefore, rsAfter);
    expect(rs.changes.map((c) => [c.entityType, c.container, c.entityName, c.changeType])).toEqual([['method', 'S', 'b', 'added']]);
    const swBefore = ['extension Cart {', '    func count() -> Int {', '        return 0', '    }', '}'];
    const swAfter = ['extension Cart {', '    func count() -> Int {', '        return 0', '    }', '', '    func total() -> Int {', '        return 1', '    }', '}'];
    const sw = rows('Cart.swift', [op('added', null, [5, 8])], swBefore, swAfter);
    expect(sw.changes.map((c) => [c.entityType, c.container, c.entityName, c.changeType])).toEqual([['method', 'Cart', 'total', 'added']]);
  });

  test('a Java or C# line of many `<a> ` tokens is read quickly, and generic methods still parse', async () => {
    const { shortName } = await import('./semDiffChanges');
    for (const line of ['<a> '.repeat(5000), '<a> '.repeat(100), `    ${'<a> '.repeat(100)}x(`]) {
      const start = performance.now();
      shortName(line, 'A.java');
      shortName(line, 'A.cs');
      expect(performance.now() - start).toBeLessThan(50);
    }
    expect(shortName('    public <T> List<T> map(Function<T, Map<String, List<T>>> f) {', 'A.java')).toBe('map');
    expect(shortName('    Map<String, List<Integer>> index() {', 'A.java')).toBe('index');
    expect(shortName('        final List<String> names = new ArrayList<>();', 'A.java')).toBe('        final List<String> names = new ArrayList<>();');
  });

  test('a moved or renamed block with no declaration keeps its row: only plain edits become orphans', () => {
    const text = ['describe("greeter", () => {', '  test("greets", () => {', '    expect(1).toBe(1);', '  });', '});'];
    const result = rows('src/greeter.test.ts', [op('moved', [2, 2], [2, 2])], text, text);
    expect(result.changes).toHaveLength(1);
    expect(result.orphans).toBe(0);
  });
});
