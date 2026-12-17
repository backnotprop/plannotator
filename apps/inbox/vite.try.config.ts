/** PROTOTYPE: the Inbox window as one file, for a try-out link that has no server behind it. */
import path from 'path';
import { defineConfig, mergeConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { inboxPageMarks } from '../../build/inbox-page-marks';
import { sharedConfig } from './vite.config';

/** What the one file is made of, by package. */
function sizes() {
  return {
    name: 'try-sizes',
    generateBundle(_: unknown, bundle: Record<string, { type: string; modules?: Record<string, { renderedLength: number }> }>) {
      const by = new Map<string, number>();
      for (const chunk of Object.values(bundle)) {
        for (const [id, m] of Object.entries(chunk.modules ?? {})) {
          const at = id.lastIndexOf('node_modules/');
          const key = at < 0 ? id.split('/').slice(-3).join('/') : id.slice(at + 13).split('/').slice(0, id.slice(at + 13).startsWith('@') ? 2 : 1).join('/');
          by.set(key, (by.get(key) ?? 0) + m.renderedLength);
        }
      }
      console.log('SIZES ' + [...by].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => k + '=' + Math.round(v / 1024)).join(' '));
    },
  };
}

/** What a try-out of the Decide page never draws: swapped for nothing, so the one file stays small. */
const UNUSED = /^(mermaid|@mermaid-js\/|@excalidraw\/|@viz-js\/|@shikijs\/(langs|themes)|elkjs|cytoscape)|-face\.js$/;
function without() {
  return {
    name: 'try-without',
    enforce: 'pre' as const,
    resolveId: (id: string) => (UNUSED.test(id) ? { id: '\0none', syntheticNamedExports: true } : null),
    load: (id: string) => (id === '\0none' ? 'export default {};' : null),
  };
}

export default mergeConfig(
  sharedConfig,
  defineConfig({
    plugins: [without(), inboxPageMarks(), sizes(), viteSingleFile()],
    resolve: { alias: [{ find: /^@pierre\/diffs$/, replacement: '@pierre/diffs-sem' }] },
    build: {
      emptyOutDir: true,
      outDir: path.resolve(__dirname, '../../.local/try-build'),
      rollupOptions: { output: { inlineDynamicImports: true } },
    },
  }),
);
