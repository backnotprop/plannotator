/**
 * Size budget for the share portal's first load: what a shared plan downloads
 * before its first word (index.html's entry script, the chunks it imports
 * statically, and its stylesheet). A cold open on a slow phone network waits
 * on exactly these bytes, so they must not grow back. The editor, the Agent
 * TUI, KaTeX, the popouts and dialogs, the diagram engines and the code
 * grammars each load as their own chunk on first use; the chunk checks below
 * fail when one of them is pulled back into the entry.
 *   bun run --cwd apps/portal build && bun run --cwd apps/portal check:budgets
 */
import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import path from 'node:path';

const BUDGETS = {
  // 592 KB gz when set (2026-12-11, was 1,412 KB before the split), plus a small margin.
  jsGzipBytes: 611 * 1024,
  cssGzipBytes: 60 * 1024,
};
/** Parts that load on first use; each must stay a chunk of its own. */
const LAZY_CHUNKS = ['MarkdownEditor', 'AnnotateAgentTerminalPanel', 'CodeFilePopout', 'HtmlViewer', 'Settings', 'CommentPopover', 'ImageLightbox', 'katex', 'MermaidBlock'];

const dist = path.resolve(import.meta.dirname, 'dist');
const assets = path.join(dist, 'assets');
const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
const gz = (file: string) => gzipSync(readFileSync(path.join(dist, file)), { level: 9 }).byteLength;

// The entry and every chunk it imports statically (Vite lists them as modulepreload links).
const firstLoad = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.(?:js|css))"/g)].map((m) => m[1]);
const js = firstLoad.filter((f) => f.endsWith('.js')).reduce((n, f) => n + gz(f), 0);
const css = firstLoad.filter((f) => f.endsWith('.css')).reduce((n, f) => n + gz(f), 0);
const files = readdirSync(assets);

const report = [
  `first-load js  ${(js / 1024).toFixed(1)} KB gz  (budget ${(BUDGETS.jsGzipBytes / 1024).toFixed(0)} KB)  ${firstLoad.filter((f) => f.endsWith('.js')).join(' ')}`,
  `first-load css ${(css / 1024).toFixed(1)} KB gz  (budget ${(BUDGETS.cssGzipBytes / 1024).toFixed(0)} KB)`,
];
const failures: string[] = [];
if (js > BUDGETS.jsGzipBytes) failures.push(`first-load js exceeds budget by ${((js - BUDGETS.jsGzipBytes) / 1024).toFixed(1)} KB gz`);
if (css > BUDGETS.cssGzipBytes) failures.push(`first-load css exceeds budget by ${((css - BUDGETS.cssGzipBytes) / 1024).toFixed(1)} KB gz`);
for (const name of LAZY_CHUNKS) {
  const chunk = files.find((f) => f.startsWith(`${name}-`) && f.endsWith('.js'));
  if (!chunk) failures.push(`no ${name}-*.js chunk: was it pulled back into the entry?`);
  else if (firstLoad.includes(`assets/${chunk}`)) failures.push(`${chunk} is loaded before first text; it should load on first use`);
}
console.log(report.join('\n'));
if (failures.length) {
  console.error('\nBUDGET FAILURES:\n- ' + failures.join('\n- '));
  process.exit(1);
}
