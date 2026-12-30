/**
 * The share portal's lazy parts (apps/portal/lazyImports.ts): its build points
 * some imports of the plan page and the Viewer at lazy twins. The portal is
 * built only by the heavy run and by deploy, so a broken seam would show up
 * after merge: a part back in the first load, a "not exported" error in the
 * deploy build, a blank page in `vite dev`. This file sits at the top of
 * tests/, so every light run has it (lightSmoke in scripts/ci-affected.ts),
 * whatever the PR changes.
 *
 * What can regress, and the test that says so:
 *  - an importer no longer imports a listed module (renamed, moved, now from a
 *    barrel), or a listed file is gone;
 *  - an importer takes a name from a listed module that its twin does not
 *    export;
 *  - a part the budget check does not hold out of the first load, or a chunk
 *    name that does not match what the twin loads;
 *  - the plugin matching nothing on a symlinked checkout or on Windows, or a
 *    build that ends with a listed import never redirected passing.
 */
import { afterAll, describe, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { LAZY_CHUNKS, LAZY_IMPORTS, lazyMatcher, lazyPartsPlugin, type LazyImport } from '../apps/portal/lazyImports';
import portalConfig from '../apps/portal/vite.config';

const root = resolve(import.meta.dir, '..');
const read = (file: string) => readFileSync(join(root, file), 'utf8');

/** One import or re-export statement: the module it names and the names it takes at runtime ('default', or '*' for a namespace). */
type Statement = { spec: string; names: string[]; text: string };

/** The static import and `export … from` statements of a source file. Type-only ones and type-only names take nothing at runtime. */
function statements(src: string): Statement[] {
  const out: Statement[] = [];
  const FROM = /^[ \t]*(?:import|export)[ \t]+(type[ \t]+)?((?:[\w$]+[ \t]*,?[ \t]*)?(?:\{[^}]*\}|\*[ \t]*(?:as[ \t]+[\w$]+)?)?)[ \t]*from[ \t]*['"]([^'"]+)['"]/gm;
  for (const m of src.matchAll(FROM)) {
    const [text, typeOnly, clause, spec] = m as unknown as [string, string | undefined, string, string];
    const names: string[] = [];
    if (!typeOnly) {
      const head = clause.split('{')[0]!.replace(/,/g, ' ').trim();
      if (head.startsWith('*')) names.push('*');
      else if (head) names.push('default');
      const braces = /\{([^}]*)\}/.exec(clause)?.[1] ?? '';
      for (const part of braces.split(',').map((p) => p.trim()).filter(Boolean)) {
        if (/^type\s/.test(part)) continue;
        names.push(part.split(/\s+as\s+/)[0]!.trim());
      }
    }
    out.push({ spec, names, text });
  }
  for (const m of src.matchAll(/^[ \t]*import[ \t]*['"]([^'"]+)['"]/gm)) out.push({ spec: m[1]!, names: [], text: m[0] });
  return out;
}

const real = (abs: string) => realpathSync(abs);
/** The repo file a specifier resolves to from a file, as the bundler resolves it (workspace links, index files). */
function resolvesTo(spec: string, fromFile: string): string | null {
  try {
    return real(Bun.resolveSync(spec, dirname(join(root, fromFile))));
  } catch {
    return null;
  }
}

/** The names a module exports at runtime (type exports are erased). */
const runtimeExports = (file: string) => new Bun.Transpiler({ loader: file.endsWith('x') ? 'tsx' : 'ts' }).scan(read(file)).exports;

