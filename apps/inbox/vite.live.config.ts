/**
 * A live preview (prototype): the window in one self-contained HTML file, to run over a recording (live/shim.ts). What
 * a chat screen never draws (the diagram runtimes, code grammars, the canvas, the tour's films) is left out. It is
 * then packed with its recording and compressed (live/pack.ts) to fit under the Inbox's 8 MB page limit.
 */
import path from 'path';
import { defineConfig, mergeConfig, type Plugin } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';
import { inboxPageMarks } from '../../build/inbox-page-marks';
import { sharedConfig } from './vite.config';

const HEAVY = /mermaid|excalidraw|@shikijs\/(langs|themes)|shiki\/dist\/(langs|themes)|@pierre\/theme|web-tree-sitter|packages\/diagrams|@plannotator\/diagrams|#guide-reader|#canvas-board|#platform-post|#reviews-settings|#surface-guide-reader|guide-viewer|packages\/system|@plannotator\/system|GrammarLoader|katex\/contrib|@viz-js|pele/i;
const MEDIA = /tour\/content\/|theme-chooser\/|feedbackSearch\.data/;

function leaveOut(): Plugin {
  const stub = '\0live-left-out';
  const media = '\0live-no-media';
  return {
    name: 'live-leave-out',
    enforce: 'pre',
    resolveDynamicImport(specifier, importer) {
      if (typeof specifier !== 'string') return null;
      return HEAVY.test(specifier) || (importer && /node_modules\/(shiki|@pierre)\//.test(importer) && /langs|themes|\.mjs$/.test(specifier)) ? stub : null;
    },
    resolveId(source) {
      return MEDIA.test(source) ? media : null;
    },
    load(id) {
      if (id === stub) return 'export default {};';
      if (id === media) return 'export default "";';
      return null;
    },
    generateBundle(_, bundle) {
      const sizes = new Map<string, number>();
      for (const chunk of Object.values(bundle)) {
        if (chunk.type !== 'chunk') continue;
        for (const [id, mod] of Object.entries(chunk.modules)) {
          const key = /.*node_modules\/((?:@[^/]+\/)?[^/]+)/.exec(id)?.[1] ?? id.replace(/.*\/(packages|apps|build)\//, '$1/');
          sizes.set(key, (sizes.get(key) ?? 0) + mod.renderedLength);
        }
      }
      console.log([...sizes].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, v]) => `${(v / 1024).toFixed(0).padStart(7)} KB  ${k}`).join('\n'));
    },
  };
}

export default mergeConfig(
  sharedConfig,
  defineConfig({
    plugins: [leaveOut(), inboxPageMarks(), viteSingleFile()],
    resolve: { alias: { '@pierre/diffs': '@pierre/diffs-sem' } },
    esbuild: { charset: 'ascii' },
    build: {
      outDir: 'dist-live',
      emptyOutDir: false,
      rollupOptions: { input: path.resolve(__dirname, 'live.html'), output: { inlineDynamicImports: true } },
    },
  }),
);
