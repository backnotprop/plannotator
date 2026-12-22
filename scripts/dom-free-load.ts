/**
 * Loads, with no DOM, every module the DOM-listed test files import statically, and prints which files fail.
 * scripts/dom-test-allowlist.test.ts runs it as its own `bun test ./scripts/dom-free-load.ts` (the plain lane's
 * preloads, no DOM_TESTS, nothing else loaded yet). The plain lane loads every DOM-listed file too; a static import
 * that reaches code needing `window` at load (packages/inbox/spaces/spacesSidebar.test.tsx importing ../reviewOnly,
 * 2026-12-14) killed the whole full run with "ReferenceError: window is not defined". Such imports go behind the
 * file's `hasDom` gate (`hasDom ? await import(...) : {}`).
 *
 * DOM_FREE_LOAD_FILES (comma-separated repo paths) replaces the DOM list, for proving the check on one file.
 */
import { test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { dirname, relative, resolve } from 'node:path';
import { domListFiles } from './dom-gating';

/** The result, printed as one line: this mark, then the JSON. */
export interface DomFreeLoad {
  /** Modules imported; 0 means the check looked at nothing. */
  modules: number;
  hadDom: boolean;
  /** `<test file>: <import> -> <error> (at <where it threw>)`, or `<test file>: <error>` when its imports cannot be read; sorted. */
  failures: string[];
}
const DOM_FREE_LOAD_MARK = 'dom-free-load: ';

const repoRoot = resolve(import.meta.dir, '..');
const TEST_FILE = /\.test\.[cm]?[jt]sx?$/;
const firstLine = (error: unknown) => String(error instanceof Error ? error.message : error).split('\n')[0];

/** Where the load threw: the first stack frame in the repo's own code, else the first frame (a package's file, named from the package). */
function thrownAt(error: unknown): string {
  const frames = [...String((error as Error | null)?.stack ?? '').matchAll(/\(?(\/[^\s()]+:\d+:\d+)\)?$/gm)].map((m) => m[1]!);
  const own = frames.find((frame) => frame.startsWith(repoRoot) && !frame.includes('/node_modules/'));
  const frame = own ?? frames[0];
  if (!frame) return '';
  return ` (at ${frame.includes('/node_modules/') ? frame.slice(frame.lastIndexOf('/node_modules/') + 14) : relative(repoRoot, frame)})`;
}

test('every static import of a DOM-listed test file loads without a DOM', async () => {
  const files = (process.env.DOM_FREE_LOAD_FILES?.split(',') ?? domListFiles()).map((file) => resolve(repoRoot, file));
  // Bun's own scan, so type-only imports (which Bun drops at runtime) are left out exactly as the runtime does. A `.ts`
  // file is read as TS: a generic arrow or a `<T>x` cast is not valid TSX.
  const transpilers = { ts: new Bun.Transpiler({ loader: 'ts' }), tsx: new Bun.Transpiler({ loader: 'tsx' }) };
  const importers = new Map<string, { file: string; specifier: string }[]>();
  const failures: string[] = [];
  const scanned = new Set(files);
  for (const file of files) {
    try {
      for (const { kind, path: specifier } of transpilers[/x$/.test(file) ? 'tsx' : 'ts'].scanImports(readFileSync(file, 'utf8'))) {
        if (kind !== 'import-statement') continue;
        const target = Bun.resolveSync(specifier, dirname(file));
        // A test file imported for its tests would register them inside this one: scan its imports instead.
        if (TEST_FILE.test(target)) {
          if (!scanned.has(target)) {
            scanned.add(target);
            files.push(target);
          }
          continue;
        }
        importers.set(target, [...(importers.get(target) ?? []), { file: relative(repoRoot, file), specifier }]);
      }
    } catch (error) {
      failures.push(`${relative(repoRoot, file)}: ${firstLine(error)}`);
    }
  }
  for (const [target, users] of importers) {
    try {
      await import(target);
    } catch (error) {
      for (const { file, specifier } of users) failures.push(`${file}: ${specifier} -> ${firstLine(error)}${thrownAt(error)}`);
    }
  }
  const result: DomFreeLoad = { modules: importers.size, hadDom: typeof document !== 'undefined', failures: failures.sort() };
  console.log(DOM_FREE_LOAD_MARK + JSON.stringify(result));
}, 120_000);
