import { describe, expect, test } from 'bun:test';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { openPackedApp, PACKED_ASSETS_MARKER, packedFileStem } from '../packages/shared/packed-app';
import { DIAGRAM_ENGINE_MODE } from '../packages/ui/utils/diagram-engine';

const root = resolve(import.meta.dir, '..');
const read = (path: string) => readFileSync(resolve(root, path), 'utf8');

describe('review entry assets', () => {
  test.each(['apps/portal/index.html', 'apps/hook/index.html', 'apps/review/index.html', 'apps/inbox/index.html', 'apps/inbox/surface.html'])(
    '%s has no externally hosted startup scripts or styles',
    (path) => {
      expect(read(path)).not.toMatch(
        /<(?:script|link)\b[^>]*(?:src|href)=["']https?:\/\//i,
      );
    },
  );

  // The portal mounts the same @plannotator/editor App as the hook, so it needs
  // the identical shell: without it the mobile layout's safe-area tokens are
  // inert and the document scrolls behind the app's own scroll ownership.
  test.each(['apps/hook/index.html', 'apps/review/index.html', 'apps/portal/index.html', 'apps/inbox/index.html'])(
    '%s leaves scrolling to the visible-viewport application shell',
    (path) => {
      const html = read(path);
      expect(html).toContain('viewport-fit=cover');
      expect(html).toContain('<body class="overflow-hidden overscroll-none antialiased">');
      expect(html).toContain('<div id="root" class="h-full overflow-hidden"></div>');
      expect(html).not.toContain('min-h-screen');
    },
  );

  test('the plan surface extends its active canvas behind mobile browser controls', () => {
    const editor = read('packages/editor/App.tsx');
    const theme = read('packages/ui/theme.css');

    expect(editor).toContain("const browserCanvas = isHtmlSurface || gridEnabled ? 'background' : 'card';");
    expect(editor).toContain('data-pn-browser-canvas={browserCanvas}');
    expect(editor).toContain("data-pn-document-scroll={usesDocumentScroll ? 'true' : undefined}");
    expect(editor).toContain('sticky={!usesDocumentScroll}');
    expect(editor).toContain('stickyActions={uiPrefs.stickyActionsEnabled && !usesDocumentScroll}');
    expect(editor).toContain("overflowY={usesDocumentScroll ? 'visible' : 'auto'}");
    expect(theme).toContain('html:has([data-pn-browser-canvas="card"])');
    expect(theme).toContain('html:has([data-pn-document-scroll="true"])');
    expect(theme).toContain('background-color: var(--card);');
  });

  test('the app bundles its default fonts and syntax highlighting', () => {
    const editorCss = read('packages/editor/index.css');
    expect(editorCss).toContain('@import "@fontsource-variable/inter";');
    expect(editorCss).toContain('@import "@fontsource-variable/geist-mono";');

    const theme = read('packages/ui/themes/plannotator.css');
    expect(theme).toContain("--font-sans: 'Inter Variable'");
    expect(theme).toContain("--font-mono: 'Geist Mono Variable'");

    // Syntax highlighting is the bundled Shiki instance @pierre/diffs already
    // runs (JavaScript regex engine, no WASM, no network). A CDN-loaded
    // highlighter or a runtime wasm fetch would break the single-file builds.
    const codeBlock = read('packages/ui/components/blocks/CodeBlock.tsx');
    expect(codeBlock).toContain("from '../../utils/codeHighlight'");

    const highlighter = read('packages/ui/utils/codeHighlight.ts');
    expect(highlighter).toContain("import('@pierre/diffs')");
    expect(highlighter).toContain("preferredHighlighter: 'shiki-js'");
    expect(highlighter).not.toMatch(/https?:\/\//);
  });

  // @plannotator/ui loads KaTeX and the username dictionary through slots
  // (utils/math.ts, utils/generateIdentity.ts) so hosts that bundle by route
  // can leave them out of a document read. Plannotator's parity rests on two
  // side-effect imports per app entry: without them, plans with math would
  // paint TeX for a frame in every runtime and identities would come from the
  // 16-word fallback pool, with no error anywhere. Both apps must carry both.
  test.each(['packages/editor/App.tsx', 'packages/review-editor/App.tsx'])(
    '%s registers the eager math renderer and identity dictionary',
    (path) => {
      const source = read(path);
      expect(source).toContain("import '@plannotator/ui/utils/math-eager';");
      expect(source).toContain("import '@plannotator/ui/utils/identity-tater';");
    },
  );

  // Mermaid is LAZY in both apps by policy since Mermaid 12: the runtime (ELK
  // layout by default, ~1.8 MB more than 11) loads on the first diagram
  // through utils/mermaid's own import('mermaid'), so a plan with no diagram
  // never pays for it in a chunked build (the share portal). Re-adding the
  // eager entry to either app would put the whole runtime back into that
  // entry chunk with no error anywhere; the review editor draws diagrams only
  // through the separately served engine (below).
  test('neither app registers the eager Mermaid runtime', () => {
    expect(read('packages/editor/App.tsx')).not.toContain('mermaid-eager');
    expect(read('packages/review-editor/App.tsx')).not.toContain('mermaid-eager');
  });

  // The review app draws Mermaid and Graphviz fences (Markdown preview, guide
  // overviews) ONLY through the engine the review server serves as separate
  // files (apps/review/diagram-engine; approval "review-diagrams-on-demand",
  // honoring the 2026-10-12 rule that diagrams return to code review only
  // through true lazy loading, never by bundling). A lazy import does not
  // help here: the single-file build inlines every dynamic import, so naming
  // a diagram engine anywhere in the review page's graph puts ~6.7 MB of
  // runtimes into every review page. The built-bundle markers below are the
  // proof; this names the culprit. The engine's own sources live in
  // apps/review/diagram-engine and are reached only by its build script.
  test('the review app imports no diagram engine, not even lazily', () => {
    const diagramModule = /(?:from\s+|import\s*\(?\s*)['"](?:[^'"]*(?:components\/(?:MermaidBlock|GraphvizBlock|DiagramBlock|Viewer)|components\/diagram\/[^'"]*|utils\/(?:mermaid|graphviz|diagram-render)[^'"\/]*)|mermaid|@viz-js\/viz)['"]/;
    const engineSources = /(?:from\s+|import\s*\(?\s*)['"][^'"]*diagram-engine\/(?:engine|runtime-[a-z]+)(?:\.tsx?)?['"]/;
    const walk = (dir: string): string[] =>
      readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? entry.name === 'node_modules' || entry.name === 'dist' ? [] : walk(`${dir}/${entry.name}`)
          : /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [`${dir}/${entry.name}`] : [],
      );
    const pageSources = ['packages/review-editor', 'packages/guide-viewer', 'apps/review']
      .flatMap(walk)
      .filter((path) => !path.startsWith('apps/review/diagram-engine/'));
    expect(pageSources.filter((path) => diagramModule.test(read(path)))).toEqual([]);
    expect(pageSources.filter((path) => engineSources.test(read(path)))).toEqual([]);
    // The page reaches the engine only by URL, from the one loader, and only
    // a diagram fence asks it to load (so a review without diagrams never
    // requests it).
    const urlImports = pageSources.filter((path) => /\bimport\(\s*\/\*\s*@vite-ignore\s*\*\/\s*url\s*\)/.test(read(path)));
    expect(urlImports).toEqual(['packages/review-editor/utils/diagramEngine.ts']);
    const loaders = pageSources.filter((path) => path !== 'packages/review-editor/utils/diagramEngine.ts' && /\bloadDiagramEngine\b/.test(read(path)));
    expect(loaders).toEqual(['packages/review-editor/components/ReviewDiagramFence.tsx']);
    // The engine build rewrites the renderer slots' runtime imports to the
    // served URLs and fails unless it finds exactly one each.
    const build = read('apps/review/diagram-engine/build.ts');
    expect(build).toContain("path.join(uiRoot, 'utils/mermaid.ts')");
    expect(build).toContain("path.join(uiRoot, 'utils/graphviz.ts')");
    expect(read('apps/review/package.json')).toContain('"build": "vite build && bun diagram-engine/build.ts && sem-jiff-copy-wasm dist/sem-diff"');
  });

  // The other half of the optimization: the renderers must stay OFF the
  // static import graph of the components, otherwise a host's bundler puts
  // them back into every document read and the slots become decoration.
  test('renderer runtimes are not statically imported by the components', () => {
    const staticImport = (spec: string) => new RegExp(`^import\\s+(?!type\\b)[^;]*from\\s+['"]${spec}['"]`, 'm');
    expect(read('packages/ui/components/blocks/MathBlock.tsx')).not.toMatch(staticImport('katex'));
    expect(read('packages/ui/components/InlineMarkdown.tsx')).not.toMatch(staticImport('katex'));
    expect(read('packages/ui/utils/math.ts')).not.toMatch(staticImport('katex'));
    // The default `import('katex')` lives in its own module so a host that
    // registers a loader can alias it away; math.ts must not grow a second
    // site, or the alias stops dropping the chunk.
    // (Comments name the call in prose, so this is matched as code: a call
    // that starts a line or an expression, never a backtick-quoted mention.)
    expect(read('packages/ui/utils/math.ts')).not.toMatch(/[^`'"]import\(['"]katex['"]\)/);
    expect(read('packages/ui/utils/math.ts')).toContain("from './math-default-loader'");
    expect(read('packages/ui/utils/math-default-loader.ts')).not.toMatch(staticImport('katex'));
    expect(read('packages/ui/utils/math-default-loader.ts')).toContain("import('katex')");
    // The alias target for Mermaid's own `import("katex")` renders through
    // the slot; if it ever named katex itself, a host's redirect would
    // re-create the chunk it removes.
    expect(read('packages/ui/utils/mermaid-math-slot.ts')).not.toMatch(staticImport('katex'));
    expect(read('packages/ui/utils/mermaid-math-slot.ts')).not.toMatch(/[^`'"]import\(['"]katex['"]\)/);
    expect(read('packages/ui/components/MermaidBlock.tsx')).not.toMatch(staticImport('mermaid'));
    expect(read('packages/ui/utils/mermaid.ts')).not.toMatch(staticImport('mermaid'));
    expect(read('packages/ui/utils/mermaid.ts')).toContain("import('mermaid')");
    expect(read('packages/ui/components/GraphvizBlock.tsx')).not.toMatch(staticImport('@viz-js/viz'));
    expect(read('packages/ui/components/DiagramBlock.tsx')).not.toMatch(staticImport('@viz-js/viz'));
    expect(read('packages/ui/utils/diagram-render.ts')).not.toMatch(staticImport('@viz-js/viz'));
    expect(read('packages/ui/utils/graphviz.ts')).not.toMatch(staticImport('@viz-js/viz'));
    expect(read('packages/ui/utils/graphviz.ts')).toContain("import('@viz-js/viz')");
    expect(read('packages/ui/utils/generateIdentity.ts')).not.toMatch(staticImport('unique-username-generator'));
    // Pele (the second Mermaid engine) arrives only through
    // `pele/lazy`, whose core and diagram types are chunks of their own.
    for (const path of ['packages/ui/utils/pele.ts', 'packages/ui/utils/diagram-render.ts', 'packages/ui/utils/diagram-engine.ts', 'packages/ui/utils/peleTheme.ts', 'packages/ui/components/DiagramBlock.tsx', 'packages/ui/components/MermaidBlock.tsx']) {
      expect(read(path)).not.toMatch(/^import\s+(?!type\b)[^;]*from\s+['"]pele(?:\/[^'"]*)?['"]/m);
    }
    expect(read('packages/ui/utils/pele.ts')).toContain("import('pele/lazy')");
  });

  // Pele's one import sits behind `PELE_IN_BUILD` (utils/pele.ts), a
  // constant Rollup folds, so a build under the switch's 'mermaid' carries
  // none of it. A second import of Pele anywhere else (a new module, a
  // component) would be ungated and could pack a second copy, so only that
  // one file may name it outside tests.
  test("only utils/pele.ts names Pele's library, and only behind its build gate", () => {
    const listed = Bun.spawnSync(['git', 'ls-files', '-z', '--', 'packages', 'apps', 'build'], { cwd: root }).stdout.toString().split('\0');
    const sources = listed.filter((file) => /\.(?:[cm]?[jt]sx?)$/.test(file) && !/(?:^|\/)(?:test-setup|tests?)\/|\.test\.[jt]sx?$/.test(file));
    expect(sources.length).toBeGreaterThan(100);
    const naming = sources.filter((file) => {
      const text = existsSync(resolve(root, file)) ? read(file) : '';
      return /\bimport\(\s*['"]pele(?:\/[^'"]*)?['"]|^\s*(?:import|export)\s+(?!type\b)[^;]*from\s+['"]pele(?:\/[^'"]*)?['"]/m.test(text);
    });
    expect(naming).toEqual(['packages/ui/utils/pele.ts']);
    expect(read('packages/ui/utils/pele.ts')).toMatch(/PELE_IN_BUILD\s*\?\s*import\('pele\/lazy'\)/);
  });

  // The Inbox window's guided review (PLAN step 5) reaches the guide chain and
  // review-editor's diff renderer through lazyParts.tsx's one dynamic import of
  // `#guide-reader` (packages/inbox/guide/GuideReader.tsx). That import is
  // where the window's build splits (build/pack-inbox.ts), so the reader's
  // bytes load on the first Open, never at page load (#2593). A static import
  // elsewhere would make the window depend on the reader directly, and that
  // boundary would be gone.
  // The surface a phone hosts (PLAN step S1) has no network at all: every
  // byte arrives over the bridge. Its policy is the boundary, so it is pinned.
  // The one https origin it names is the Android shell's asset origin, the
  // virtual host the shell intercepts and never fetches (contract section 10).
  test('the surface forbids every connection and loads nothing from outside', () => {
    const html = read('apps/inbox/surface.html');
    const csp = html.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] ?? '';
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain("connect-src 'none'");
    expect(csp.replaceAll(' https://appassets.androidplatform.net;', ';').replaceAll(' https://appassets.androidplatform.net ', ' ')).not.toMatch(/https?:|wss?:|\*/);
    // Wherever iOS's asset scheme is allowed, Android's asset origin is too, and nowhere else.
    for (const directive of csp.split(';').map((d) => d.trim())) {
      expect(directive.includes('https://appassets.androidplatform.net')).toBe(directive.includes('plannotator-asset:'));
    }
  });

  test('the Inbox window mounts the guide viewer only through its dynamic import', () => {
    const heavy = /^import\s+(?!type\b)[^;]*from\s+['"](?:@plannotator\/guide-viewer|@plannotator\/review-editor|#guide-reader)[^'"]*['"]/m;
    const walk = (dir: string): string[] =>
      readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? entry.name === 'node_modules' ? [] : walk(`${dir}/${entry.name}`)
          : /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [`${dir}/${entry.name}`] : [],
      );
    // The Post to GitHub/GitLab dialog of a pull request's review (the review app's own) is a lazy module too: `#platform-post`. The PR page's
    // All files (the review app's tree and file view) rides the reader's chunk, re-exported by GuideReader.tsx. So do
    // the rendered Markdown files (renderedFiles.tsx), which only GuideReader.tsx imports, and the review app's keys on
    // a review (ReviewKeys.tsx, with reviewWalk.ts), and Power Up's hook and mark (usePowerUp.ts, PowerUpMark.tsx).
    // A before and after pair's views (ComparePictures.tsx, code review's image comparison) come only through comparePair.tsx's dynamic import.
    const readers = ['packages/inbox/ComparePictures.tsx', 'packages/inbox/guide/GuideReader.tsx', 'packages/inbox/guide/SurfaceGuideReader.tsx','packages/inbox/guide/PlatformPost.tsx', 'packages/inbox/guide/PullRepoParts.tsx', 'packages/inbox/guide/PullChangesTree.tsx', 'packages/inbox/guide/useSemDiffClient.ts', 'packages/inbox/guide/renderedFiles.tsx', 'packages/inbox/guide/ReviewKeys.tsx', 'packages/inbox/guide/reviewWalk.ts', 'packages/inbox/guide/usePowerUp.ts', 'packages/inbox/guide/PowerUpMark.tsx'];
    const eager = walk('packages/inbox').filter((path) => !readers.includes(path) && heavy.test(read(path)));
    expect(eager).toEqual([]);
    expect(read('packages/inbox/comparePair.tsx')).toContain("lazyPart(() => import('./ComparePictures')");
    const compare = /^import\s+(?!type\b)[^;]*from\s+['"][^'"]*\/ComparePictures(?:\.tsx)?['"]/m;
    expect(walk('packages/inbox').filter((path) => compare.test(read(path)))).toEqual([]);
    // The window's parts (lazyParts.tsx): fetched in idle time, each through its dynamic import only.
    expect(read('packages/inbox/lazyParts.tsx')).toContain("lazyPart(() => import('#guide-reader'))");
    // The surface's reader (one section per screen) and its diagram engine wait the same way.
    expect(read('packages/inbox/surface/SurfaceGuide.tsx')).toContain("lazy(() => import('#surface-guide-reader'))");
    expect(read('packages/inbox/surface/SurfaceDocument.tsx')).toContain("lazy(() => import('./SurfaceDiagram'))");
    // The posting dialog waits for the review's ending, and nothing else imports it.
    expect(read('packages/inbox/lazyParts.tsx')).toContain("lazyPart(() => import('#platform-post'))");
    const post = /^import\s+(?!type\b)[^;]*from\s+['"](?:#platform-post|[^'"]*guide\/PlatformPost(?:\.tsx)?)['"]/m;
    expect(walk('packages/inbox').filter((path) => post.test(read(path)))).toEqual([]);
  });

  // Inbox search's palette (the approved "inbox-search" design: "the palette
  // body is lazy, mounted on the first open ... so it never rides the window's
  // first paint") reaches the window only through SearchHost's one dynamic
  // import of `#search-palette`. A type-only import is erased; any other
  // import of the palette module would put it back on the first paint.
  test('the Inbox window mounts the search palette only through its dynamic import', () => {
    const palette = /^import\s+(?!type\b)[^;]*from\s+['"](?:#search-palette|[^'"]*search\/SearchPalette(?:\.tsx)?)['"]/m;
    const walk = (dir: string): string[] =>
      readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? entry.name === 'node_modules' ? [] : walk(`${dir}/${entry.name}`)
          : /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [`${dir}/${entry.name}`] : [],
      );
    const eager = [...walk('packages/inbox'), ...walk('apps/inbox')].filter((path) => palette.test(read(path)));
    expect(eager).toEqual([]);
    expect(read('packages/inbox/lazyParts.tsx')).toContain("lazyPart(() => import('#search-palette'))");
    expect(read('packages/inbox/package.json')).toContain('"#search-palette": "./search/SearchPalette.tsx"');
  });

  // Settings → Reviews (packages/inbox/reviewSettings/) is code review's own page, hosted through its seams. It
  // reaches the window only through lazyParts.tsx's dynamic import of `#reviews-settings`, so neither it nor the shared
  // page it draws rides the window's first chunk. A type-only import is erased.
  test('the Inbox window mounts Settings → Reviews only through its dynamic import', () => {
    const page = /^import\s+(?!type\b)[^;]*from\s+['"](?:#reviews-settings|[^'"]*reviewSettings\/ReviewsSettings(?:\.tsx)?|@plannotator\/ui\/components\/settings\/ReviewSettingsPage(?:\.tsx)?)['"]/m;
    const walk = (dir: string): string[] =>
      readdirSync(resolve(root, dir), { withFileTypes: true }).flatMap((entry) =>
        entry.isDirectory()
          ? entry.name === 'node_modules' ? [] : walk(`${dir}/${entry.name}`)
          : /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [`${dir}/${entry.name}`] : [],
      );
    const eager = [...walk('packages/inbox'), ...walk('apps/inbox')].filter((path) => path !== 'packages/inbox/reviewSettings/ReviewsSettings.tsx' && page.test(read(path)));
    expect(eager).toEqual([]);
    expect(read('packages/inbox/lazyParts.tsx')).toContain("lazyPart(() => import('#reviews-settings'))");
    expect(read('packages/inbox/package.json')).toContain('"#reviews-settings": "./reviewSettings/ReviewsSettings.tsx"');
  });

  // Built-artifact check: a lost eager import would still type-check and pass
  // every unit test, so the built single-file bundles are read directly.
  // Two different kinds of marker, deliberately:
  //
  // - Registration markers, which only reach a bundle when the eager module is
  //   evaluated in it: the source tags `math-eager` and `mermaid-eager` pass
  //   to their slots, and the dictionary's exported function name (the
  //   dictionary is imported ONLY by identity-tater). These are the guards for
  //   a dropped or tree-shaken side-effect import (a future
  //   `"sideEffects": false` would let Vite discard `import '.../math-eager'`,
  //   the slot would stay empty and every runtime would paint TeX for a frame).
  //   Proven by removing each import and rebuilding: the registration marker
  //   count drops to zero while the presence markers stay. The Mermaid
  //   registration marker is asserted ABSENT from both bundles: since Mermaid
  //   12 the plan editor loads the runtime lazily by policy, and an eager
  //   import creeping back in would only show up as a bigger portal entry
  //   chunk. The review bundle carries no Mermaid and no Graphviz at all: its
  //   diagrams come from the separately served engine files (see the import
  //   guard above, and the engine files checked below), so both presence
  //   markers are asserted absent there.
  // - Presence markers (a KaTeX class name, a Mermaid diagram id, an
  //   Emscripten symbol from Graphviz, the bridge global), which only say the
  //   runtime is still packed into the bundle. KaTeX is packed
  //   through utils/math-default-loader.ts's import('katex') whether or not it is registered,
  //   so `katex-display` cannot prove registration and is not asked to; the
  //   Mermaid diagram id in the plan bundle likewise proves packing only.
  //
  // dist/ is gitignored, so this is skipped on an unbuilt checkout; the CI job
  // that builds the bundles runs it right after.
  //
  // Mermaid's presence marker is a name on Mermaid's public API object, so it
  // survives minification. It is not `flowchart-v2`: Pele 1.13 names that
  // diagram id in its own detect table, so a bundle carrying Pele has it
  // without any Mermaid. (`flowchart-v2` still serves as an ABSENT marker for
  // the review page, which carries neither Pele nor Mermaid.)
  const MERMAID_RUNTIME_MARKER = 'registerExternalDiagrams';
  const REGISTRATION_MARKERS = ['plannotator-math-eager', 'uniqueUsernameGenerator'];
  const markerExpectations: Array<[bundle: string, present: string[], absent: string[]]> = [
    ['apps/hook/dist/index.html', [...REGISTRATION_MARKERS, 'katex-display', MERMAID_RUNTIME_MARKER, 'viz_set_y_invert', '__plannotatorLiveConfig'], ['plannotator-mermaid-eager']],
    ['apps/review/dist/index.html', [...REGISTRATION_MARKERS, 'katex-display', '__plannotatorLiveConfig'], ['plannotator-mermaid-eager', 'flowchart-v2', 'viz_set_y_invert']],
  ];
  for (const [path, present, absent] of markerExpectations) {
    test.skipIf(!existsSync(resolve(root, path)))(`${path} carries the eager registration and renderer markers`, () => {
      const html = readFileSync(resolve(root, path), 'utf8');
      // Asserted per marker on a boolean so a failure never prints the 20MB bundle.
      const missing = present.filter((marker) => !html.includes(marker));
      const unexpected = absent.filter((marker) => html.includes(marker));
      expect({ path, missing, unexpected }).toEqual({ path, missing: [], unexpected: [] });
    });
  }

  // The engine files the review server serves, built beside the page by
  // `apps/review`'s build (diagram-engine/build.ts) and copied by build:hook.
  // Each runtime lives in its own file, the engine carries neither, and the
  // engine brings no React of its own: every module it shares with the page
  // is read from the host the page installs (no bare import survives).
  // `mermaidRuntime` below asserts MERMAID_RUNTIME_MARKER in mermaid.js, so it
  // would find Mermaid if Mermaid were bundled into the engine.
  const ENGINE_DIRS = ['apps/review/dist/diagram-engine', 'apps/hook/dist/diagram-engine'];
  for (const dir of ENGINE_DIRS) {
    test.skipIf(!existsSync(resolve(root, dir)))(`${dir} holds the engine and both runtimes, apart`, () => {
      const file = (name: string) => readFileSync(resolve(root, dir, `${name}.js`), 'utf8');
      const engine = file('engine');
      const mermaid = file('mermaid');
      const graphviz = file('graphviz');
      const facts = {
        dir,
        engineHasMermaid: engine.includes(MERMAID_RUNTIME_MARKER),
        engineHasGraphviz: engine.includes('viz_set_y_invert'),
        engineReadsHost: engine.includes('__plannotatorDiagramEngineHost'),
        // Every import the engine names (statements and literal dynamic
        // imports); the runtimes are imported by URL from the host, never by name.
        engineImports: new Bun.Transpiler({ loader: 'js' }).scanImports(engine).map((entry) => entry.path),
        mermaidRuntime: mermaid.includes(MERMAID_RUNTIME_MARKER),
        graphvizRuntime: graphviz.includes('viz_set_y_invert'),
        mermaidCarriesKatex: mermaid.includes('katex-display'),
      };
      expect(facts).toEqual({
        dir,
        engineHasMermaid: false,
        engineHasGraphviz: false,
        engineReadsHost: true,
        engineImports: [],
        mermaidRuntime: true,
        graphvizRuntime: true,
        mermaidCarriesKatex: false,
      });
    });
  }

  // The HTML viewer bridge stays INLINE in Plannotator's bundles: the
  // `bridgeScriptUrl` seam is host-only, so the built HTML must carry the
  // bridge literal exactly once (the srcdoc injection's string constant),
  // never zero (a `bridge-script.lite` alias leaking into an app build) and
  // never twice (a second copy riding in through the generated asset). The
  // marker is the bridge's test-introspection global, which appears once in
  // the literal and nowhere else in either app.
  for (const path of ['apps/hook/dist/index.html', 'apps/review/dist/index.html']) {
    test.skipIf(!existsSync(resolve(root, path)))(`${path} inlines the HTML viewer bridge exactly once`, () => {
      const html = readFileSync(resolve(root, path), 'utf8');
      const literalCount = html.split('__plannotatorBridgeInternals').length - 1;
      expect({ path, literalCount }).toEqual({ path, literalCount: 1 });
    });
  }

  test('nothing depends on highlight.js any more', () => {
    for (const manifest of ['packages/ui/package.json', 'packages/review-editor/package.json']) {
      expect(read(manifest)).not.toContain('highlight.js');
    }
  });

  test('the dead Oniguruma WASM is aliased out of every bundled app', () => {
    for (const config of [
      'apps/review/vite.config.ts',
      'apps/hook/vite.config.ts',
      'apps/portal/vite.config.ts',
      'apps/inbox/vite.config.ts',
    ]) {
      expect(read(config)).toContain("'shiki/wasm': path.resolve(");
    }
  });

  test('the opt-in @pierre/patches WASM is aliased out of every bundled app', () => {
    for (const config of [
      'apps/review/vite.config.ts',
      'apps/hook/vite.config.ts',
      'apps/portal/vite.config.ts',
      'apps/inbox/vite.config.ts',
    ]) {
      expect(read(config)).toContain("'@pierre/patches': path.resolve(");
    }
  });

  // The alias assertions above only read SOURCE. A future @pierre/diffs bump
  // could reach the same inlined blob through a different import specifier and
  // every source check would still pass, so this reads the ARTIFACT: a base64
  // WASM module always starts `\0asm\x01\0\0\0`, which encodes with the
  // `AGFzbQ` prefix regardless of how it got inlined.
  //
  // dist/ is gitignored, so this skips cleanly on an unbuilt checkout. The CI
  // job that builds the bundles runs this file right after the build so the
  // assertion is not silently optional there.
  const bundles = ['apps/review/dist/index.html', 'apps/hook/dist/index.html', 'apps/hook/dist/inbox.html', 'apps/hook/dist/surface.html'];
  for (const path of bundles) {
    test.skipIf(!existsSync(resolve(root, path)))(`${path} ships no inlined WebAssembly`, () => {
      // Asserted on a boolean, not the string: these bundles are ~20MB and a
      // `toContain` failure would print all of it.
      const inlinedWasm = readFileSync(resolve(root, path), 'utf8').includes('AGFzbQ');
      expect({ path, inlinedWasm }).toEqual({ path, inlinedWasm: false });
    });
  }

  // The plan and review bundles are packed (build/pack-app.ts) so a session's
  // first load moves only the page, its entry chunk and its stylesheet; the
  // lazy chunks (Shiki grammars, Mermaid, ELK, Graphviz, KaTeX, fonts) stay in
  // the pack until something imports them. Re-inlining them
  // (`inlineDynamicImports`, vite-plugin-singlefile) builds and passes
  // everything else while quietly restoring the ~25 MB first load over a
  // tailnet or tunnel, so this reads the ARTIFACT.
  const forkBundles = { 'apps/hook/dist/inbox.html': true, 'apps/hook/dist/surface.html': false };
  for (const [path, fork] of Object.entries(forkBundles)) {
    test.skipIf(!existsSync(resolve(root, path)))(`${path} draws diffs with ${fork ? 'the vendored fork' : 'the stock'} @pierre/diffs`, () => {
      const onFork = readFileSync(resolve(root, path), 'utf8').includes('data-connector-level');
      expect({ path, onFork }).toEqual({ path, onFork: fork });
    });
  }

  // Up-front bytes (page + entry chunk + stylesheet + preloaded fonts) each
  // packed page may move on first load. Re-inlining takes the first load to
  // roughly the whole bundle (~17 MB review, ~30 MB plan), far past these; the
  // budget also fails when the first load itself gets heavier. A library update
  // that grows the first load must raise its budget knowingly.
  // Measured with @pierre/diffs 1.7.2 (patched, sem.11): review 5,846,272, plan 5,180,682.
  const packedBundles: Record<string, number> = {
    'apps/review/dist/index.html': 6_000_000,
    'apps/hook/dist/index.html': 5_400_000,
    'apps/hook/dist/review.html': 6_000_000,
  };
  for (const [path, upFrontBudget] of Object.entries(packedBundles)) {
    test.skipIf(!existsSync(resolve(root, path)))(`${path} loads only its entry chunk and stylesheet up front`, async () => {
      const bundle = readFileSync(resolve(root, path), 'utf8');
      const app = openPackedApp(bundle);
      const upFront = [...app.html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      let bytes = app.html.length;
      for (const asset of upFront) {
        const answer = await app.answer(asset, 'GET', null, false);
        expect({ asset, status: answer.status }).toEqual({ asset, status: 200 });
        bytes += answer.body.length;
      }
      expect(upFront.length).toBeGreaterThan(0);
      expect(bytes).toBeLessThanOrEqual(upFrontBudget);
    });

    // Packing before vite:build-import-analysis has rewritten the chunks ships
    // its placeholder, and the app then throws on its first dynamic import.
    test.skipIf(!existsSync(resolve(root, path)))(`${path} packs finished chunks`, () => {
      const preloadPlaceholder = readFileSync(resolve(root, path), 'utf8').includes('__VITE_PRELOAD__');
      expect({ path, preloadPlaceholder }).toEqual({ path, preloadPlaceholder: false });
    });

    // Vite emits KaTeX's woff and ttf fallbacks before katexWoff2Only strips
    // their url()s, so only the plugin's own prune keeps ~1.1 MB of fonts no
    // browser reads out of each packed bundle (#1617).
    test.skipIf(!existsSync(resolve(root, path)))(`${path} packs no KaTeX woff or ttf fallback`, () => {
      const fallback = /\/assets\/KaTeX_[^"]*\.(?:woff|ttf)"/.test(readFileSync(resolve(root, path), 'utf8'));
      expect({ path, fallback }).toEqual({ path, fallback: false });
    });
  }

  // With the switch on Pele ('pele-where-safe', shipped), a packed page that
  // draws diagrams carries Pele as Mermaid is carried: in the pack, fetched on
  // the first fence, never up front. Pele's core is one chunk (its error
  // class's name is in it and nowhere else), so a second copy riding in
  // through another import shows as a second chunk. Mermaid stays lazy too, so
  // a page Pele draws whole never fetches it. Code review's page carries
  // neither: its diagrams come from the engine file, which holds Pele (and
  // fetches the Mermaid runtime file only for a fence that falls back).
  const PELE_CORE_MARKER = 'PeleError';
  const MERMAID_MARKER = MERMAID_RUNTIME_MARKER;
  const packedScripts = async (path: string): Promise<{ upFront: Map<string, string>; all: Map<string, string> }> => {
    const bundle = readFileSync(resolve(root, path), 'utf8');
    const app = openPackedApp(bundle);
    const indexAt = bundle.indexOf(PACKED_ASSETS_MARKER) + PACKED_ASSETS_MARKER.length;
    const packed = Object.keys(JSON.parse(bundle.slice(indexAt, bundle.indexOf('\n', indexAt))) as Record<string, unknown>);
    const text = async (asset: string) => (await app.answer(asset, 'GET', null, false)).body.toString();
    const upFront = new Map<string, string>();
    const load = async (asset: string): Promise<void> => {
      if (upFront.has(asset)) return;
      const code = await text(asset);
      upFront.set(asset, code);
      for (const entry of new Bun.Transpiler({ loader: 'js' }).scanImports(code)) {
        if (entry.kind === 'import-statement') await load(new URL(entry.path, `http://app${asset}`).pathname);
      }
    };
    for (const m of app.html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)) await load(m[1]!);
    const all = new Map<string, string>();
    for (const asset of packed.filter((name) => name.endsWith('.js'))) all.set(asset, await text(asset));
    return { upFront, all };
  };
  const pelePacked = ['apps/hook/dist/index.html', 'apps/hook/dist/inbox.html', 'apps/opencode-plugin/plannotator.html'];
  for (const path of pelePacked) {
    test.skipIf(DIAGRAM_ENGINE_MODE === 'mermaid' || !existsSync(resolve(root, path)))(`${path} packs Pele once and fetches it and Mermaid only on first use`, async () => {
      const { upFront, all } = await packedScripts(path);
      const holding = (codes: Map<string, string>, marker: string) => [...codes].filter(([, code]) => code.includes(marker)).map(([asset]) => asset);
      const facts = {
        path,
        peleCoreChunks: holding(all, PELE_CORE_MARKER).length,
        peleUpFront: holding(upFront, PELE_CORE_MARKER).length > 0,
        mermaidPacked: holding(all, MERMAID_MARKER).length > 0,
        mermaidUpFront: holding(upFront, MERMAID_MARKER).length > 0,
      };
      expect(facts).toEqual({ path, peleCoreChunks: 1, peleUpFront: false, mermaidPacked: true, mermaidUpFront: false });
    });
  }
  const reviewPages = ['apps/review/dist/index.html', 'apps/hook/dist/review.html', 'apps/opencode-plugin/review-editor.html'];
  for (const dir of ENGINE_DIRS) {
    test.skipIf(DIAGRAM_ENGINE_MODE === 'mermaid' || !existsSync(resolve(root, dir)))(`${dir}/engine.js holds Pele and the review page does not`, () => {
      const engine = readFileSync(resolve(root, dir, 'engine.js'), 'utf8');
      const pages = reviewPages.filter((page) => existsSync(resolve(root, page)));
      const facts = {
        dir,
        engineHasPele: engine.includes(PELE_CORE_MARKER),
        pagesWithPele: pages.filter((page) => readFileSync(resolve(root, page), 'utf8').includes(PELE_CORE_MARKER)),
      };
      expect(facts).toEqual({ dir, engineHasPele: true, pagesWithPele: [] });
    });
  }

  // While the switch is 'mermaid' no built file carries any of Pele's
  // library: not the single-file builds that inline every dynamic import
  // (the Inbox surface, code review's diagram engine), and no
  // never-loaded lazy chunk in a packed app either. These markers are class
  // names only Pele's own svg writer prints (Plannotator's finder reads
  // `pele-edge`, `pele-node`, `pele-marker`, never these). The last two are
  // Plannotator's own Pele code (`utils/pele-labels.ts`), which the same
  // switch keeps out: its math labels' attribute and class. Skipped while
  // the switch is on Pele (the checks above hold then).
  const PELE_MARKERS = ['pele-shape-', 'pele-icon', 'pele-ticket', 'pele-slice-labels', 'pele-commit-label', 'data-pele-tex', 'pele-math'];
  const builtFiles = [
    'apps/review/dist/index.html',
    'apps/review/dist/diagram-engine/engine.js',
    'apps/hook/dist/index.html',
    'apps/hook/dist/redline.html',
    'apps/hook/dist/review.html',
    'apps/hook/dist/inbox.html',
    'apps/hook/dist/surface.html',
    'apps/hook/dist/diagram-engine/engine.js',
    'apps/inbox/dist/index.html',
    'apps/inbox/dist/surface.html',
    'apps/opencode-plugin/plannotator.html',
    'apps/opencode-plugin/review-editor.html',
    'apps/opencode-plugin/diagram-engine/engine.js',
  ];
  for (const path of builtFiles) {
    test.skipIf(DIAGRAM_ENGINE_MODE !== 'mermaid' || !existsSync(resolve(root, path)))(`${path} carries none of Pele while the engine switch is 'mermaid'`, () => {
      const text = readFileSync(resolve(root, path), 'utf8');
      const markers = PELE_MARKERS.filter((marker) => text.includes(marker));
      expect({ path, markers }).toEqual({ path, markers: [] });
    });
  }

  // The phone's surface stays one self-contained page (vite-plugin-singlefile):
  // a native shell loads it with no server and no network behind it.
  for (const path of ['apps/hook/dist/surface.html']) {
    test.skipIf(!existsSync(resolve(root, path)))(`${path} stays single-file`, () => {
      const html = readFileSync(resolve(root, path), 'utf8');
      const facts = { path, packed: html.includes(PACKED_ASSETS_MARKER), linksAssets: /(?:src|href)="\/assets\//.test(html) };
      expect(facts).toEqual({ path, packed: false, linksAssets: false });
    });
  }

  // The Inbox window (#2593) is one file whose scripts are packed behind the
  // page (build/pack-inbox.ts) and served by the Inbox. Inlined, every lazy
  // part was parsed and run at page load and held for the tab's life (~150 MB
  // for an empty Inbox). Going back to vite-plugin-singlefile or
  // `inlineDynamicImports`, a static import of a lazy part, or a non-ASCII
  // character in a script (V8 then keeps that script at two bytes per
  // character) builds and passes everything else, so this reads the ARTIFACT.
  const inboxWindow = 'apps/hook/dist/inbox.html';
  /** One marker per part that must wait for first use, and so must be in the pack but not up front. */
  const INBOX_LAZY_MARKERS: Record<string, string> = {
    'Coordinator Tot picker': 'data-tot-picker',
    'Settings page': 'data-settings-notifications',
    'Board page': 'data-board-show-all',
    'Reviews page': 'data-reviews-off-settings',
    'guide viewer (#guide-reader)': 'data-guide-code-view-mounted',
    'Shiki TypeScript grammar': '"scopeName":"source.ts"',
    Mermaid: MERMAID_RUNTIME_MARKER,
    Graphviz: 'viz_set_y_invert',
    // KaTeX's own error text: its class names are also in Plannotator's
    // label code (`utils/pele-labels.ts` reads `katex-display`).
    KaTeX: 'KaTeX parse error',
    // Settings → Reviews (#reviews-settings): the shared page's section mark.
    'Settings → Reviews (#reviews-settings)': 'data-review-settings-section',
    // Pele is in no build while the engine switch is 'mermaid' (checked
    // above); on, it is a lazy part like Mermaid.
    ...(DIAGRAM_ENGINE_MODE === 'mermaid' ? {} : { Pele: 'pele-shape-' }),
  };
  test.skipIf(!existsSync(resolve(root, inboxWindow)))(`${inboxWindow} loads its entry script up front and the review, diagrams and grammars on first use`, async () => {
    const bundle = readFileSync(resolve(root, inboxWindow), 'utf8');
    const app = openPackedApp(bundle);
    const markerAt = bundle.indexOf(PACKED_ASSETS_MARKER);
    expect(markerAt).toBeGreaterThan(0);
    const indexAt = markerAt + PACKED_ASSETS_MARKER.length;
    const packed = Object.keys(JSON.parse(bundle.slice(indexAt, bundle.indexOf('\n', indexAt))) as Record<string, unknown>);
    const text = async (asset: string) => {
      const answer = await app.answer(asset, 'GET', null, false);
      expect({ asset, status: answer.status }).toEqual({ asset, status: 200 });
      return answer.body.toString();
    };
    // Up front: the page and what it links (its entry script, any module preloads), with the static imports they make.
    const upFront = new Map<string, string>();
    const load = async (asset: string): Promise<void> => {
      if (upFront.has(asset)) return;
      const code = await text(asset);
      upFront.set(asset, code);
      for (const entry of new Bun.Transpiler({ loader: 'js' }).scanImports(code)) {
        if (entry.kind === 'import-statement') await load(new URL(entry.path, `http://inbox${asset}`).pathname);
      }
    };
    for (const m of app.html.matchAll(/(?:src|href)="(\/assets\/[^"]+\.js)"/g)) await load(m[1]!);
    const all = new Map<string, string>();
    for (const asset of packed) all.set(asset, await text(asset));
    const has = (codes: Iterable<string>, marker: string) => [...codes].some((code) => code.includes(marker));
    const upFrontBytes = app.html.length + [...upFront.values()].reduce((n, code) => n + code.length, 0);
    const facts = {
      // The stylesheet stays in the page, so it paints as the single-file page did; only scripts are packed.
      stylesheetInline: app.html.includes('<style') && !/<link rel="stylesheet"/.test(app.html),
      // Beside the scripts, only fonts and pictures (the canvas's drawing fonts among them, build/excalidraw-local.ts).
      onlyScriptsFontsAndPictures: packed.every((asset) => /\.(?:js|woff2|png|webp|jpg|gif|svg)$/.test(asset)),
      entryScripts: [...app.html.matchAll(/<script type="module"[^>]*\ssrc="\/assets\//g)].length,
      preloadPlaceholder: bundle.includes('__VITE_PRELOAD__'),
      lazyPartsPacked: Object.entries(INBOX_LAZY_MARKERS).filter(([, marker]) => !has(all.values(), marker)).map(([part]) => part),
      lazyPartsUpFront: Object.entries(INBOX_LAZY_MARKERS).filter(([, marker]) => has(upFront.values(), marker)).map(([part]) => part),
      nonAsciiScripts: [...all].filter(([asset, code]) => asset.endsWith('.js') && /[^\x00-\x7f]/.test(code)).map(([asset]) => asset),
      // The canvas (Excalidraw) arrives only when a canvas is opened: none of it up front.
      canvasUpFront: has(upFront.values(), 'excalidraw-host'),
      canvasPacked: has(all.values(), 'excalidraw-host'),
      upFrontUnderAThird: upFrontBytes / bundle.length < 1 / 3,
    };
    expect(facts).toEqual({
      stylesheetInline: true,
      onlyScriptsFontsAndPictures: true,
      entryScripts: 1,
      preloadPlaceholder: false,
      lazyPartsPacked: [],
      lazyPartsUpFront: [],
      nonAsciiScripts: [],
      canvasUpFront: false,
      canvasPacked: true,
      upFrontUnderAThird: true,
    });
  });

  // The window's fonts and pictures are files in the pack (build/pack-inbox.ts), fetched when drawn and cached
  // across releases. As data URLs they were ~730 KB of the page (2.58 MB raw), downloaded before anything
  // painted and again with every release. Re-inlining (a raised `assetsInlineLimit`) builds and passes
  // everything else, so this reads the ARTIFACT. Measured 1,854,415 bytes with the files out.
  // Loose on purpose: the inline-font check below is the real guard against re-inlining; this only catches a big jump.
  const INBOX_PAGE_CEILING = 2_500_000;
  test.skipIf(!existsSync(resolve(root, inboxWindow)))(`${inboxWindow} keeps fonts and pictures out of its page, and names only files it packs`, async () => {
    const app = openPackedApp(readFileSync(resolve(root, inboxWindow), 'utf8'));
    const inlineFontBytes = [...app.html.matchAll(/data:font\/[^)"']+/g)].reduce((n, m) => n + m[0].length, 0);
    const named = [...new Set([...app.html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"|url\(["']?(\/assets\/[^)"']+)/g)].map((m) => m[1] ?? m[2]!))];
    const types: Record<string, string> = { js: 'text/javascript; charset=utf-8', woff2: 'font/woff2', webp: 'image/webp', png: 'image/png', svg: 'image/svg+xml' };
    const wrong: string[] = [];
    for (const path of named) {
      const answer = await app.answer(path, 'GET', null, false);
      if (answer.status !== 200 || answer.headers['Content-Type'] !== types[path.split('.').pop()!]) wrong.push(`${path} ${answer.status} ${answer.headers['Content-Type']}`);
    }
    const preloads = [...app.html.matchAll(/<link rel="preload" as="(font|image)"[^>]*href="\/assets\/([a-z-]+)-[^"]+"/g)].map((m) => `${m[1]} ${m[2]}`);
    expect({ pageUnderCeiling: app.html.length < INBOX_PAGE_CEILING, inlineFontsUnder16KB: inlineFontBytes < 16_384, namesFonts: named.some((p) => p.endsWith('.woff2')), wrong, preloads }).toEqual({
      pageUnderCeiling: true,
      inlineFontsUnder16KB: true,
      namesFonts: true,
      wrong: [],
      preloads: ['font inter-latin-wght-normal', 'font geist-mono-latin-wght-normal', 'image tater-sidebar'],
    });
  });

  // A window left open across an update asks for the old release's font and picture names; the server answers by the
  // name without its hash (packedFileStem). If the bundler's hash ever stops matching that pattern, every old name
  // would 404 and nothing else would fail, so read the real build's names through the same function.
  test.skipIf(!existsSync(resolve(root, inboxWindow)))(`every font and picture ${inboxWindow} packs has a name without its hash`, () => {
    const bundle = readFileSync(resolve(root, inboxWindow), 'utf8');
    const index = JSON.parse(bundle.slice(bundle.indexOf(PACKED_ASSETS_MARKER) + PACKED_ASSETS_MARKER.length).split('\n', 1)[0]!) as Record<string, unknown>;
    // Vite's own output, flat under /assets/; the copied excalidraw fonts (/assets/excalidraw/…) keep fixed names.
    const files = Object.keys(index).filter((p) => /^\/assets\/[^/]+\.(?:woff2|webp|png|jpg|gif|svg)$/.test(p));
    expect({ some: files.length > 0, unnamed: files.filter((p) => packedFileStem(p) === null) }).toEqual({ some: true, unnamed: [] });
  });
});

describe('marketing embeds', () => {
  const youtubePosts = [
    'apps/marketing/src/content/blog/local-diff-review-for-coding-agents.md',
    'apps/marketing/src/content/blog/plan-diff-see-what-changed.md',
    'apps/marketing/src/content/blog/plannotator-meets-pi.md',
    'apps/marketing/src/content/blog/sharing-plans-with-your-team.md',
    'apps/marketing/src/content/blog/welcome.md',
  ];

  test.each(youtubePosts)('%s uses YouTube privacy-enhanced embeds', (path) => {
    const content = read(path);
    expect(content).not.toContain('www.youtube.com/embed/');
    expect(content).toContain('www.youtube-nocookie.com/embed/');
  });

  test('the in-app help dialog uses YouTube privacy-enhanced embeds', () => {
    const toolstrip = read('packages/ui/components/AnnotationToolstrip.tsx');
    expect(toolstrip).not.toContain('www.youtube.com/embed/');
    expect(toolstrip).toContain('www.youtube-nocookie.com/embed/');
  });

  test('the Tater sprite sheets reach only the plan editor, which registers them', () => {
    const sprite = /from\s+['"][^'"]*TaterSprite(?:Pullup|Sitting)['"]/;
    expect(read('packages/ui/components/Viewer.tsx')).not.toMatch(sprite);
    expect(read('packages/ui/components/AnnotationToolstrip.tsx')).not.toMatch(sprite);
    expect(read('packages/editor/App.tsx')).toContain("import '@plannotator/ui/utils/tater-sprites-eager';");
  });
});
