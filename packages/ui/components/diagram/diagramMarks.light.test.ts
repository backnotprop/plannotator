/**
 * What a host pays to find a comment's pin or ring.
 *
 * A host that lays its own comment cards beside the page calls `nativeDiagramPinInContainer` (and
 * `diagramMarksInContainer`) from its boot code. The diagram barrel carries the whole engine, so the finders also
 * have a light subpath, `@plannotator/ui/components/diagram/diagramMarks`. The `./components/diagram/*` wildcard
 * maps to `.tsx` and cannot reach this `.ts` module, so the subpath must be listed on its own.
 *
 * Failures to catch: the subpath is missing from `exports` (a host can only take the barrel), it no longer offers
 * the finders, or the module grows an import that pulls the renderer or the viewer into a host's boot bundle.
 */
import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const uiRoot = resolve(import.meta.dir, '../..');
const SUBPATH = './components/diagram/diagramMarks';

const exportsMap = (JSON.parse(readFileSync(resolve(uiRoot, 'package.json'), 'utf8')) as { exports: Record<string, string> }).exports;

describe('the light pin finder subpath', () => {
  test('is listed in exports and offers both finders', async () => {
    const target = exportsMap[SUBPATH];
    expect(target).toBeDefined();
    const mod = await import(resolve(uiRoot, target!)) as Record<string, unknown>;
    expect(typeof mod['nativeDiagramPinInContainer']).toBe('function');
    expect(typeof mod['diagramMarksInContainer']).toBe('function');
  });

  test('bundles nothing of the renderer, the diagram engine or the viewer', async () => {
    const { build } = await import('vite');
    const result = (await build({
      root: uiRoot,
      configFile: false,
      logLevel: 'silent',
      build: {
        write: false,
        target: 'esnext',
        minify: false,
        lib: { entry: resolve(uiRoot, exportsMap[SUBPATH]!), formats: ['es'], fileName: 'marks' },
        rollupOptions: { external: ['react', 'react-dom', 'react/jsx-runtime', 'react-dom/client'] },
      },
    })) as unknown as { output: ReadonlyArray<Record<string, unknown>> };
    const outputs = (Array.isArray(result) ? result[0] : result).output;
    const modules = outputs.flatMap(output => Object.keys((output['modules'] ?? {}) as object))
      .map(id => id.slice(uiRoot.length + 1));
    expect(modules.sort()).toEqual(['components/comments/paintedMarks.ts', 'components/diagram/diagramMarks.ts']);
  }, 60_000);
});
