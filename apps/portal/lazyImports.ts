/**
 * The share portal's lazy parts: which imports its build points elsewhere,
 * and the Vite plugin that does it (`plannotator-lazy-parts`, used by
 * ./vite.config.ts).
 *
 * A shared plan opened from a link should paint before the parts a first read
 * does not draw have downloaded. The plan page (packages/editor/App.tsx and
 * its header) and the Viewer import those parts directly, as every other app
 * uses them; in this build, those imports point at the share portal's parts
 * instead, which load each part as its own chunk on first use
 * (packages/editor/lazyParts.tsx, packages/ui/components/viewerLazyParts.tsx).
 * KaTeX's eager registration becomes an empty module: math loads on the first
 * math in a document. Only the importers listed here are pointed elsewhere;
 * the lazy parts themselves still import the real modules, as chunks.
 *
 * Guards: tests/portal-lazy-parts.test.ts (every importer still imports its
 * target, and every name it takes is exported by the twin), the plugin itself
 * (a build fails when a listed import was never redirected), and
 * ./check-budgets.ts (each part stays a chunk of its own, out of the entry).
 */
import { realpathSync } from 'node:fs';
import type { Plugin } from 'vite';

export interface LazyImport {
  /** The file whose import is pointed elsewhere, from the repo root. */
  importer: string;
  /** The module it imports, as every other app does. */
  target: string;
  /** What the share portal's build loads in its place. */
  twin: string;
  /** The chunk the part loads from: check-budgets.ts expects a `<chunk>-*.js` outside the first load. */
  chunk: string;
}

const APP = 'packages/editor/App.tsx';
const APP_HEADER = 'packages/editor/components/AppHeader.tsx';
const VIEWER = 'packages/ui/components/Viewer.tsx';
const DOC_BADGES = 'packages/ui/components/DocBadges.tsx';
const EDITOR_LAZY = 'packages/editor/lazyParts.tsx';
const VIEWER_LAZY = 'packages/ui/components/viewerLazyParts.tsx';

export const LAZY_IMPORTS: readonly LazyImport[] = [
  { importer: APP, target: 'packages/ui/utils/math-eager.ts', twin: 'apps/portal/math-on-first-use.ts', chunk: 'katex' },
  { importer: APP, target: 'packages/ui/components/ImageLightbox.tsx', twin: VIEWER_LAZY, chunk: 'ImageLightbox' },
  { importer: APP, target: 'packages/ui/components/html-viewer/index.ts', twin: EDITOR_LAZY, chunk: 'HtmlViewer' },
  { importer: APP, target: 'packages/ui/components/MarkdownEditor.tsx', twin: EDITOR_LAZY, chunk: 'MarkdownEditor' },
  { importer: APP, target: 'packages/ui/components/ai/DocumentAIChatPanel.tsx', twin: EDITOR_LAZY, chunk: 'DocumentAIChatPanel' },
  { importer: APP, target: 'packages/ui/components/ExportModal.tsx', twin: EDITOR_LAZY, chunk: 'ExportModal' },
  { importer: APP, target: 'packages/ui/components/plan-diff/PlanDiffViewer.tsx', twin: EDITOR_LAZY, chunk: 'PlanDiffViewer' },
  { importer: APP, target: 'packages/ui/components/CodeFilePopout.tsx', twin: EDITOR_LAZY, chunk: 'CodeFilePopout' },
  { importer: APP, target: 'packages/ui/components/goal-setup/GoalSetupSurface.tsx', twin: EDITOR_LAZY, chunk: 'GoalSetupSurface' },
  { importer: APP, target: 'packages/editor/components/AnnotateAgentTerminalPanel.tsx', twin: EDITOR_LAZY, chunk: 'AnnotateAgentTerminalPanel' },
  { importer: APP_HEADER, target: 'packages/ui/components/Settings.tsx', twin: EDITOR_LAZY, chunk: 'Settings' },
  { importer: VIEWER, target: 'packages/ui/components/ImageLightbox.tsx', twin: VIEWER_LAZY, chunk: 'ImageLightbox' },
  { importer: VIEWER, target: 'packages/ui/components/CommentPopover.tsx', twin: VIEWER_LAZY, chunk: 'CommentPopover' },
  { importer: VIEWER, target: 'packages/ui/components/VimModeOverlay.tsx', twin: VIEWER_LAZY, chunk: 'VimModeOverlay' },
  { importer: VIEWER, target: 'packages/ui/components/blocks/TablePopout.tsx', twin: VIEWER_LAZY, chunk: 'TablePopout' },
  { importer: DOC_BADGES, target: 'packages/ui/components/OpenInAppButton.tsx', twin: VIEWER_LAZY, chunk: 'OpenInAppButton' },
];

