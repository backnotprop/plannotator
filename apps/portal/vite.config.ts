import path from 'path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import pkg from '../../package.json';
import { FAVICON_ICO_BYTES, FAVICON_PNG_BYTES } from '../../packages/core/favicon';

function faviconPlugin(): Plugin {
  return {
    name: 'plannotator-favicon',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
        if (pathname !== '/favicon.png' && pathname !== '/favicon.ico') return next();

        const ico = pathname === '/favicon.ico';
        res.setHeader('Content-Type', ico ? 'image/x-icon' : 'image/png');
        res.setHeader('Cache-Control', 'no-cache');
        res.end(ico ? FAVICON_ICO_BYTES : FAVICON_PNG_BYTES);
      });
    },
    generateBundle() {
      // The .ico is what the page links (the tab takes its hand-pixelled 16 or
      // 32 frame); favicon.png stays for anything that still links that URL.
      this.emitFile({
        type: 'asset',
        fileName: 'favicon.ico',
        source: FAVICON_ICO_BYTES,
      });
      this.emitFile({
        type: 'asset',
        fileName: 'favicon.png',
        source: FAVICON_PNG_BYTES,
      });
    },
  };
}

/**
 * A shared plan opened from a link should paint before the parts a first read
 * does not draw have downloaded. The plan page (packages/editor/App.tsx and
 * its header) and the Viewer import those parts directly, as every other app
 * uses them; in this build, those imports point at the share portal's parts
 * instead, which load each part as its own chunk on first use
 * (packages/editor/lazyParts.tsx, packages/ui/components/viewerLazyParts.tsx).
 * KaTeX's eager registration becomes an empty module: math loads on the first
 * math in a document. Only the importers listed here are pointed elsewhere;
 * the lazy parts themselves still import the real modules, as chunks.
 * apps/portal/check-budgets.ts fails when a part comes back into the entry.
 */
const repo = (file: string) => path.resolve(__dirname, '../..', file);
const EDITOR_LAZY = repo('packages/editor/lazyParts.tsx');
const VIEWER_LAZY = repo('packages/ui/components/viewerLazyParts.tsx');
const LAZY_IMPORTS: Record<string, Record<string, string>> = {
  [repo('packages/editor/App.tsx')]: {
    [repo('packages/ui/utils/math-eager.ts')]: path.resolve(__dirname, 'math-on-first-use.ts'),
    [repo('packages/ui/components/ImageLightbox.tsx')]: VIEWER_LAZY,
    [repo('packages/ui/components/html-viewer/index.ts')]: EDITOR_LAZY,
    [repo('packages/ui/components/MarkdownEditor.tsx')]: EDITOR_LAZY,
    [repo('packages/ui/components/ai/DocumentAIChatPanel.tsx')]: EDITOR_LAZY,
    [repo('packages/ui/components/ExportModal.tsx')]: EDITOR_LAZY,
    [repo('packages/ui/components/plan-diff/PlanDiffViewer.tsx')]: EDITOR_LAZY,
    [repo('packages/ui/components/CodeFilePopout.tsx')]: EDITOR_LAZY,
    [repo('packages/ui/components/goal-setup/GoalSetupSurface.tsx')]: EDITOR_LAZY,
    [repo('packages/editor/components/AnnotateAgentTerminalPanel.tsx')]: EDITOR_LAZY,
  },
  [repo('packages/editor/components/AppHeader.tsx')]: {
    [repo('packages/ui/components/Settings.tsx')]: EDITOR_LAZY,
  },
  [repo('packages/ui/components/Viewer.tsx')]: {
    [repo('packages/ui/components/ImageLightbox.tsx')]: VIEWER_LAZY,
    [repo('packages/ui/components/CommentPopover.tsx')]: VIEWER_LAZY,
    [repo('packages/ui/components/VimModeOverlay.tsx')]: VIEWER_LAZY,
    [repo('packages/ui/components/blocks/TablePopout.tsx')]: VIEWER_LAZY,
  },
  [repo('packages/ui/components/DocBadges.tsx')]: {
    [repo('packages/ui/components/OpenInAppButton.tsx')]: VIEWER_LAZY,
  },
};

function lazyPartsPlugin(): Plugin {
  return {
    name: 'plannotator-lazy-parts',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      const lazyImports = importer ? LAZY_IMPORTS[importer.split('?')[0]!] : undefined;
      if (!lazyImports) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const lazy = resolved && lazyImports[resolved.id];
      return lazy ? { ...resolved, id: lazy } : resolved;
    },
  };
}

export default defineConfig({
  server: {
    port: 3001,
    host: '0.0.0.0',
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  plugins: [lazyPartsPlugin(), faviconPlugin(), react(), tailwindcss()],
  resolve: {
    alias: {
      // Drop the dead Oniguruma WASM (~622 KB base64). See
      // build/shiki-wasm-stub.ts.
      'shiki/wasm': path.resolve(__dirname, '../../build/shiki-wasm-stub.ts'),
      // Highlights, Pierre's second highlighter (WASM), never runs: Plannotator
      // highlights with Shiki. See build/pierre-highlights-stub.ts.
      '@pierre/highlights/themes/loader': path.resolve(__dirname, '../../build/pierre-highlights-stub.ts'),
      '@pierre/highlights': path.resolve(__dirname, '../../build/pierre-highlights-stub.ts'),
      '@pierre/patches': path.resolve(__dirname, '../../build/pierre-patches-stub.ts'),
      '@': path.resolve(__dirname, '.'),
      '@plannotator/ui': path.resolve(__dirname, '../../packages/ui'),
      '@plannotator/editor/styles': path.resolve(__dirname, '../../packages/editor/index.css'),
      '@plannotator/editor': path.resolve(__dirname, '../../packages/editor/App.tsx'),
    }
  },
  build: {
    target: 'esnext',
  },
});
