import path from 'path';
import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import pkg from '../../package.json';
import { FAVICON_ICO_BYTES, FAVICON_PNG_BYTES } from '../../packages/core/favicon';
import { lazyPartsPlugin } from './lazyImports';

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

export default defineConfig({
  server: {
    port: 3001,
    host: '0.0.0.0',
  },
  define: {
    __APP_VERSION__: JSON.stringify(pkg.version),
  },
  // The plan page's and the Viewer's parts load on first use here (see ./lazyImports.ts).
  plugins: [lazyPartsPlugin(path.resolve(__dirname, '../..')), faviconPlugin(), react(), tailwindcss()],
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