describe("the share portal's lazy parts", () => {
  test('every listed importer still imports its target, and the twin exports every name it takes', () => {
    const problems: string[] = [];
    for (const e of LAZY_IMPORTS) {
      const missing = [e.importer, e.target, e.twin].filter((f) => !existsSync(join(root, f)));
      if (missing.length) {
        problems.push(`${e.importer} -> ${e.target}: no such file ${missing.join(', ')}`);
        continue;
      }
      const target = real(join(root, e.target));
      const taking = statements(read(e.importer)).filter((s) => resolvesTo(s.spec, e.importer) === target);
      if (!taking.length) {
        problems.push(`${e.importer} no longer imports ${e.target}: update apps/portal/lazyImports.ts, or the part ships in the portal's first load`);
        continue;
      }
      const exported = new Set(runtimeExports(e.twin));
      for (const s of taking) {
        for (const name of s.names) {
          if (!exported.has(name)) problems.push(`${e.importer} takes \`${name}\` from '${s.spec}', which ${e.twin} does not export (the portal's build would fail: add it to the twin)`);
        }
      }
    }
    expect(problems).toEqual([]);
  });

  test('each part loads from the chunk the budget check holds out of the first load', () => {
    for (const e of LAZY_IMPORTS) expect(LAZY_CHUNKS, `${e.target}`).toContain(e.chunk);
    // The chunk is named after the module the twin loads on first use. KaTeX's
    // stand-in loads nothing itself: packages/ui/utils/math.ts loads 'katex'.
    for (const e of LAZY_IMPORTS.filter((x) => x.chunk !== 'katex')) {
      const loads = [...read(e.twin).matchAll(/import\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => basename(m[1]!).replace(/\.[jt]sx?$/, ''));
      expect(loads, `${e.twin} loads ${e.chunk} on first use`).toContain(e.chunk);
    }
    expect(read('packages/ui/utils/math.ts')).toMatch(/import\(\s*['"]katex['"]\s*\)/);
    // The budget check takes this list, not a copy of its own.
    expect(read('apps/portal/check-budgets.ts')).toMatch(/import \{ LAZY_CHUNKS \} from '\.\/lazyImports'/);
  });

  test("the portal's build runs the plugin, first", () => {
    const plugins = ((portalConfig as { plugins?: unknown[] }).plugins ?? []).flat() as Plugin[];
    expect(plugins[0]?.name).toBe('plannotator-lazy-parts');
  });
});

describe('the plugin matches by real path', () => {
  const app = LAZY_IMPORTS.find((e) => e.importer === 'packages/editor/App.tsx' && e.chunk === 'ExportModal')!;
  const viewer = LAZY_IMPORTS.find((e) => e.importer === 'packages/ui/components/Viewer.tsx' && e.chunk === 'CommentPopover')!;
  const same = (id: string) => id;

  test('posix paths, with a query on the importer', () => {
    const m = lazyMatcher('/work/plannotator', LAZY_IMPORTS, same);
    expect(m.entryFor('/work/plannotator/packages/editor/App.tsx?v=3', '/work/plannotator/packages/ui/components/ExportModal.tsx')).toBe(app);
    expect(m.twinId(app)).toBe('/work/plannotator/packages/editor/lazyParts.tsx');
    // Only the listed pairs: another importer of the same module, or another module of a listed importer, stay as they are.
    expect(m.entryFor('/work/plannotator/packages/ui/components/Viewer.tsx', '/work/plannotator/packages/ui/components/ExportModal.tsx')).toBeUndefined();
    expect(m.entryFor('/work/plannotator/packages/editor/App.tsx', '/work/plannotator/packages/ui/components/Viewer.tsx')).toBeUndefined();
    expect(m.isImporter('/work/plannotator/packages/editor/lazyParts.tsx')).toBe(false);
  });

  test('Windows paths: backslashes in the root, forward slashes and either drive case in the ids', () => {
    const m = lazyMatcher('C:\\Users\\Ada Novak\\plannotator', LAZY_IMPORTS, same);
    expect(m.isImporter('c:/Users/Ada Novak/plannotator/packages/ui/components/Viewer.tsx')).toBe(true);
    expect(m.entryFor('C:/Users/Ada Novak/plannotator/packages/ui/components/Viewer.tsx', 'c:/Users/Ada Novak/plannotator/packages/ui/components/CommentPopover.tsx')).toBe(viewer);
    expect(m.entryFor('C:\\Users\\Ada Novak\\plannotator\\packages\\editor\\App.tsx', 'C:\\Users\\Ada Novak\\plannotator\\packages\\ui\\components\\ExportModal.tsx')).toBe(app);
    expect(m.twinId(viewer)).toBe('C:/Users/Ada Novak/plannotator/packages/ui/components/viewerLazyParts.tsx');
  });

  describe('a checkout behind a symlink (macOS: /tmp is /private/tmp)', () => {
    const dir = mkdtempSync(join(tmpdir(), 'portal-lazy-parts-'));
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    const checkout = join(dir, 'real');
    for (const f of [app.importer, app.target, app.twin]) {
      mkdirSync(dirname(join(checkout, f)), { recursive: true });
      writeFileSync(join(checkout, f), '');
    }
    const link = join(dir, 'link');
    symlinkSync(checkout, link, 'junction');
    const realCheckout = realpathSync(checkout).replace(/\\/g, '/');

    test('the root through the link, the ids real (as Vite resolves them)', () => {
      const m = lazyMatcher(link);
      expect(m.entryFor(`${realCheckout}/${app.importer}`, `${realCheckout}/${app.target}`)).toBe(app);
      expect(m.twinId(app)).toBe(`${realCheckout}/${app.twin}`);
    });

    test('the root real, the ids through the link', () => {
      const m = lazyMatcher(checkout);
      expect(m.entryFor(join(link, app.importer), join(link, app.target))).toBe(app);
    });
  });
});

describe('a build that leaves a listed import unredirected fails', () => {
  const ROOT = '/work/plannotator';
  const entries: LazyImport[] = [
    LAZY_IMPORTS.find((e) => e.chunk === 'ExportModal')!,
    LAZY_IMPORTS.find((e) => e.chunk === 'CommentPopover')!,
  ];
  /** Runs the plugin's hooks as Vite would: resolve the given imports, then end the build. The ids each import loads. */
  async function build(command: 'build' | 'serve', imports: LazyImport[]): Promise<(string | null)[]> {
    const plugin = lazyPartsPlugin(ROOT, entries);
    const hook = (k: keyof Plugin) => plugin[k] as (...args: unknown[]) => unknown;
    const ctx = {
      resolve: async (source: string) => ({ id: source }),
      error: (message: string) => { throw new Error(message); },
    };
    hook('configResolved').call(ctx, { command });
    hook('buildStart').call(ctx);
    const ids: (string | null)[] = [];
    for (const e of imports) {
      const r = (await hook('resolveId').call(ctx, `${ROOT}/${e.target}`, `${ROOT}/${e.importer}`, {})) as { id: string } | null;
      ids.push(r?.id ?? null);
    }
    hook('buildEnd').call(ctx);
    return ids;
  }

  test('every listed import redirected: the build ends, each loading its twin', async () => {
    expect(await build('build', entries)).toEqual(entries.map((e) => `${ROOT}/${e.twin}`));
  });

  test('one never seen: the build fails naming it', async () => {
    await expect(build('build', [entries[0]!])).rejects.toThrow(`${entries[1]!.importer} -> ${entries[1]!.target}`);
  });

  test('`vite dev` loads modules on request: it never fails for one not yet seen', async () => {
    expect(await build('serve', [entries[0]!])).toEqual([`${ROOT}/${entries[0]!.twin}`]);
  });
});
