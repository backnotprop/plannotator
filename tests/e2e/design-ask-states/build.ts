/** DESIGN ONLY: bundles designStage.tsx for the picture spec; Vite-only imports (`?worker`, `?url`, …) become empty. */
const built = await Bun.build({
  entrypoints: ['packages/inbox/coordinator/designStage.tsx'], outdir: '.local/stage', target: 'browser', format: 'iife', minify: true,
  define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' },
  plugins: [{ name: 'vite-only', setup(b) {
    b.onResolve({ filter: /\?/ }, (a) => ({ path: a.path, namespace: 'empty' }));
    b.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({ contents: 'export default class {}', loader: 'js' }));
  } }],
});
if (!built.success) { console.error(built.logs); process.exit(1); }