/**
 * Every chunk check-budgets.ts holds out of the first load: each lazy part
 * above, and the parts that load on first use without a redirect (the
 * diagram blocks, already lazy in every app).
 */
export const LAZY_CHUNKS: readonly string[] = [...new Set([...LAZY_IMPORTS.map((e) => e.chunk), 'MermaidBlock'])];

/** A file id with forward slashes and no query, as Vite spells ids (on Windows too). */
export function slashed(id: string): string {
  return id.split('?')[0]!.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** The key two spellings of one file share: slashed, with a lower-case drive letter (Windows paths ignore case there). */
export function idKey(id: string): string {
  return slashed(id).replace(/^([A-Za-z]):\//, (_, d: string) => `${d.toLowerCase()}:/`);
}

/** The file's real path (a symlinked temp folder resolved, as Vite resolves ids), slashed; the path itself when it does not exist. */
export function realId(id: string): string {
  const s = slashed(id);
  try {
    return slashed(realpathSync.native(s));
  } catch {
    return s;
  }
}

export interface LazyMatcher {
  /** Whether an importer id is one of the listed importers. */
  isImporter(importerId: string): boolean;
  /** The listed import an importer's resolved import is, if any. */
  entryFor(importerId: string, resolvedId: string): LazyImport | undefined;
  /** The absolute id to load for a listed import. */
  twinId(entry: LazyImport): string;
}

/**
 * Matches the ids Vite hands the plugin against the list, by real path: the
 * repo may sit behind a symlink (macOS's /tmp is /private/tmp), and Windows
 * spells paths with backslashes and either drive-letter case.
 * `realpath` is replaceable for tests.
 */
export function lazyMatcher(repoRoot: string, entries: readonly LazyImport[] = LAZY_IMPORTS, realpath: (id: string) => string = realId): LazyMatcher {
  const cache = new Map<string, string>();
  const real = (id: string) => {
    const s = slashed(id);
    let hit = cache.get(s);
    if (hit === undefined) {
      hit = slashed(realpath(s));
      cache.set(s, hit);
    }
    return hit;
  };
  const abs = (file: string) => real(`${slashed(repoRoot)}/${file}`);
  const key = (id: string) => idKey(real(id));
  const byImporter = new Map<string, Map<string, LazyImport>>();
  for (const e of entries) {
    const importer = idKey(abs(e.importer));
    const targets = byImporter.get(importer) ?? new Map<string, LazyImport>();
    targets.set(idKey(abs(e.target)), e);
    byImporter.set(importer, targets);
  }
  return {
    isImporter: (importerId) => byImporter.has(key(importerId)),
    entryFor: (importerId, resolvedId) => byImporter.get(key(importerId))?.get(key(resolvedId)),
    twinId: (entry) => abs(entry.twin),
  };
}

const describe = (e: LazyImport) => `${e.importer} -> ${e.target}`;

/**
 * The listed imports a build never redirected, as the message that fails it,
 * or null when every one was.
 */
export function unredirectedMessage(entries: readonly LazyImport[], hits: ReadonlySet<LazyImport>): string | null {
  const missed = entries.filter((e) => !hits.has(e));
  if (!missed.length) return null;
  return [
    `The share portal's lazy parts were not applied to ${missed.length} import${missed.length === 1 ? '' : 's'} listed in apps/portal/lazyImports.ts:`,
    ...missed.map((e) => `  ${describe(e)}`),
    'Each listed file must still import its target (a rename, a move or a new barrel breaks the match). Update the list, or the import, so the part loads on first use instead of with the page.',
  ].join('\n');
}

/**
 * Points the listed imports at their twins. A build in which any listed
 * import was never redirected fails at its end with the list, rather than
 * shipping the parts in the entry. `vite dev` loads modules on request, so
 * there it only redirects.
 */
export function lazyPartsPlugin(repoRoot: string, entries: readonly LazyImport[] = LAZY_IMPORTS): Plugin {
  const match = lazyMatcher(repoRoot, entries);
  const hits = new Set<LazyImport>();
  let building = false;
  return {
    name: 'plannotator-lazy-parts',
    enforce: 'pre',
    configResolved(config) {
      building = config.command === 'build';
    },
    buildStart() {
      hits.clear();
    },
    async resolveId(source, importer, options) {
      if (!importer || !match.isImporter(importer)) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      const entry = resolved && match.entryFor(importer, resolved.id);
      if (!entry) return resolved;
      hits.add(entry);
      return { ...resolved, id: match.twinId(entry) };
    },
    buildEnd(error) {
      if (error || !building) return;
      const message = unredirectedMessage(entries, hits);
      if (message) this.error(message);
    },
  };
}
