import { posix } from 'node:path';
import type { Plugin } from 'vite';

/**
 * Keep the release and the entry's lazy URLs with the revalidated document.
 * Rollup hashes the entry after renderChunk, so a change inside a lazy page
 * need not invalidate the whole window. Static imports still use Rollup's
 * normal hashes. A restored document keeps its own URLs, even when a newer
 * server no longer has one of them. There is no lookup against "latest".
 */
export function inboxImports(version: string): Plugin {
  const paths: string[] = [];
  return {
    name: 'inbox-imports',
    apply: 'build',
    enforce: 'post',
    config: () => ({ define: { __APP_VERSION__: 'globalThis.__inboxBuild.version' } }),
    renderChunk(code, chunk) {
      if (!chunk.isEntry) return;
      paths.length = 0;
      const targets = new Set(chunk.dynamicImports);
      // Only change actual import expressions that resolve to our own chunks.
      // Keep the specifier's position stable across edits to the imported file.
      const imports: { start: number; end: number; path: string }[] = [];
      const visit = (node: unknown): void => {
        if (!node || typeof node !== 'object') return;
        const n = node as { type?: string; source?: { value?: unknown; start: number; end: number } };
        if (n.type === 'ImportExpression' && n.source && typeof n.source.value === 'string' && n.source.value.startsWith('./')) {
          const path = posix.join(posix.dirname(chunk.fileName), n.source.value);
          if (targets.has(path)) imports.push({ start: n.source.start, end: n.source.end, path });
        }
        for (const child of Object.values(node)) visit(child);
      };
      visit(this.parse(code));
      const parts: string[] = [];
      let at = 0;
      for (const { start, end, path } of imports.sort((a, b) => a.start - b.start)) {
        parts.push(code.slice(at, start), 'globalThis.__inboxBuild.files[' + paths.length + ']');
        paths.push(path);
        at = end;
      }
      if (!paths.length) throw new Error('inbox-imports: missing lazy imports');
      return { code: parts.join('') + code.slice(at), map: null };
    },
    generateBundle(_, bundle) {
      const page = bundle['index.html'];
      if (page?.type !== 'asset' || typeof page.source !== 'string' || !page.source.includes('</head>')) throw new Error('inbox-imports: missing document');
      const names = new Map(Object.values(bundle).flatMap((c) => c.type === 'chunk' ? [[c.preliminaryFileName, c.fileName] as const] : []));
      const files = paths.map((path) => {
        const name = names.get(path);
        if (!name) throw new Error(`inbox-imports: missing chunk ${path}`);
        return '/' + name;
      });
      const value = JSON.stringify({ version, files }).replaceAll('<', '\\u003c');
      page.source = page.source.replace('</head>', () => `<script>globalThis.__inboxBuild=${value}</script>\n</head>`);
    },
  };
}
