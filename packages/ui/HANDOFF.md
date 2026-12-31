# Handoff: reusing Plannotator's document UI in Workspaces

This document is for the team building the commercial **Workspaces** app. It explains what this PR shipped, how the published packages are put together, and exactly how Workspaces plugs its own backend (storage, auth, realtime, AI) into the same document UI that Plannotator uses — without forking or rebuilding it.

If you read nothing else, read **"The 60-second version"**, **"Supported imports"**, and **"The seam catalog"**.

---

## The 60-second version

- Plannotator's document UI (markdown rendering, theme, the annotation editor, settings, comments, file browser, plan diff, layout) is now two installable npm packages: **`@plannotator/ui`** (React components + hooks + theme) and **`@plannotator/core`** (pure utils + types, zero dependencies, browser-safe).
- Workspaces installs both, imports the components it wants, imports one stylesheet, loads fonts, and calls **`configurePlannotatorUI({ ... })` once at startup** to plug in its own backend.
- Every place the UI talks to a backend is an **optional seam**. Each seam has a default that reproduces today's Plannotator behavior (hitting `/api/*` over fetch). If Workspaces passes its own implementation, the UI uses that instead. If it passes nothing, it behaves like Plannotator.
- Plannotator itself is **unchanged** — it passes nothing and keeps using the defaults. This is the core constraint the whole design protects (see "The law").

---

## What this PR changed (inventory)

**New package: `@plannotator/core`** — a browser-safe, zero-dependency package carved out of `@plannotator/shared`. It holds the pure utilities and types `ui` depends on, so `ui` can be installed without dragging in Plannotator's Node/server code. Modules were moved with `git mv` (not copied). CI typechecks it with no `@types/node` so a `node:` import can't sneak in.

Core modules: `agents`, `agent-jobs`, `browser-paths`, `code-file`, `compress`, `crypto`, `external-annotation`, `extract-code-paths`, `favicon`, `feedback-templates`, `goal-setup`, `open-in-apps`, `project`, `source-save`, plus extracted type files (`config-types`, `storage-types`, `workspace-status-types`, `ai-context`, `types`).

**`@plannotator/shared` re-exports core via one-line shims** — e.g. `packages/shared/project.ts` is just `export * from '@plannotator/core/project';`. This is why none of Plannotator's ~99 internal import sites changed: they still import from `@plannotator/shared/*` and get the moved code transparently.

**`@plannotator/ui` got the host-override seams** (the bulk of the diff) plus:
- `configure.ts` — the single front door, `configurePlannotatorUI()`.
- Each seam file gained a `setX`/`resetX` (or `get`) accessor and a default implementation.
- `*.seam.test.tsx` files — tests proving each seam defaults to Plannotator behavior and routes to a host override when set.
- Precompiled `styles.css` (~187KB, ~31KB gzip) built from `styles-entry.css` via `vite.css.config.ts`, so a consumer doesn't have to wire Tailwind to use the theme. Font binaries are **not** bundled (the consuming app owns fonts) — including KaTeX's math fonts: the publish build deliberately excludes `katex/dist/katex.min.css` (which would inline ~1.1MB of fonts). If you render math, see "Math rendering (KaTeX)" below.
- `wideMode.ts` moved from `packages/editor` into `ui/utils` (it was UI-layer state).

Net: roughly 130 files changed, +5k/−2.4k vs main (regenerate with `git diff main --stat` for exact numbers — this line goes stale with every rebase). Most of the deletions are the `git mv` of core modules out of `shared`; most of the additions are seams + tests + the moved core package.

---

## Architecture: three packages, one rule

```
@plannotator/core   ← pure utils + types. zero deps. browser-safe (no node:). PUBLISHED.
       ↑
@plannotator/ui     ← React components + hooks + theme + configure(). PUBLISHED.
                       depends on core (exact-version lockstep).
       ↑
@plannotator/shared ← Node/git/server logic. PRIVATE to the monorepo.
                       re-exports core's moved modules via shims so Plannotator is untouched.
```

- **Workspaces installs `@plannotator/ui` + `@plannotator/core`.** It never touches `shared` (that's Plannotator's server-side code).
- **No circular dependencies by construction**: `core` imports nothing, `ui` imports `core`, `shared` imports `core`. One direction only.
- **The packages ship TypeScript source, not compiled JS.** Workspaces' bundler compiles them (it's an internal consumer, and this keeps source-mapping and tree-shaking clean). That means Workspaces needs a TS/TSX-capable bundler — Vite + React 19 + Tailwind v4, with `moduleResolution: "bundler"`, `allowImportingTsExtensions`, `jsx: "react-jsx"`. Because your `tsc` type-checks the shipped `.ts`/`.tsx` with **your** compiler options (`skipLibCheck` only exempts `.d.ts`), the source is kept clean under `strict: true` — **CI-enforced**: `packages/ui/tsconfig.strict-consumer.json` type-checks the supported-import surface under full strict as part of the repo's `typecheck`, mirroring a standalone Vite consumer (which is also how it was originally verified).

### The seam pattern (how an override works)

Each seam is a module-level variable holding the current implementation, defaulting to Plannotator's behavior, with a setter:

```ts
// utils/storage.ts (representative)
export interface StorageBackend {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

const cookieBackend: StorageBackend = { /* Plannotator's cookie reads/writes */ };
let backend: StorageBackend = cookieBackend;            // ← the default IS today's behavior

export function setStorageBackend(b: StorageBackend) { backend = b; }   // ← host override
export function resetStorageBackend() { backend = cookieBackend; }      // ← tests restore default
```

Everything in the UI reads through `backend`. Plannotator never calls the setter, so it stays on cookies. Workspaces calls `setStorageBackend(itsOwnBackend)` once at startup (via `configurePlannotatorUI`) and the whole UI persists settings to Workspaces' store instead.

**A note on this being module-level (a "singleton") and not a React Provider:** this is intentional and safe *for a client-side app*. Each user's browser runs its own copy of these variables; there's one logged-in user per browser; nothing is shared across users. The only setup where a module-level global is wrong is **server-side rendering** — one server process rendering for many concurrent users would let one user's render read another's identity. **Workspaces does not do SSR**, so this is a non-issue. If Workspaces ever adds SSR for this UI, that's the moment to revisit (the fix would be a React `<PlannotatorUIServices>` provider, and `configurePlannotatorUI` would become a thin compatibility shim over it). Until then, don't add that complexity.

---

## The seam catalog

Pass any subset of these to `configurePlannotatorUI({ ... })`. Anything omitted keeps Plannotator's default. The interfaces below are the real contracts as shipped.

| Seam (config key) | Type | What it controls | Default behavior |
|---|---|---|---|
| `storageBackend` | `StorageBackend` | Where UI settings persist (identity, plan-save prefs, toggles) | Cookies |
| `identityProvider` | `IdentityProvider` | Who the current user is — stamps `author`, drives the `(me)` badge, and (via `isEditable()`) whether the Settings rename controls show | Reads `displayName` from ConfigStore (server > cookie > generated "tater" name); editable |
| `imageSrcResolver` | `(path, base?) => string` | Turns a stored image path/ref into a URL the browser can load | `/api/image?path=…` (http(s) URLs pass through unchanged) |
| `uploadTransport` | `UploadTransport` | Where pasted/attached images upload to | `POST /api/upload` (multipart), returns `{ path }` |
| `docPreviewFetcher` | `(path, base?) => Promise<DocPreviewResult \| null>` | Hover/inline preview of a linked `.md` doc | `GET /api/doc` |
| `fileTreeBackend` | `FileTreeBackend` | The file/folder browser tree + live-watch | `GET /api/reference/files`, EventSource watch |
| `draftTransport` | `DraftTransport` | Auto-saved annotation drafts (survive a crash/reload) | `GET/POST/DELETE /api/draft` |
| `externalAnnotationTransport` | `ExternalAnnotationTransport<T>` | Live/agent comments streamed into the doc | SSE `/api/external-annotations/stream` + polling snapshot + CRUD |
| `aiTransport` | `AITransport` | The "Ask AI" chat session/query/abort/permission | `POST /api/ai/{session,query,abort,permission}` |
| `serverSync` | `ServerSyncFn` | Push a settings change back to the server | No-op-ish (Plannotator's local sync) |
| `loadSettingsFromBackend` | `boolean` | After install, re-hydrate settings from your `storageBackend` | off |
| `mathRendererLoader` | `() => Promise<MathRenderer>` | How KaTeX is loaded when no renderer is registered before the first math node renders (see "Lazy renderers and eager entries"). Once registered, the package default is never called, not even as a fallback after a rejected load, and `resetMathRenderer()` keeps the registration (0.34.0); a default load already in flight at registration still fills the slot (pre-existing, see `setMathRendererLoader`), so register before the first math render | `utils/math-default-loader`'s `import('katex')`, JS only; CSS stays yours |
| `identityGenerator` | `() => string` | The synchronous generator behind the default "tater" display name when no `identityProvider` is installed | A built-in 16 x 16 word pool of the same `adjective-noun-tater` shape; Plannotator registers the full dictionary via `utils/identity-tater` |
| `alertIconRenderer` | `(name: string) => ReactNode | null` | The icon rendered for a GitHub alert whose title line carries `<!-- icon: name -->` (0.38.0; grammar in `utils/alertTitle`). Called only for a title line with an icon comment and no leading emoji; a null return falls back to the type icon | `null` for every name: the type's own icon, the package bundles no icon set |
| `fenceTheme` | `(colorTheme: string, mode: 'light' \| 'dark') => string \| undefined` | The Shiki theme every fence-style surface renders in (Viewer fences, `CodeBlock`, the code-file hover preview, the plan diff view, code review suggestion snippets: everything that reads `useFenceTheme` / `resolveFenceTheme`). Return a theme name to use it, `undefined` to keep the default for that (palette, mode); a throw or an empty string also falls through, and a name Shiki does not know renders the block as plain text. Install it before the first render; it is read on every render, so a later change applies the next time a fence re-renders. The code-review diff pane's dark/light pair (`resolveSyntaxTheme`) is not affected. Also `setFenceThemeResolver` / `resetFenceThemeResolver` on `utils/syntaxTheme` (0.50.0) | The palette's `SHIKI_THEME_MAP` entry, else `plannotator-fence-dark` / `plannotator-fence-light` (`FENCE_SYNTAX_THEME`: Pierre's themes with their low-contrast colours fixed); outside a ThemeProvider the mode is the page's (`utils/pageColorMode`). Replaces mutating the exported `SHIKI_THEME_MAP`, which keeps working but is not a supported seam |
| `skillCatalogTransport` | `() => Promise<SkillCatalogEntry[]>` | The skill catalog the comment composers' `/` and `$` picker lists | `GET /api/skills` on the page origin |
| `skillContentTransport` | `(name: string) => Promise<unknown>` | A human-only skill's SKILL.md, pasted into feedback | `GET /api/skills/content?name=` on the page origin |
| `skillReferenceExport` | `boolean` | Whether the fetched catalog feeds each comment's "Skills referenced" list in the export; false for a host that composes one block per message (ui 0.53.0) | true |
| `skillInstructionsDestination` | `string` | What a composer's "Includes skill instructions" line says the instructions go with (ui 0.53.0) | `'your feedback'` |
| `webmcp` | `WebMcpPolicy` | The WebMCP provider policy, `{ enabled, namePrefix }` | Enabled whenever the browser exposes `document.modelContext`, prefix `plannotator.` |
| `componentTooltips` | `boolean` | Draw ui's own hover text through `components/HostTitle` as ui's `Tooltip` instead of a native `title` (ui 0.53.0) | false: native titles |
| `digitHexIssueRefs` | `boolean` | Render a digit-only 6/8-digit `#123456` / `#12345678` (word boundary, no leading zero) as an issue ref instead of a hex swatch, only where `InlineMarkdown` can build a ref link (`githubRepo` on a known forge). Also `setDigitHexIssueRefs` / `resetDigitHexIssueRefs` / `getDigitHexIssueRefs` on `components/InlineMarkdown` for tests (#1932) | false: swatches, exactly as before |
| `crossRepoRefsWithoutRepo` | `boolean \| { host: string }` | Link an `owner/repo#123` ref where `InlineMarkdown` has no `githubRepo`: `true` on github.com, `{ host }` on that host, both by `forgeRefLinks`' rule (GitLab's `/-/issues/N`; a host it cannot form a link for leaves the ref plain). A caller that passes `githubRepo` is unchanged (its forge host decides, an unknown self-hosted host still leaves refs plain), and bare `#123` still needs `githubRepo`. It may be set again at any time: every mounted `InlineMarkdown` subscribes and re-renders with the new value. Also `setCrossRepoRefsWithoutRepo` / `resetCrossRepoRefsWithoutRepo` / `getCrossRepoRefsWithoutRepo` and the `CrossRepoRefsWithoutRepo` type on `components/InlineMarkdown` | false: such refs stay plain text, exactly as before |
| `richCopy` | `boolean` | The selection toolbar's Copy button (`Viewer`, `HtmlViewer`) copies rich text: one clipboard item, `text/html` plus `text/plain` (#1972). Also `setRichCopyEnabled` / `resetRichCopyEnabled` / `getRichCopyEnabled` on `utils/richCopyPolicy` for tests | false: Copy copies plain text, the toolbar exactly as before |
| `copyShimmer` | `boolean` | Copying selected text (Ctrl/Cmd+C, the browser's Copy) plays one soft band of light across the selection's highlight (`utils/copyShimmer`): a fixed, `pointer-events: none`, `aria-hidden` layer over a native selection, or the pending highlight marks' own background. Passive: never prevents the copy or writes the clipboard; Copy buttons are untouched. Nothing is written to the page during the copy event itself (the light is drawn in the next frame). Settings shows its Copy shimmer switch only where this is true. Also `setCopyShimmer` / `resetCopyShimmer` / `getCopyShimmer` / `getCopyShimmerOffered`, and `setCopyShimmerPreference` for the person's own switch (Plannotator's apps call `followCopyShimmerSetting` from `utils/copyShimmerSetting`, the config store's `copyShimmer`) | false: nothing new on copy |
| `touchSelectionToolbar` | `boolean` | Where the main pointer is a finger (`(pointer: coarse)`), `AnnotationToolbar` goes 30px below the whole selection (iOS Safari draws its own edit menu above it), stays inside the visible screen with an 8px margin plus the safe-area insets (above the selection only when there is no room below), hides while its selection is scrolled away, and its buttons are 44px targets. Hosts pass the whole selection's rect as `touchAnchorRect`. Also `setTouchSelectionToolbar` / `resetTouchSelectionToolbar` / `getTouchSelectionToolbar` and the pure `placeTouchToolbar` on `utils/touchToolbarPlacement` | false: the toolbar placed and sized exactly as before, on every screen |
| `touchSelectionAddressSwitch` | `boolean` | Hidden trial, off by default: the host reads `?touch-select=new` (on, remembered for the browser through the storage seam) and `?touch-select=today` (off, forgotten) from the page's address. On, `Viewer` uses `useAnnotationHighlighterTouchOffer` instead of `useAnnotationHighlighter` (the one seam: `hooks/pickAnnotationHighlighter`, decided once per page): a finger's selection is never painted while it is made; a resting selection gets `TouchSelectionToolbar` (`AnnotationToolbar` with the new optional `unpainted` prop), and a button paints it. Also `setTouchSelectionAddressSwitch` / `resetTouchSelectionAddressSwitch` / `touchSelectionOfferOn` on `utils/touchSelectionSwitch` | false: the address is never read; `Viewer` calls `useAnnotationHighlighter` exactly as before |
| `pageMarks` | `boolean` | Page marks for a host that rewrites ui's `:has()` rules anchored on the page root (a whole-document style pass on every DOM change in Chromium) to attributes: `<body data-pn-popout>` while a `PopoutDialog`'s dialog (`[data-popout="true"]`) is in the page. The sheets keep their `:has()` rules. Also `setPageMarks` / `resetPageMarks` / `getPageMarks`, and the refcounted `holdPageMark` / `holdPageMarkAbove`, on `utils/pageMarks` | false: no attribute is set |
| `clickAWord` | `boolean` | Click a word: in a `Viewer`'s Select input method, one click on a word highlights it (see "Click a word" below). `false` turns it off for every Viewer; the `Viewer` prop `clickAWord` wins over this. Also `setClickAWord` / `resetClickAWord` / `getClickAWord` on `utils/clickAWordPolicy` | true: a click on a word highlights it |
| `diagramRemoteLoads` | `boolean` | Whether a rendered diagram may load anything from another host. `false`, for a host that must never let a diagram call another host (a signed-in hosted app): see "Diagrams that load nothing from another host" below for what it stops and what still needs the page's CSP. Read at each render, so a late call applies to the next diagram. Also `setDiagramRemoteLoads` / `resetDiagramRemoteLoads` / `getDiagramRemoteLoads` on `utils/diagramRemoteLoadsPolicy` | true: as before, the page's own policy decides |
| `deferOffscreenCodeHighlight` | `boolean` | A code fence away from the view keeps its plain text (same characters, same size) and is highlighted when it comes near (before the frame that shows it), the rest in idle time; print and `flushPendingHighlights(root?)` finish them (`utils/codeHighlight`). Default false: every fence highlighted as it mounts. The Inbox, plan review and annotate pass true. |
| `codeHighlightWorker` | `CodeHighlightWorker` | With `deferOffscreenCodeHighlight`: `{ html(code, lang, theme) }`, every fence's markup made off the main thread (a Web Worker with its own Shiki core and `utils/codeHighlightHtml`'s builder). A fence, on screen too, shows its plain text until the answer; markup made once is there at once. It must always answer: null, and the page highlights the fence. Default none. Plannotator's own windows pass `packages/fence-worker`. |

### Interface details worth knowing

**`StorageBackend`** — must be **synchronous** (`getItem`/`setItem`/`removeItem` return immediately). If the host's real store is async (a key-value store, a database, a server round trip), back this with an in-memory cache that you hydrate before mounting the UI, and write through asynchronously. That's also what `loadSettingsFromBackend: true` is for — it re-reads settings from your backend right after install, once it's in place.

**No cookies on a configured host.** Settings resolution is **lazy** (first settings access, not module import). Plannotator's default backend is cookies (its servers run on random ports, so cookies are the only storage that survives across sessions there), and on first resolution the store seeds missing defaults — including a generated identity — into whatever backend is live. Because `configurePlannotatorUI` installs your `storageBackend` before anything reads a setting, a host that configures at startup gets **zero `plannotator-*` cookies** written to its origin, ever: all reads and seeding writes go to your backend. (Covered by `config/configStore.lazyInit.seam.test.ts`.) Only an unconfigured consumer — or one that reads settings before calling configure — falls back to cookie writes.

> **⚠️ Ordering is load-bearing and nothing enforces it.** Call `configurePlannotatorUI` only **after** your settings hydration has completed. If you configure while the cache is still empty, `loadSettingsFromBackend` finds nothing, **seeds generated defaults into your backend via `setItem`** (including a freshly generated random display name), and nothing ever re-runs hydration — so the junk defaults can win over the user's real settings, and if your `setItem` writes through to durable storage they persist. The sync-and-prehydrated rule is a contract, not a runtime check. (For `localStorage`, which is already synchronous, none of this bites.)

**`IdentityProvider`** — `getIdentity(): string` (display name), `isCurrentUser(author): boolean`, and optional `isEditable(): boolean` (default editable). For Workspaces this is your auth'd user. **Return `isEditable() => false`** for logged-in users: Workspaces stamps the author from the server-side account id and users can't rename themselves, so the UI must hide its rename/regenerate controls — otherwise a locally-chosen name diverges from the server-stamped author (the "split author" hazard). Two things to know: (1) when the host's user record carries no display name, `getIdentity()` can only return the email or id until the backend adds one; (2) free-text author names *are* accepted for anonymous commenters on open docs, so `isEditable()` may return `true` for that branch.

**`UploadTransport`** — `upload(file: File): Promise<{ path: string; originalName? }>`. The default does Plannotator's `POST /api/upload` and returns the server path. For a host, send the bytes to your asset API and return the content-addressed URL (or an opaque ref) in `path`. Things a host asset layer commonly does that the adapter must handle: if the API makes the **caller choose the asset path** (and refuses a path a document owns), your adapter — not the UI — owns path selection (namespace uploads, e.g. an `assets/` prefix); if it enforces a **size cap or content-type allowlist**, surface upload failures; and when asset URLs need **no signing** (content-addressed, served from a cookieless origin), `imageSrcResolver` can be a pass-through — returning a full URL in `path` renders directly (the default resolver passes http(s) URLs through).

**`DraftTransport`** — `load()`, `save(body, { keepalive })`, `remove(generation, { keepalive })`. The generation-gated tombstone and keepalive retry logic stay inside the hook; you only provide the three transport calls. `keepalive: true` means "best-effort deliver this even though the page is closing" (maps to `fetch(..., { keepalive: true })` or `navigator.sendBeacon`). One non-obvious contract on `load()`: it returns `{ data, generation }`, where `generation` is the **deletion tombstone counter** for the no-draft case — Plannotator's server encodes it in the 404 body so a stale tab can't resurrect a deleted draft. If your backend tracks draft deletions, return the tombstone generation with `data: null`; if it doesn't, return `{ data, generation: null }` and the hook still works (you just lose stale-tab deletion protection). Optionally, `save()` may resolve `{ staleGeneration }` when your store refused the body as stale (Plannotator's server answers `409 { draftGeneration }`); the hook then raises its counter above that generation and saves once more. Resolving nothing (the old `Promise<void>`) keeps the previous behavior.

**`ExternalAnnotationTransport<T>`** — `subscribe(onEvent, onError) => unsubscribe`, `getSnapshot(since) => { annotations, version } | null` (return `null` for "no changes", i.e. the 304 case), plus `add/remove/update/clear`. For a host this is your realtime layer — a WebSocket or SSE channel fanning out comment events. `T` extends `{ id: string; source?: string }`; if your annotation type adds fields, call `setExternalAnnotationTransport<YourType>()` directly for full type safety (the `configure` front door pins the base type for ergonomics).

**`AITransport`** and **`FileTreeBackend`** currently return `Response` objects** (the raw `fetch` response) rather than parsed domain types — `session/query` return `Promise<Response>`, `loadTree/loadVaultTree` return `Promise<Response>` whose JSON is a known shape. **This is a known rough edge** (see "Known rough edges"). To satisfy these today, Workspaces has to hand back something `Response`-shaped (status, `.json()`, and for `query`, an SSE body stream). It works, but it leaks the old HTTP contract. We deliberately left it as-is for the first cut (move-don't-rewrite); expect to clean it up in a v2 driven by what's actually painful when you wire it.

---

## How Workspaces consumes it

```bash
npm install @plannotator/ui @plannotator/core
```

```ts
// app entry, once at startup
import { configurePlannotatorUI } from "@plannotator/ui/configure";
import "@plannotator/ui/styles.css";

// load fonts (the stylesheet references --font-sans / --font-mono but ships no binaries)
import "@fontsource-variable/inter";
import "@fontsource-variable/geist-mono";
// …or provide your own fonts and set --font-sans / --font-mono to match.

configurePlannotatorUI({
  storageBackend,                 // your settings store (localStorage is already sync)
  identityProvider,               // your auth'd user (isEditable:false for logged-in users)
  imageSrcResolver,               // your asset URL scheme (pass-through for content-addressed URLs)
  uploadTransport,                // upload pasted images to your asset API
  docPreviewFetcher,              // your doc store
  fileTreeBackend,                // your workspace file tree + realtime watch
  draftTransport,                 // your draft store
  externalAnnotationTransport,    // adapt your realtime (WebSocket, SSE) onto this
  // aiTransport,                 // omit unless you have an AI backend (stays default/off)
  serverSync,                     // your settings push
  loadSettingsFromBackend: true,  // re-hydrate settings from storageBackend after install
});
```

```ts
// then render the components you want
import { Viewer } from "@plannotator/ui/components/Viewer";
```

A few component-specific behaviors (e.g. an "open this diff in the editor" action) are passed as **props** at the render site rather than through `configure` — those are local to one component, not app-global.

### Mapping the seams to a host backend

What each seam asks of a host, and how much adapter work it usually takes. The host app's own routes and storage are its business; this table only names the shape the seam needs.

| Seam | What the host provides | Effort |
|---|---|---|
| `storageBackend` | A synchronous settings store (`window.localStorage` already matches as-is; an async store needs a prehydrated in-memory cache, see "Interface details"). | trivial |
| `identityProvider` | The signed-in user the host already holds. `getIdentity()` returns whatever display value the host has (an email or id when there is no name), `isCurrentUser(a)` compares against the user's id, `isEditable() => false` for signed-in users. | thin adapter |
| `imageSrcResolver` | Pass-through when asset URLs are content-addressed and need no signing; otherwise the host's URL mapping. | trivial |
| `uploadTransport` | A call to the host's asset upload API. The adapter owns asset-path selection. | new adapter |
| `docPreviewFetcher` | A read of one document from the host's document store. | thin adapter |
| `fileTreeBackend` | The host's document list, plus its own live-watch if it has one. | thin adapter |
| `draftTransport` | Any per-document store the host has; `sendBeacon` (or `fetch` keepalive) for the close path. | thin adapter |
| `externalAnnotationTransport` | **The transport kind may differ.** A host whose realtime is a WebSocket channel, or whose comments are REST with no live push, adapts its comment events onto `subscribe` (or adds an SSE endpoint). | biggest adapter |
| `aiTransport` | Only if the host has an AI backend. Leave at default/off until it does. | new infra (later) |
| `serverSync` | An endpoint that persists the settings delta. | thin adapter |

A host that installs its own `serverSync` also receives a `firstRunSeen` object (`{ [dialog storage key]: version seen }`) when one of Plannotator's one-time dialogs is dismissed; it may ignore it, as the dialog's cookie still records it.

It also receives `permissionMode` (one of `acceptEdits`, `auto`, `bypassPermissions`, `default`) when a person picks a Claude Code permission mode in the plan review's first-run setup or Settings; it may ignore it, as the browser's own cookies still record the choice. A host whose `serverConfig` carries `permissionMode` makes the setup skip in a browser that has not chosen one.

**Backend follow-up (host side, not a UI change):** readable author names instead of raw user ids in comments need the host's user and annotation data to carry a display-name field.

---

## Supported imports (the allowlist)

The exports map is broad (wildcards over `./components/*`, `./hooks/*`, `./utils/*`), because Plannotator's own apps consume the package too. **Importable is not the same as supported for a host.** A number of exported modules still call Plannotator's local server directly, with no seam — they exist for Plannotator's plan-review/code-review apps and will break (failed fetches to `/api/*` on your origin) if a host renders them. (The wildcards aren't even literally complete: a handful of `.ts` files under `components/` don't resolve through the `*.tsx` pattern — e.g. `components/diagramLanguages`. Everything in the supported table below resolves; stay on the list.)

We deliberately did **not** restructure the exports map in this PR (move-don't-rewrite); this list is the contract instead.

### Supported — safe for a host that configures the seams

| Import | Notes |
|---|---|
| `configure` (`configurePlannotatorUI`) | The front door. Also re-exports **every seam contract type** (`StorageBackend`, `IdentityProvider`, `UploadTransport`/`UploadResult`, `DraftTransport`, `ExternalAnnotationTransport`/`ExternalAnnotationEvent`, `AITransport`, `FileTreeBackend`/`VaultNode`, `ImageSrcResolver`, `DocPreviewFetcher`/`DocPreviewResult`, `ServerSyncFn`) so host adapters need one import. |
| `theme` / `styles.css` | Theme tokens + precompiled stylesheet. **Prefer `styles.css`.** The raw `theme` export still `@import`s KaTeX (re-acquiring the fonts `styles.css` deliberately excludes, as separate lazy files) and contains Tailwind v4 `@theme` at-rules, so it's inert without Tailwind processing. |
| `types` | `Annotation`, `Block`, `AnnotationType`, etc. |
| `utils/parser` (`parseMarkdownToBlocks`, `exportAnnotations`) | Pure — no backend. |
| `utils/questionAnswers` (`upsertQuestionAnswerAnnotation`, `collectQuestionAnswers`, `resolveQuestionAnswers`, `questionAnswerToAnnotation`, `buildQuestionPanelRows`, `questionProgress`, `nextOpenQuestionKey`, `focusQuestionCard`) | Pure (except `focusQuestionCard`, which scrolls and focuses a card in the DOM). Applies `Viewer`'s `onAnswerQuestion` to your annotation list and derives the panel rows and progress (0.48.0; see "Questions in documents"). |
| `components/QuestionProgressChip`, `components/QuestionsPanelSection` | The header "N/M answered" chip and the panel's Questions section (0.48.0). `AnnotationPanel` renders the section itself when you pass `questionRows`. |
| `components/BlockRenderer` + the block components it renders (`TableBlock`, `HtmlBlock`, `Callout`, `MermaidBlock`, `MathBlock`, …) | Pure rendering. |
| `components/InlineMarkdown` | Code-file hover previews route through the `docPreviewFetcher` seam. Wiki-link rendering takes the sync `resolveLinkedDoc` prop (live labels + deleted-doc treatment; see "Wiki-link seams (0.27.0)"). |
| `components/Viewer` | The full annotatable document. Required props: `markdown` and `taterMode` (pass `false`). **Pass `disableCodePathValidation` unless you implement `/api/doc/exists`** — code-path validation is a prop-level opt-out, not a `configure` seam. `annotationHeader={{ onInputMethodChange, onModeChange, hideQuickLabel? }}` opts into one Viewer-owned, in-flow header containing the compact annotation controls and existing document actions. It reserves its measured responsive height, preserves all document badges, and follows `stickyActions` as one unit; omit it for the legacy action bar. Compact mode contains no help link. `hideQuickLabel` still requires the host to clamp restored mode state away from `'quickLabel'`. A host-owned scroll element must be supplied through `ScrollViewportProvider` (`hooks/useScrollViewport`) so stuck chrome and anchor clearance use the real scroller. |
| `components/MarkdownEditor` | Theme-bridging wrapper over `@plannotator/markdown-editor`. Takes CM6 extensions via the `extensions` prop (captured ONCE per `documentId` — see "Wiki-link seams (0.27.0)") and re-exports `wikiLinks`, `linkWidgets`, `refreshLinkWidgets` (0.47.0), `embedPicker`, `embedSlashItem`, `planEmbedInsert`, and their public types. |
| `components/MarkdownDiff` | Theme-bridging wrapper over `@plannotator/markdown-editor`'s frozen two-revision diff. Same shim pattern as `components/MarkdownEditor` (ThemeProvider bridge, `extensions` passthrough, grid card chrome); never editable. See "Frozen markdown diff (0.28.0)". |
| `components/CommentPopover` | Anchor capture + comment entry. Ask-AI UI renders only if you pass `onAskAI`. |
| `components/AnnotationPanel` | Renders from your annotation state; no fetches of its own. |
| `components/AnnotationCard` | The panel's plan comment card on its own, for a host that places cards itself. Props and slots only; no fetches, no scrolling, and no browser storage unless the host passes `onEdit` and the edit box opens. See "The comment card on its own". |
| `components/AnnotationToolstrip` | The annotation mode toolstrip (Select / Pinpoint / Markup / Comment / Redline / Label). **Pass `showHelpLink={false}` in a host** — the default help modal embeds Plannotator's own YouTube walkthroughs. `hideQuickLabel` omits only the Label button (`StickyHeaderLane` forwards it, so the pinned scroll header matches); it hides the control, it does **not** clamp the mode — keep host mode state out of `'quickLabel'` (including preferences restored through `utils/editorMode`, which accepts it from storage) or text selection silently opens the quick-label picker with no visible cause. `hideInputMethodSwitch` likewise omits the pinpoint/drag switch. *(Blessed in 0.35.0.)* |
| `components/StickyHeaderLane` | The backward-compatible standalone ghost lane used by Plannotator beside Viewer's legacy action bar. Defaults remain hidden/inert at rest and visible only while stuck, including the incumbent hidden chrome during its fade. Its `visibility="always"` mode remains a zero-height overlay and therefore requires host-owned clearance. New hosts that need a visible in-flow header should use `Viewer.annotationHeader` instead; it owns both clusters and their clearance. **The `visibility="always"` / `sticky={false}` pair is soft-deprecated as of 0.37.0**: it shipped in 0.36.0, its one intended consumer moved to `Viewer.annotationHeader` before adopting it, and it has no known consumers. It is retained for compatibility and still tested, but do not build new integrations on it. `sticky={false}` uses normal-flow positioning, creates no intersection observer, and must be paired with `visibility="always"`. Wide active-label, tight icon-only, and narrow stacked fallbacks remain measurement-driven, and `hideQuickLabel` still forwards to the compact toolstrip. |
| `components/DiffFileTree` (`DiffFileTree`, plus the row atoms `DiffFileTreeFolderRow`, `DiffFileTreeFileRowContent`, `ChangeTypeLetter`, `DiffCounts`, `diffFileTreeIndent`) | Read-only diff file tree: required `files` / `selectedPath` / `onSelect`. Pure React; no backend. See "Diff file tree". |
| `utils/diffFileTree` (`buildDiffFileTree`, `getAncestorPaths`, `getVisualFileOrder`, `getAllFolderPaths`) + `hooks/useDiffFileTreeExpansion` | The tree builder and folder open/closed state behind it. Pure. |
| `components/ThemeProvider` | Color-mode context. |
| `theme-modes` (`THEME_MODES`, `Mode`) | The supported Light/Dark/System catalog and mode type. `Mode` also remains exported from `components/ThemeProvider` for compatibility with existing consumers. |
| `components/ImageThumbnail` / `getImageSrc` | Routes through `imageSrcResolver`. |
| `components/AttachmentsButton` | Routes through `uploadTransport`. |
| Seam-backed hooks: `useAnnotationHighlighter`, `useAnnotationDraft`, `useCodeAnnotationDraft`, `useExternalAnnotations`, `useFileBrowser` | Their network access goes through the seams in the catalog above. |
| `config` (`ConfigStore`) | Persists through `storageBackend`. |
| `components/TableOfContents` | Pure — renders from `blocks`; pair with `useActiveSection` for scroll-spy. *(Blessed in 0.24.0.)* |
| `components/ResizeHandle` + `hooks/useResizablePanel` | Layout pair for draggable panel widths; persists the width through the `storageBackend` seam. *(Blessed in 0.24.0.)* |
| `hooks/useActiveSection` | Scroll-spy over rendered headings; no backend. *(Blessed in 0.24.0.)* |
| `components/MarkdownContentsRail` + `components/DeferredMarkdownContentsRail` | Workspaces' document contents rail (ticks in the right gutter, the Contents panel on hover and on click since 2026-11-29: "Contents rail: opens on hover" below), moved here; no backend. Its styles are their own sheet, `@plannotator/ui/contents-rail.css`: import it outside any CSS layer. Its scroll math is `utils/headingScrollSpy` (+ `hooks/useHeadingScrollSpy` for a list, `components/DocumentContents`). See README "Document contents rail" and "Scroll-spies: one per surface". |
| `hooks/useScrollViewport` | Resolves the scrolling element for viewport-aware UI; no backend. *(Blessed in 0.24.0.)* |
| `utils/annotationHelpers` | Pure annotation utilities (`getAnnotationCountBySection`, `buildTocHierarchy` + `TocItem`). *(Blessed in 0.24.0.)* |
| `components/html-viewer` (`HtmlViewer`, `projectHostThreads`, `buildPersistedHtmlAnchor`) | The raw-HTML annotation viewer: overlay-projected placed markers, pinpoint anchors, multi-target comments. Props + validated bridge protocol; no backend of its own. See "Raw-HTML annotation viewer + syntax-highlighting migration (0.29.0)" and "HTML annotation parity seams". *(Blessed in 0.29.0.)* |
| `components/space` (`SpaceState`, `SpacePeople`, `SpaceTabs`, `SpaceOverview`, `SpaceThread`, `KindIcon`, `SpaceText`, `SpaceLiveIcon`, `SpaceLiveName`) + `space.css` | The space screen: the state panel, the tabs beside it, the Overview and Thread tabs, the people row with each person's agents, a space's kind mark, and an agent's live reading and writing. Props, slots and callbacks only; no backend. See README "Space panel". |
| `components/HtmlSurfaceControls` | The eye / refresh / pen header controls for an HTML surface, with per-string `labels` overrides. Presentation only. See "HTML annotation parity seams". |
| `hooks/useHtmlRefresh` | Re-fetch a rendered HTML document through a host-supplied `fetchSnapshot`, remount the viewer on a reload generation, acknowledge the restore report once. See "HTML annotation parity seams". |
| `shortcuts` (`useHtmlAnnotateShortcuts`, `defineShortcutScope`, the scope registry) | The declarative keyboard-shortcut engine and the per-surface scopes, including the HTML annotate scope (Mod+Shift+A toggles annotate mode, Mod+Shift+X shows/hides the tools). Pure: React plus `utils/platform`; no backend. |
| `utils/selectionActions` + `components/SelectionActionsDropdown` | The host selection-actions seam: `SelectionAction`, `SelectionActionContext`, the pure `buildSelectionActionContext`, and the dropdown `AnnotationToolbar` opens. Pure React; no backend. *(Blessed in 0.43.0.)* |
| `utils/mentions` + `components/MentionPicker` + `hooks/useMentionAutocomplete` | The `@` mention seam behind `CommentPopover`'s `mentionSource` (and, since 0.43.1, `Viewer`'s and `HtmlViewer`'s): the pure grammar (`mentionTrigger`, `mentionMatches`, `applyMentionPick`, `survivingMentions`), the portaled picker, and the keyboard state machine. Pure React; no backend. *(Blessed in 0.43.0.)* |
| `utils/composerTokens` | The comment composer's token highlight ranges: `skillTokenRanges`, `mentionTokenRanges`, `mergeTokenRanges` and `ComposerTokenRange`. Pure (no DOM, no styling) — the one place that decides which bytes of a composer's text are a token and which source wins when two claim the same ones. *(Blessed in 0.44.0.)* |
| `utils/inputMethod` (`getInputMethod`, `saveInputMethod`, `refreshInputMethodStamp`) | The per-surface pinpoint/drag input-method preference with its TTL. Persists through the `storageBackend` seam; no backend of its own. |
| `utils/codeHighlight` / `utils/codeBlockMark` / `utils/syntaxTheme` | The Shiki-based fence highlighter, swap-surviving annotation marks, and palette→Shiki theme mapping. Replaces all `.hljs` styling. *(Blessed in 0.29.0.)* |
| `utils/math` (`loadMathRenderer`, `getMathRenderer`, `getMathRendererSource`, `setMathRenderer`, `setMathRendererLoader`, `getMathRendererLoader`, `resetMathRenderer`) and `utils/math-eager` | The math renderer slot and its eager KaTeX registration. Import `utils/math-eager` for synchronous typesetting on the first commit; call `loadMathRenderer()` to pre-warm the lazy path. `resetMathRenderer()` empties the slot and keeps the registered loader; `setMathRendererLoader(null)` drops it. See "Lazy renderers and eager entries". |
| `utils/mermaid-math-slot` | Alias target only: what a host redirects Mermaid's own `katex` import to, so `$$` labels in diagrams typeset through the math slot and the host build carries one KaTeX chunk. Never import it yourself. See "Lazy renderers and eager entries", item 2. |
| `components/comments` (`CommentsBeside`, `CommentsViewControl`, `useCommentsView`, `openThreadCount`, `besideGeometry`, `stackBeside`, `paintedMarksInContainer` and the types beside them) and `comments.css` | Comment cards beside the words they are about, or as one list in the margin: layout only. The host owns the comments, draws each card with `AnnotationCard` through `renderThread`, brings its own bottom sheet (`renderSheet`) and its own storage for the remembered view (`store`). It writes on the host's scroll element and undoes it on unmount (listed on `CommentsBeside`). Import `comments.css`, and add the folder and `components/ui/{button,dropdown-menu}.tsx` to your `@source`. See "Comments beside the text" in `README.md`. *(ui 0.69.0.)* |
| `components/chat` (`ChatFrame`, `ChatFrameLauncher`, `ChatWindowStore`, `ChatTranscript`, `ChatMarkdown`, `ChatComposer` and the hooks and types beside them) | The shared floating chat window: screen code only. The host owns the conversation, the transport and anything saved. `richMarkdown` opts in to images and the rest of what `marked` writes for GFM (README "Floating chat window"). Add the folder and `components/ui/{button,textarea}.tsx` to your `@source`, and define the theme tokens listed in `components/chat/index.ts`. See "Floating chat window" in `README.md`. *(Published in ui 0.56.0.)* |
| `utils/identity-tater` (`loadTaterDictionary`) | Side-effect entry that registers the full username dictionary into the identity generator slot. The dictionary is a lazy chunk (`utils/identity-dictionary`), and the module uses top-level `await`, so your bundler target must support it. Import it only if you rely on the default tater names and want the full dictionary; a host with `identityProvider` should not. See "Lazy renderers and eager entries", item 3. |
| `utils/mermaid` (`loadMermaidRuntime`, `getMermaidRuntime`, `getMermaidRuntimeSource`, `setMermaidRuntime`, `MERMAID_CONFIG`) and `utils/mermaid-eager` | The Mermaid runtime slot and its eager registration. Omit `utils/mermaid-eager` for the lazy path with retry, which is what Plannotator itself does since 0.40.0 (Mermaid 12); import it to register the runtime in your entry chunk at startup. See "Lazy renderers and eager entries" and "Mermaid 12 (0.40.0)". |
| `utils/mermaidTheme` (`buildMermaidThemeVariables`, `readThemeTokens`, `applyMermaidTheme`, `mermaidThemeKey`, `buildMermaidConfig`, `ensureContrast`, `buildMermaidShadow`, `DEFAULT_MERMAID_SHADOW_AMOUNT`), `utils/diagramShadow` and `utils/cssColor` | Theme-aware diagram configuration: the pure token-to-`themeVariables` mapping with its contrast guard, the palette-derived node shadow (`options.shadowAmount`, default 0.7 of Mermaid's own), the document token reader, and the cached per-`(palette, mode, shadow amount)` `initialize` step `MermaidBlock` runs before each render. Additive; with no theme tokens on the document the static `MERMAID_CONFIG` stays in force. See "Theme-aware Mermaid diagrams (0.40.0)". |
| `components/frame` + `frame.css` | The page frame: rail, edges, versions panel, reading line and phone sheets. Host words, storage and colours come in as props; no backend. Import `frame.css` once in a Tailwind v4 entry after the theme. See `components/frame/README.md`. |

**AI is fully avoidable** — with one precision worth knowing. No AI *UI* is reachable from the supported components: `useAIChat` is imported only by `components/ai/DocumentAIChatPanel` and `useAIProviderConfig`, neither of which any supported component imports, and `CommentPopover`'s Ask-AI affordance exists only behind the optional `onAskAI` prop. `configure.ts` does statically import the `useAIChat` module (it needs `setAITransport`), but if you never use AI the hook is dead code and bundlers eliminate it — verified empirically: a standalone consumer's production bundle importing the full supported surface contains zero `/api/ai` strings. Don't import `components/ai/*` and don't pass `aiTransport`, and you ship no AI code.

### Unsupported — calls Plannotator's local server, no seam

Don't import these in a host. Each hits hardcoded Plannotator endpoints:

- `components/sidebar/VersionBrowser`, `hooks/usePlanDiff`, `components/plan-diff/*` — `/api/plan/version(s)` (Plannotator's version history; Workspaces builds its own versions UI anyway).
- `hooks/useArchive`, `components/sidebar/ArchiveBrowser` — `/api/archive/*`.
- `hooks/useAgents`, `hooks/useAgentJobs`, `components/AgentsTab` — `/api/agents/*`.
- `components/Settings`, `components/settings/HooksTab` — Plannotator-specific tabs (Obsidian vaults, hooks, integrations).
- `components/ExportModal`, `components/OpenInAppButton` — `/api/save-notes`, `/api/open-in` (Obsidian/Bear/editor integrations).
- `components/goal-setup/*` — Plannotator's goal-package scaffolding endpoints.
- `hooks/useEditorAnnotations` — `/api/editor-annotations` (VS Code extension only).
- `hooks/useLinkedDoc` — `/api/doc` directly (the `docPreviewFetcher` seam covers `InlineMarkdown`'s hover previews, **not** this full linked-doc overlay).
- `hooks/useValidatedCodePaths` — `/api/doc/exists` (this is what `Viewer`'s `disableCodePathValidation` turns off).
- `utils/sharing` — Plannotator's public paste service (share-URL feature).
- `hooks/useUpdateCheck`, `components/MenuVersionSection`, `components/PlanHeaderMenu` — Plannotator release checks.
- `utils/planAgentInstructions`, `utils/reviewAgentInstructions` — generate agent instructions that curl Plannotator's local API.
- `components/DecisionControl`, `utils/decisionSpec`, `hooks/useDismissablePopover` — session decision chrome for Plannotator's own approve/deny/exit endpoints (a host's session decisions are its own outcomes against its own backend).

If Workspaces ever wants one of these surfaces, the path is the same as everything else: add a seam to the module in a Plannotator PR, don't fork the component.

### Math rendering (KaTeX): one-time setup if you render equations

The renderer's `MathBlock` (and inline math) uses KaTeX. **KaTeX's stylesheet and its ~1.1MB of math fonts are deliberately NOT in the published `styles.css`** — bundling them would 9x the CSS for every page load, math or not. This is app-developer setup, done once; end users never touch it. Pick one:

1. **Self-hosted (recommended for production):** copy `katex/dist/katex.min.css` + `katex/dist/fonts/` to your own asset origin and add one `<link rel="stylesheet">`. No third-party dependency in your serving path; fonts download lazily, only on pages that actually render math.
2. **CDN tag:** `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@<version>/dist/katex.min.css">` in your HTML — pin `<version>` to the `katex` version in `@plannotator/ui`'s package.json (`^0.19.0` from ui 0.55.0, `^0.18.11` in ui 0.54.0, `^0.16.47` before) so CSS and the bundled KaTeX JS stay in step. A stylesheet from another KaTeX minor does not match the markup: 0.18 renamed 21 internal classes (see "Dependency bumps: KaTeX 0.18, @pierre/diffs 1.5.2, Mermaid 12.2 (published in ui 0.54.0)"). The same goes for a self-hosted copy (option 1). Same lazy-font behavior; adds a third-party origin.
3. **Bundler import:** `import 'katex/dist/katex.min.css';` next to your `styles.css` import — your bundler ships the fonts as separate lazy-loaded files. With npm/bun this resolves out of the box (`katex` is a dependency of `@plannotator/ui` and gets hoisted); under pnpm's strict `node_modules`, add `katex` to your own dependencies to import it directly.

If you skip all three and render math, equations appear as broken-looking raw HTML — that's the symptom to recognize. If you never render math, do nothing.

The JS side is separate and lazy by default: KaTeX's runtime is no longer on the static import graph of `MathBlock` / `InlineMarkdown`. A host that renders `Viewer` without importing `@plannotator/ui/utils/math-eager` gets the TeX source in the same wrapper for one frame, then the typeset markup once `import('katex')` resolves. See "Lazy renderers and eager entries" for the opt-back and the loader seam.

---

## The annotation anchor schema (what you're storing)

When a host persists annotations (your REST comment API), the anchor fields on `Annotation` are the de facto contract. Store them as opaque JSON and round-trip them unchanged — but you should know what they are and when they go stale.

From `@plannotator/ui/types`:

```ts
interface Annotation {
  // ...
  originalText: string;   // the exact text that was selected
  startMeta?: { parentTagName: string; parentIndex: number; textOffset: number };
  endMeta?:   { parentTagName: string; parentIndex: number; textOffset: number };
  mathTargets?: Array<{ blockId: string; tex: string; displayMode: boolean }>; // math selections only
}
```

`startMeta`/`endMeta` are **web-highlighter's DOM anchors**, captured against the *rendered* document: the tag name of the element containing the selection endpoint, the index of that element among all same-tag elements in the rendered DOM (document order), and the character offset within that element's text. They are positional, not content-addressed — they encode "the 14th `P`, character 32", not "this sentence".

**Reattachment order** (in `useAnnotationHighlighter`, when a stored annotation is re-applied to a rendered document):

1. **Math targets first** — if `mathTargets` is present, the matching KaTeX elements are located by `blockId` + exact `tex` string.
2. **Anchor restore** — `highlighter.fromStore(startMeta, endMeta, originalText, id)`. Works when the rendered DOM structure matches what it was at capture time.
3. **Text-search fallback** — if the anchors produce nothing (DOM changed shape), the hook searches the rendered text for an exact, whitespace-normalized occurrence of `originalText` and wraps it manually. This finds the **first** occurrence — if the selected text appears more than once, the highlight can attach to the wrong instance.
4. **Failure** — if the text is gone too, the hook logs a `console.warn` and applies **no highlight**. The annotation is *not* deleted: it still appears in the annotation panel and in exported feedback, it just has no visual anchor in the document body.

**What this means for a host:** anchors survive re-renders of the *same* markdown. Once the document body is edited, the anchors are best-effort — `originalText` is the real recovery key, and an annotation whose text was deleted degrades to a panel-only comment. If you build "comments follow the text through edits" on top of this (Workspaces will, with live editing), plan to re-anchor server-side or via your Yjs layer; don't expect these DOM anchors to do it.

**Honesty note:** the failure path (step 4) is exercised in real use but is **not covered by automated tests** — nothing in the suite asserts the stale-anchor behavior. Treat the described degradation as accurate-but-unverified-by-CI, and test it in your integration if you depend on it.

**Migration caveat — reference-style link resolution (#923):** `parseMarkdownToBlocks` now rewrites CommonMark reference links (`[text][id]`) and blanks their `[id]: url` definitions before splitting into blocks, so documents containing that syntax render differently than they did before this pass existed — a `[text][id]` pair that used to render as literal bracket text now renders as a link, and the definition line disappears from the rendered DOM entirely. That changes both the text and the per-tag DOM index at the affected positions. Any annotation whose `startMeta`/`endMeta` was captured against the *old* (pre-resolution) render of such a document — i.e. persisted before a host upgrades past this change — can restore onto the wrong text after upgrading, same as any other DOM-structure change described above; the text-search fallback (step 3) is the recovery path, and `originalText` is what to fall back to if you need to re-anchor server-side.

---

## Known rough edges (and why they're fine for now)

1. **`AITransport` / `FileTreeBackend` leak `Response`.** They return raw fetch `Response` objects instead of clean domain types (`{ sessionId }`, `AsyncIterable<AIMessage>`, `{ tree, workspaceStatus }`). A reviewer correctly flagged this. We kept it deliberately: the goal of this PR was **move-don't-rewrite**, and reshaping these contracts is exactly the kind of redesign that's better driven by the real consumer (Workspaces) once you feel the pain. Plan a v2 pass on these two once you've wired them.

2. **`InlineMarkdown.tsx` is large (~1k lines)** and now hosts the `docPreviewFetcher` seam inline. Cheap future cleanup: extract the doc-preview seam into its own module so the renderer shrinks. Not blocking.

3. **Module-level singletons, not a Provider.** Covered above — safe because Workspaces is client-side, not SSR. Only revisit if SSR is added.

4. **~~The markdown editor can't take live-collab extensions yet.~~ RESOLVED in 0.27.0.** The plan of record shipped exactly as written: `@plannotator/atomic-editor` ≥0.7.0 and `@plannotator/markdown-editor` ≥0.3.2 thread an optional `extensions?` prop through to the CM6 editor, and the ui shim now declares and forwards it (see "Wiki-link seams (0.27.0)"). You can thread `y-codemirror.next` — or any CM6 extension, e.g. `wikiLinks` — through `components/MarkdownEditor`. Mind the capture-once-per-`documentId` caveat.

None of these block adoption. They're the honest "here's what we'd polish next" list.

---

## UI engine: Base UI (0.23.0)

As of `0.23.0`, `@plannotator/ui` is built on **Base UI** (`@base-ui/react@^1.6.0` — caret, so your own Base UI install dedupes against ours; two copies would break context across portals) instead of Radix. This follows shadcn/ui making Base UI its default engine (July 2026). The migration was deliberate and whole-package: **zero `@radix-ui/*` packages remain** — no mixed engines. Per-component reports with hand-verification checklists live in `packages/ui/.migration/`.

### Dependency changes

- Removed dependencies: `@radix-ui/react-dialog`, `react-dropdown-menu`, `react-popover`, `react-slot`, `react-tabs`, `react-tooltip`.
- Added dependency: `@base-ui/react@^1.6.0` (regular dependency — installs transitively, nothing for you to add).
- **Peer dependency removed: `tailwindcss-animate`.** The kit's enter/exit animations are now CSS-transition-based (Base UI's `data-starting-style`/`data-ending-style`), so the plugin is no longer used. If your Tailwind config loaded it only for this package, you can drop it. Remaining peers are unchanged: `react`, `react-dom`, `tailwindcss`.

### Breaking API changes in 0.23.0 (what a consumer must change)

1. **`asChild` → `render`, everywhere.** `<Button asChild><a/></Button>` becomes `<Button render={<a/>}>label</Button>` (children go on the wrapper, element props on `render`). Applies to `Button`, `Badge`, `DialogTrigger`/`DialogClose`, `DropdownMenuTrigger`, `PopoverTrigger`, and tab parts.
2. **Menu item selection:** `onSelect(event)` no longer exists. Use `onClick`; to keep the menu open after a click (the old `event.preventDefault()` idiom), pass `closeOnClick={false}`. `textValue` → `label`.
3. **`DropdownMenuCheckboxItem` / `DropdownMenuRadioItem` no longer close the menu on click by default** (Base UI defaults `closeOnClick` to `false` for these two; plain `DropdownMenuItem` still closes). Pass `closeOnClick` explicitly for the old behavior. `checked="indeterminate"` is gone (boolean only).
4. **`DropdownMenuLabel` must be nested inside a `DropdownMenuGroup`** (it wires `aria-labelledby`); a free-floating label was legal under Radix.
5. **`PopoverAnchor` export removed.** Base UI has no Anchor part; anchored positioning is a Positioner concern. A custom anchor is now `PopoverContent`'s `anchor` prop (see "`PopoverContent`: `anchor`, `collisionPadding`, `container`"); do not fork the wrapper.
6. **Content-level focus/dismiss callbacks are gone.** `onOpenAutoFocus`/`onCloseAutoFocus` → `initialFocus`/`finalFocus` props (element/ref/boolean, on `DialogContent`/`PopoverContent`/`DropdownMenuContent`). `onEscapeKeyDown`/`onPointerDownOutside`/`onInteractOutside` → the Root's `onOpenChange(open, eventDetails)`: branch on `eventDetails.reason` (`'escape-key'`, `'outside-press'`, `'focus-out'`) and call `eventDetails.cancel()` to block the close.
7. **`onOpenChange` gains a second `eventDetails` argument** on every overlay Root. Existing single-arg handlers keep compiling and working.
8. **Styling hooks changed.** `data-[state=open/closed]` → `data-open`/`data-closed`; triggers expose `data-popup-open`; active tab is `data-active` (was `data-[state=active]`); highlighted menu items are `data-highlighted` (items are no longer DOM-focused, so `focus:` variants on menu items do nothing). CSS vars: `--radix-<comp>-content-transform-origin` → `--transform-origin`, `--radix-<comp>-trigger-width` → `--anchor-width`, available-size vars → `--available-width`/`--available-height`.
9. **Tabs behavior:** arrow keys now move focus WITHOUT activating (Base UI's manual-activation default; pass `<TabsList activateOnFocus>` for the Radix feel), and an uncontrolled `Tabs` activates its first tab by default (Radix activated none).
10. **Tooltip:** `children` must be a single React element (was loosely typed). Unset-delay defaults shift: open delay 700ms → 600ms, skip-window 300ms → 400ms (irrelevant if you set them via `TooltipProvider`). `TooltipProvider` deliberately KEEPS the Radix-era prop names (`delayDuration`, `skipDelayDuration`, `disableHoverableContent`) and maps them internally — your provider call sites don't change.
11. **Portals render a wrapper `<div>`** (Radix portals rendered nothing extra). Only matters if you style popups via direct-child selectors on `document.body`.
12. **`Button` now defaults to `type="button"`** (Base UI's Button primitive). Under Radix it rendered a plain `<button>`, whose implicit type is `submit` — a bare `<Button>` inside a `<form>` no longer submits it. Pass `type="submit"` explicitly (it overrides the default). No in-repo forms exist; this is consumer-only.

Dialog/dropdown enter/exit animations look the same (fade+scale, 150–200ms) but are transitions, not keyframes — the subtle Radix `slide-in-from-*` nudge on menus is gone, matching the shadcn base registry look.

### What did NOT change

- Every export name (`Dialog*`, `DropdownMenu*`, `Popover*`, `Tabs*`, `Tooltip*`, `Button`, `Badge`, `PopoutDialog`, `SearchableSelect`) and the theme/token system.
- The seam catalog and `configurePlannotatorUI()` — the engine swap is invisible to the backend seams.
- The strict-consumer TS gate (`tsconfig.strict-consumer.json`) stayed green throughout; your `tsc --noEmit` should too.

Re-verify your seam contract against `0.23.0` before adopting; the list above is exactly what to test against.

---

## Consumer enablement (0.24.0)

Six items accumulated through Workspaces' first three integration slices. All are additive; every default reproduces 0.23.0 behavior.

1. **`AnnotationPanel` host props.** `renderCardFooter?: (annotation) => ReactNode` — a per-card slot at each plan-annotation card's foot (plug reply/resolve UI in; clicks inside the slot don't select the card). `readOnly?: boolean` — hides the built-in mutation affordances (delete/edit on all card kinds); selection and scrolling still work, and as of 0.30.0 the host footer slot still renders (see "Unanchored-annotation reporting + readOnly footer fix (0.30.0)").
2. **Six more supported imports** (already in the table above, tagged *Blessed in 0.24.0*): `TableOfContents`, `ResizeHandle` + `useResizablePanel`, `useActiveSection`, `useScrollViewport`, `utils/annotationHelpers`. All verified under the strict-consumer gate.
3. **`Viewer`/`CommentPopover` `allowImages?: boolean`.** Pass `false` when you have no `uploadTransport` — the attach-image affordance disappears instead of dead-ending. (CommentPopover already had the prop; Viewer now exposes and threads it.)
4. **`Viewer` `readOnly?: boolean`.** View-only users: suppresses every composer entry point (selection toolbar, comment popovers, quick labels, pinpoint, global comment, attachments, checkbox toggles) while existing annotations still render and select.
5. **Stricter consumer gate.** `tsconfig.strict-consumer.json` now also enforces `verbatimModuleSyntax`, `noUnusedLocals`, `noUnusedParameters` — the shipped source passes them, so you no longer have to relax those flags in your own tsconfig.
6. **Content-verifying restore (opt-in).** `useAnnotationHighlighter({ verifyRestoredContent: true, onRestoreMismatch })`: a position-based restore that resolves onto the wrong text (document drift) is removed and re-anchored by text search; if the original text is gone entirely, `onRestoreMismatch(annotation, restoredText)` fires and nothing is painted. Default off. If you built a host-side guard for this, you can delete it.

---

## HtmlViewer rendering neutrality (0.25.0)

`HtmlViewer` no longer writes into a rendered document's namespace (Workspaces' upstream brief; supersedes the H-ask-1 patch — delete it on adoption). Arbitrary HTML now renders exactly as in a standalone browser tab:

1. **No bare token injection.** Host theme tokens travel only as viewer-owned `--pn-*` properties (srcdoc block and the bridge's theme handler, which now refuses non-`--pn-` writes). A document defining `--muted`/`--background`/etc. keeps its own values in both host themes.
2. **No root mutations.** The `light` class toggle and the `color-scheme: light` injection are gone for arbitrary documents; light/dark resolves from the document + OS.
3. **Diff CSS gated and scoped.** `<ins>`/`<del>` styles are injected only while `diffActive` and target `ins.plannotator-diff`/`del.plannotator-diff`. If your host renders its own version-diff HTML through the viewer, tag the generated wrappers with `class="plannotator-diff"`; author-written `<ins>`/`<del>` markup is never restyled.
4. **Host theming is opt-in per document.** `<meta name="plannotator-theme" content="host">` in the document's head restores the bare-token push, the `light` root class, and a symmetric `color-scheme` sync — for that document only. Documents relying on the old implicit override must add the tag.

The contract is pinned by `components/html-viewer/srcdoc.test.ts` (no bare custom-property declarations, no `color-scheme`, `--pn-*`-only bridge writes, scoped diff selectors).

---

## Resize-handle seams + file-browser filtering (0.26.0)

Two additive changes; every default reproduces 0.25.0 behavior.

1. **Resize-handle host seams** (`ResizeHandle` + `useResizablePanel`, both already blessed). For hosts that want different edge interactions:
   - `ResizeHandle` new props: `hideHoverTrack?: boolean` (suppress the hover color-reveal entirely), `trackClassName?: string` (restyle the inner 4px track — `className` only reaches the outer wrapper), and `tooltip?: ReactNode` (cursor-following hint, portaled to `document.body`, hidden mid-drag). The track also carries a `[data-resize-track]` attribute (same host-CSS pattern as `[data-collapse]`), so you can kill the hover reveal from plain CSS: `[data-resize-track] { background: none !important; }`.
   - `useResizablePanel` new options: `onClick?: () => void` and `clickThreshold?: number` (default 4). `onClick` fires on pointer-up only when the pointer never traveled past the threshold — the hook owns the pointer state machine, so this is the only reliable way to tell a click from a drag-start. Use it to make the whole handle a click-to-collapse target. It never fires on a snap-close or on `pointercancel` (aborted gestures — palm rejection, system gestures — only clean up drag state). When `onClick` handles a click, the width is left untouched (not committed/persisted).
   - Plannotator's own apps now wire these into a new handle UX (no hover track, cursor tooltip, single-click collapse). The package defaults are unchanged — pass nothing and 0.25.0 behavior is exactly preserved.
   - `packages/ui/README.md` § "Resize-handle seams" documents the same from the host's perspective.
2. **File-browser filtering** (`FileBrowser`, reached via `useFileBrowser`). A built-in filter row above the tree: whitespace-separated tokens AND-match case-insensitively against each file's name (with and without extension) and path (backslashes normalized); folders match on their own name too. While filtering, folders are force-expanded (and non-interactive) and directory collapse state is ignored; Escape clears the query, then closes the input. No new props — consumers get it for free. Behavior pinned by `components/sidebar/FileBrowser.test.ts`.

---

## Wiki-link seams (0.27.0)

Consumer-enablement round for wiki-links (Workspaces' `[[doc_01XYZ|label]]` links over opaque doc ids). Three additive seams plus a housekeeping fix; every default reproduces 0.26.0 behavior.

1. **`MarkdownEditor` `extensions` passthrough.** The shim (`components/MarkdownEditor`) now declares `extensions?: readonly Extension[]` (`Extension` from `@codemirror/state`) and forwards it through `@plannotator/markdown-editor` into the CM6 engine, appended after the built-ins. This is the seam for `wikiLinks(config)`, `y-codemirror.next` collab bindings, custom keymaps (wrap in `Prec.high` to beat built-ins), etc.

   > **⚠️ Captured ONCE per `documentId` — not reactive.** The engine reads the array a single time, when it mounts the document. Swapping in a different array later is **silently ignored** until the next remount (a `documentId` change). Pass a stable reference (module constant or `useMemo` keyed on `documentId`), and never encode changing data in the array itself — extension config callbacks may close over live state (refs/getters); that is the supported way to feed dynamic data into a mounted editor.

   Build extensions against **your own** `@codemirror/*` install: both editor packages declare `@codemirror/state` as a peer, so there is one shared copy — a second copy breaks the editor. Seam pinned end-to-end by `components/MarkdownEditor.extensions.test.tsx` (a facet-based probe mounted through the shim reaches the engine DOM).

2. **`wikiLinks` re-exported through the ui surface.** Hosts must not import `@plannotator/atomic-editor` (outside the import allowlist); `@plannotator/ui` is the single contract. `components/MarkdownEditor` re-exports `wikiLinks` and its types — `WikiLinksConfig`, `WikiLinkSuggestion`, `WikiLinkResolvedTarget`, `WikiLinkStatus`. Usage: build `wikiLinks(config)` and pass it via the `extensions` prop. The config callbacks (`suggest`, `resolve`, `onOpen`) may close over live state — see the capture-once caveat above. Engine 0.7.0's `preferResolvedLabel?: boolean` flag (labeled `[[target|label]]` links opt into showing the resolved title instead of the stored label) is part of the re-exported `WikiLinksConfig`.

3. **`InlineMarkdown` `resolveLinkedDoc`.** Synchronous host resolution of wiki-links in the *viewer*:

   ```ts
   resolveLinkedDoc?: (target: string) => { label?: string; status?: 'active' | 'deleted' } | null;
   ```

   - Callback absent, or returning `null` → exactly the previous rendering (stored label, live link).
   - `label` → displayed instead of the stored label; the stored label is the fallback, the raw target the last resort.
   - `status: 'deleted'` → a muted, struck-through **non-link** span titled "Document deleted" — no anchor, no pointer, no link icon, and `onOpenLinkedDoc` is not wired — even when `onOpenLinkedDoc` is passed.
   - The callback receives the **raw stored target** (`doc_01XYZ`), *before* the `.md`-appending path normalization; `onOpenLinkedDoc` keeps receiving the normalized path (`doc_01XYZ.md`) for non-deleted links, unchanged.
   - **Sync-only by design** — back it with an in-memory cache you keep hydrated. There is deliberately no async variant, no loading state, no phantom-doc creation, no backlink machinery.

   Behavior pinned by `components/InlineMarkdown.resolveLinkedDoc.test.tsx`, including `null` → byte-identical `innerHTML`.

4. **H-ask-1 retired.** The two one-line TS6133 fixes Workspaces carried against `components/html-viewer` (unused `React` default import in `HtmlViewer.tsx`; unused `annotations` destructured binding in `useHtmlAnnotation.ts`) are applied at source. The shipped html-viewer files pass `tsc` under the strict-consumer flags (`--noUnusedLocals` included) — **delete your patch on adoption.**

**Dependency note:** 0.27.0 requires `@plannotator/markdown-editor ^0.3.2` (adds `extensions`) and `@plannotator/atomic-editor ^0.7.0` (adds `wikiLinks` + `preferResolvedLabel`).

---

## Embed media picker (0.31.0)

The package now owns the reusable two-stage `/embed` authoring flow. The host still owns its target catalog, serialized embed grammar, and upload UI/API. This is a per-editor extension seam, not a `configurePlannotatorUI()` backend seam.

1. **Single supported import.** `components/MarkdownEditor` re-exports `embedSlashItem()`, `embedPicker(config)`, `EmbedKind`, `EmbedTarget`, `EmbedPickerConfig`, `planEmbedInsert()`, and `EmbedInsertPlan`. Do not import the nested picker module, `@plannotator/atomic-editor`, or `@plannotator/core` directly from a host.

2. **Compose both stages.** Add the static item to `slashCommands()` and register the picker beside it:

   ```tsx
   import {
     MarkdownEditor,
     embedPicker,
     embedSlashItem,
     slashCommands,
   } from "@plannotator/ui/components/MarkdownEditor";

   const editorExtensions = [
     slashCommands({ items: [embedSlashItem()] }),
     embedPicker({
       getTargets: () => currentTargets,
       buildInsertLine: (target) => buildHostEmbedLine(target),
       uploadTarget: async (kind) => uploadHostTarget(kind),
       getNotice: (docBody) => currentEmbedNotice(docBody),
     }),
   ];

   <MarkdownEditor extensions={editorExtensions} {...editorProps} />;
   ```

   The static item rewrites `/query` to `/embed ` and reopens completion. The picker then performs case-insensitive substring matching over target titles and paths. It deliberately returns `filter: false` so multi-word titles remain in the session.

3. **Captured once, callbacks stay live.** The `extensions` array is still captured once per `documentId`. Keep the extension reference stable and close `getTargets`, `buildInsertLine`, `uploadTarget`, and `getNotice` over live refs or route state. Do not rebuild the array merely because target data changed.

4. **Grammar belongs to the host; splicing belongs to the package.** `buildInsertLine(target)` returns the exact line the host wants stored. `planEmbedInsert()` then normalizes that line into its own blank-line-delimited paragraph and places the caret on the following line. Host-specific path resolution, label escaping, and embed-fragment grammar stay outside the package.

   **Host labels (0.45.1).** `EmbedPickerConfig.labels?: { upload?: string; empty?: string; noMatch?: (query: string) => string }` replaces the three rows that name the target type ("Upload HTML...", "No HTML files in this workspace", "No HTML files match “<query>”") for a host that feeds the picker more than HTML files. Each absent key keeps the built-in text, so a host passing nothing (Plannotator) renders exactly the menu it always did. The "Uploading..." row and the notice row are unchanged.

5. **Upload is optional and single-flight.** When `uploadTarget` is absent, no upload row is rendered. When present, every picker state includes `Upload HTML...`. While its promise is pending, the typed `/embed` text stays visible and a reopened picker shows an inert `Uploading...` row. Resolving with a target inserts it through `buildInsertLine` and the same splice as an existing target; resolving `null` or rejecting leaves the typed command untouched. The package maps the anchor through CodeMirror transactions and silently drops the insert if the command was edited away. The host owns all failure UI.

6. **One CodeMirror dependency graph.** The picker imports `@codemirror/autocomplete`, `@codemirror/state`, and `@codemirror/view` from `@plannotator/ui`'s declared dependencies. `@plannotator/atomic-editor` declares these as peers, so a consumer must resolve one shared copy. A second live copy of `@codemirror/state` breaks extensions just as it does for `wikiLinks`.

Behavior is pinned by `components/MarkdownEditor.embedPicker.test.ts`, the supported re-export by `components/MarkdownEditor.embedPicker.reexport.test.ts`, and the pure splice planner by `../core/embed-insert.test.ts`.

---

## Lazy renderers and eager entries (0.32.0)

Four modules that used to ride every document read for a host that bundles by route now load on demand: the Mermaid runtime, the Graphviz engine, KaTeX, and the username dictionary. Plannotator's own apps register KaTeX and the dictionary eagerly in both the plan editor and the review editor, and through 0.39.0 the plan editor also registered the Mermaid runtime eagerly (the review editor never renders a Mermaid block and deliberately does not), so every surface rendered exactly as before; the single-file builds were unchanged in size and first paint and the portal entry chunk kept Mermaid as on main (the built-HTML markers and the A/B proof live in `tests/entry-assets.test.ts` and the PR that shipped this). **Since 0.40.0 the plan editor takes the lazy Mermaid path too** — see "Mermaid 12 (0.40.0)" for why and for the host contract; the paragraph below describes the slot, which is unchanged.

1. **Graphviz: no seam, nothing to do.** `GraphvizBlock` imports `@viz-js/viz` inside its render effect. It already showed the source fence until the SVG landed, so the only change for a chunking host is that the first dot fence on a page fetches the engine. A failed import is dropped from the memo and re-attempted once with a fresh `import()` after a short delay; a persistently failing chunk surfaces as the existing error panel with the source, plus a Retry button that issues another fresh attempt (a diagram syntax error shows the panel exactly as before, without Retry). Hosts that aliased the specifier to a lazy shim can delete the shim.

   **Mermaid: a runtime slot, filled eagerly by Plannotator.** `utils/mermaid` holds the slot (`getMermaidRuntime`, `setMermaidRuntime`, `getMermaidRuntimeSource`) and the one code path `MermaidBlock` uses, `loadMermaidRuntime()`: it resolves at once from a filled slot and otherwise imports `mermaid` lazily, initialized once with `MERMAID_CONFIG` (`securityLevel: 'strict'` pinned by test), with the same drop-on-rejection, one automatic re-attempt and Retry button as Graphviz. `utils/mermaid-eager` imports the runtime statically, initializes it at module evaluation (where the old module-scope `initialize` ran) and fills the slot; through 0.39.0 `packages/editor/App.tsx` imported it by policy, so Plannotator's plan surfaces kept Mermaid in their entry chunk and it could never fail separately from the app. Since 0.40.0 neither Plannotator app imports it (Mermaid 12's runtime is too large to ride every plan read; `tests/entry-assets.test.ts` now asserts the eager marker is ABSENT from both bundles). A host that wants startup registration adds `import '@plannotator/ui/utils/mermaid-eager'`; a host that omits it gets the lazy path, exactly like Plannotator.

   **Retry, honestly.** An in-page retry cannot recover a chunk whose first fetch failed: browsers record a failed module fetch in the module map for the page lifetime, so a fresh `import()` of the same URL rejects without a request, and package code cannot re-import under a new URL because Rollup minifies the chunk's export names. The retry therefore recovers failures after the fetch (engine instantiation, `initialize`) and hosts that version chunk URLs; a host that needs recovery from a failed first fetch uses versioned chunk URLs or a `vite:preloadError` reload at app level. The panel with the source is always shown, never a blank.

2. **KaTeX: a renderer slot, filled eagerly by Plannotator.** `utils/math` holds a synchronous slot (`getMathRenderer`, `setMathRenderer`, `subscribeMathRenderer`), an idempotent `loadMathRenderer()` whose default loader is `import('katex')` (JS only; stylesheet policy is unchanged, see "Math rendering"; since 0.33.0 that default lives in its own module, `utils/math-default-loader`, see the paragraph on dropping its chunk below), and `setMathRendererLoader`. `MathBlock` and inline math read the slot during render: filled, they typeset synchronously in the same render exactly as before; empty, they render the same wrapper (`math-block` / `math-inline`, `math-annotatable`, `data-math-tex`, `data-math-display`, `aria-label`, `data-block-id`) with the trimmed TeX as a text child, load the renderer from an effect, and re-render typeset when it lands. Annotation restore and block targeting key on those attributes, so a placeholder is addressable exactly like the typeset node. `throwOnError: false` and `trust: false` are applied to every renderer, including one you register.

   **This is the one place the pass-nothing law bends.** A host that renders `Viewer` and never imports the eager entry now gets lazy math: one frame of TeX text, then typeset. The one-line opt-back for the old behavior:

   ```ts
   import '@plannotator/ui/utils/math-eager';
   ```

   The seam for the lazy path: `configurePlannotatorUI({ mathRendererLoader: () => Promise.all([import('katex'), import('katex/dist/katex.min.css')]).then(([m]) => m.default) })` puts KaTeX and its CSS on one chunk; `loadMathRenderer()` can be awaited before mounting a body that carries math if you would rather gate first paint yourself.

   **Where the default `import('katex')` lives, and how to drop its chunk (0.33.0, from 0.32.0 adoption feedback).** The default loader is `utils/math-default-loader` (`loadDefaultMathRenderer`), the package's only runtime mention of `katex` outside `math-eager`; `utils/math` calls it only while no loader is registered (`loader === null`), and a registered loader is never backfilled by it, not even after the host's load rejects (pinned in `utils/math.test.ts`). So with a loader registered the default is never *requested*. One pre-existing ordering rule still applies: a default load already in flight when the host registers its loader keeps going and fills the slot when it lands (documented on `setMathRendererLoader`), so register the loader before the first math node renders, in your entry, not in an effect. It is still *emitted*: Rollup decides chunks statically and cannot see a runtime registration, so a host build that registers a loader still carries a `katex-*.js` chunk with an `import()` site pointing at it from the package. Measured on a two-entry Vite 6 consumer of this checkout (one entry registering a loader that is not KaTeX, one registering nothing): both builds emit one 484 KB chunk carrying the KaTeX body. A host that wants that chunk gone aliases the default module at a stub, which is why it is its own module:

   ```ts
   // vite.config.ts of a host that registers mathRendererLoader
   resolve: { alias: [{ find: /^(\.\/|@plannotator\/ui\/utils\/)math-default-loader$/, replacement: '/src/no-default-math.ts' }] }
   // src/no-default-math.ts
   export function loadDefaultMathRenderer(): Promise<never> { return Promise.reject(new Error('default math loader aliased out')); }
   ```

   With the alias the same consumer build emits zero chunks carrying the KaTeX body out of the package and the entry's only `import()` in that area is the host's own loader chunk. Do not alias without registering a loader: math would then render as TeX text forever. Plannotator's entries import `math-eager`, so the slot is filled before the first render and this branch is never reached there; the single-file builds inline the default through `inlineDynamicImports` as before (`tests/entry-assets.test.ts` pins the split: `utils/math` has no `import('katex')` site, `utils/math-default-loader` has the only one).

   **Mermaid's own KaTeX, and the last shared chunk (0.34.0, from 0.33.0 adoption feedback).** The alias above is not the whole story once a page can render a Mermaid diagram. The Mermaid runtime (11.15.0 when this was written; 12.0.0 since 0.40.0, same import) typesets `$$...$$` labels through its own `import("katex")`, inside `renderKatexUnsanitized`, and it offers nothing to turn that off: `legacyMathML` / `forceLegacyMathML` only choose the output mode, the guard around the import is the `@mermaid-js/tiny` build marker, and there is no hook to hand it a renderer. The import only *runs* for a label that matches Mermaid's `$$` test, but it is *emitted* regardless, so a host that registered a loader and aliased the default still built a `katex-*.js` chunk, and because that chunk then had two dynamic importers (the host's loader module and the Mermaid runtime) Rollup kept it separate from the host's loader chunk: a math document fetched two files, the 57-byte loader chunk plus the shared 261 KB KaTeX chunk. Measured on the scratch Vite 6 consumer of this checkout (loader registered, default aliased, a document with inline math, a display block and a flowchart with a `$$` label): one chunk carried the KaTeX body before, `katex-*.js`, imported by `mermaid.core-*.js` and by the host's loader chunk; 367 JS chunks in all.

   The fix is a bundler-facing redirect to a package module, `utils/mermaid-math-slot`, whose default export has the one method Mermaid calls (`renderToString`) and delegates to whatever fills the math slot, with Mermaid's own options (`throwOnError: true`, `displayMode: true`, the MathML `output` mode) passed through untouched, so a KaTeX renderer produces exactly the markup Mermaid produced from its direct import. Redirect the `katex` specifier for importers inside the `mermaid` package ONLY; a plain `resolve.alias` on `katex` would also rewrite your own loader's import and break math everywhere:

   ```ts
   // vite.config.ts of a host that registers mathRendererLoader (beside the math-default-loader alias)
   import { fileURLToPath } from 'node:url';
   const configFile = fileURLToPath(import.meta.url);
   const mermaidKatexToSlot: Plugin = {
     name: 'mermaid-katex-to-plannotator-slot',
     enforce: 'pre',
     resolveId(source, importer) {
       if (source !== 'katex' || !importer || !/[\\/]node_modules[\\/]mermaid[\\/]/.test(importer)) return null;
       return this.resolve('@plannotator/ui/utils/mermaid-math-slot', configFile, { skipSelf: true });
     },
   };
   // plugins: [mermaidKatexToSlot, react(), ...]
   ```

   Two details of that snippet are layout-proofing. The importer test is `node_modules/mermaid/` anywhere in the path, not a pattern for one install layout: a hoisted install puts the runtime at `node_modules/mermaid/`, Bun's isolated layout at `node_modules/.bun/mermaid@12.0.0/node_modules/mermaid/`, and pnpm's at `node_modules/.pnpm/mermaid@12.0.0/node_modules/mermaid/`; every one of them ends in that segment, and the trailing separator keeps `mermaid-something` packages out. The slot module is resolved from the host's own config file (`configFile`), not from the Mermaid importer: resolving from the importer walks up from Mermaid's location, which finds `@plannotator/ui` on hoisted and Bun-isolated installs but not under pnpm's strict `node_modules`, where the package is only visible from the host root. Resolving from the config file is the same lookup the host's own imports use; passing an absolute path to the file (`path.resolve(...)` of the installed `utils/mermaid-math-slot.ts`) works too.

   With the redirect the same consumer build emits one chunk carrying the KaTeX body, the host's own loader chunk (`host-katex-*.js`, 261 KB, reached only by the entry's `import()`), `mermaid.core-*.js` has no KaTeX import left, and the chunk count drops to 366: one KaTeX chunk, owned by the host, one file fetched. The slot must be filled by the time Mermaid asks, so `MermaidBlock` awaits `loadMathRenderer()` before rendering a diagram whose source carries a `$$` label (`hasMermaidMath`, Mermaid's own regex); on a filled slot that resolves at once, on the lazy path it runs your loader, and if that load fails the label throws a message naming the cause (`MERMAID_MATH_SLOT_EMPTY_MESSAGE`) which the block's error panel shows with the source. Do not import the module yourself; it exists to be resolved to. Plannotator does not redirect: its Mermaid keeps its direct KaTeX, inlined by the single-file builds with everything else, and the pre-render wait is a resolved promise there because `math-eager` filled the slot at startup. No test in the repo renders a real Mermaid diagram with a math label (Mermaid does not render under happy-dom), and nothing in Plannotator's own documents exercises `$$` labels; the bridge is pinned by `utils/mermaid-math-slot.test.ts` (delegation with Mermaid's exact options, KaTeX parity, the empty-slot error, the label regex) and the pre-render warm by the "Mermaid math labels warm the math slot" cases in `components/DiagramBlock.lazyRetry.test.tsx`.

   **`resetMathRenderer()` keeps the loader (0.34.0).** Through 0.33.0 the reset hook also nulled the registered loader, so a host test harness that reset the slot between cases silently fell back to the package default `import('katex')` on the next render. Reset now empties the renderer and its source, forgets a load in flight (its late result no longer fills the slot; the next `loadMathRenderer()` invokes the registered loader afresh) and leaves the loader registered. `setMathRendererLoader(null)` is the explicit way back to the package default, and `getMathRendererLoader()` reads the registration; `configurePlannotatorUI` cannot unregister a loader (a `null` or absent `mathRendererLoader` is a no-op there), so only a direct `setMathRendererLoader(null)` does. `setMathRendererLoader` itself is unchanged: a load already in flight at registration still fills the slot, because the component that started it is waiting on that result. The other reset-style helpers were reviewed and are consistent with their names: `resetIdentityProvider` and `resetIdentityGenerator` reset exactly the thing they name (the provider, the generator), and Mermaid's `__setMermaidRuntimeLoaderForTests` is a stand-in by name. Pinned in `utils/math.test.ts`.

3. **Identity: a generator slot, filled by Plannotator from a lazy dictionary.** `utils/generateIdentity` does not import `unique-username-generator`. It holds a synchronous generator slot (`setIdentityGenerator`, `getIdentityGenerator`) with a built-in fallback that produces the same `adjective-noun-tater` shape from a 16 x 16 pool. `utils/identity-tater` registers the full dictionary as a side effect and is what Plannotator's entries import. A host with `identityProvider` never calls the generator and does not ship the word lists; delete any dictionary shim. A host that wants the full dictionary without its own provider imports `@plannotator/ui/utils/identity-tater`, or passes its own `identityGenerator` to `configurePlannotatorUI`. The slot is synchronous on purpose: `configStore` persists the first generated name to the identity cookie during the first render-time settings read, so a name that arrived later would be a visible identity change.

   The dictionary loads lazily. The word lists live in `utils/identity-dictionary`, which `utils/identity-tater` loads with a dynamic `import()`, so they are a separate chunk. When no name is stored yet, `identity-tater` waits for that chunk with a top-level `await`, so the first name still comes from the full dictionary. When a name is stored, the chunk loads at idle time. If the chunk fails to load, names come from the built-in pool and the app still renders. Three things follow for a host:
   - `utils/identity-tater` does not export `generateTaterIdentity`. It exports `loadTaterDictionary()`, which loads the chunk and registers the dictionary, and never rejects.
   - `utils/identity-tater` uses top-level `await`. A host that imports it needs a bundler target that supports it (ES2022 or later, for example esbuild `es2022` or Vite `esnext`). A CommonJS transform, such as a Jest CJS setup, cannot load it.
   - A generator registered through `configurePlannotatorUI({ identityGenerator })` is kept. The dictionary fills the slot only while it holds the built-in fallback, and does not replace a host generator.

4. **Scope, as of 0.34.0.** 0.32.0 shipped items 1 to 3 and deliberately left two things out of the design record's list: the raw-HTML bridge script as a separately served asset, and a lazy table popout. 0.33.0 ships the first (see "HTML viewer bridge as an asset" below) and, from adoption feedback, the `utils/math-default-loader` split in item 2. 0.34.0 adds the Mermaid KaTeX redirect and the `resetMathRenderer` fix in item 2, both from 0.33.0 adoption feedback. The lazy table popout is still not shipped and stays tracked in the design record for a follow-up.

Pinned by `utils/math.test.ts`, `utils/mermaid-math-slot.test.ts`, `components/MathBlock.firstPaint.test.tsx`, `utils/generateIdentity.test.ts`, `components/MermaidBlock.test.ts`, `components/DiagramBlock.lazyRetry.test.tsx`, and the eager-entry and built-HTML marker guards in `tests/entry-assets.test.ts`.

---

## HTML viewer bridge as an asset (0.33.0)

`HtmlViewer` injects a 185 KB bridge script (`BRIDGE_SCRIPT`, `components/html-viewer/bridge-script.ts`) into every srcdoc document it renders. For a host that bundles by route that literal rode in the viewer chunk and was re-parsed by the browser per document. This release adds an opt-in, `bridgeScriptUrl`, and leaves the default untouched: Plannotator passes nothing, every Plannotator surface (the annotate srcdoc path, the version diff, PR HTML artifacts, linked `.html` docs, the share portal) still inlines the string, the live-app proxy still serves the same inline bridge from its own `/__plannotator__/bridge.js` route, the Pi and OpenCode copies are built from the same code, and the single-file bundles carry the literal exactly once as before (`tests/entry-assets.test.ts` counts it; the A/B of a Plannotator HTML annotate session on a main build against this build found identical DOM, requests and console).

**What the package ships.** `prepack` now also runs `scripts/build-bridge-assets.ts`, which derives two gitignored files beside the source module, both deterministic and both verified against the module's exports by `components/html-viewer/bridgeAsset.test.ts`:

- `components/html-viewer/bridge-script.asset.js`: byte-for-byte `BRIDGE_SCRIPT`, the runnable IIFE. Export subpath `@plannotator/ui/components/html-viewer/bridge-script.asset.js`. The `.asset.js` name is deliberate: a plain `bridge-script.js` next to `bridge-script.ts` would be picked first by Vite's extension probe for the package's own `./bridge-script` imports and break every consumer build.
- `components/html-viewer/bridge-script.lite.ts`: the same `ANNOTATION_HIGHLIGHT_CSS`, `BRIDGE_PROTOCOL_VERSION` and `LIVE_BRIDGE_BOOTSTRAP` with `BRIDGE_SCRIPT = ""`. Export subpath `@plannotator/ui/components/html-viewer/bridge-script.lite`. An alias target only (below).

The TS module stays the source of truth because the Plannotator CLI and the Pi extension import its string exports under Bun.

**Host wiring (Workspaces).** Serve the asset same-origin as a hashed file through a Vite `?url` import and pass the URL to the viewer:

```ts
import bridgeScriptUrl from "@plannotator/ui/components/html-viewer/bridge-script.asset.js?url";

<HtmlViewer
  rawHtml={html}
  bridgeScriptUrl={bridgeScriptUrl}
  bridgeReadyTimeoutMs={5000}          // default; the wait for `ready` per document load
  onBridgeUnavailable={(info) => ...}  // { kind: 'timeout' | 'version-mismatch', url, ... }
  ...
/>
```

With the prop set, `buildSrcdocInjection` emits `<script src="…"></script>` in the exact position the inline `<script>` occupied (there is one injection point, `buildBridgeScriptTag` in `srcdoc.ts`, for both paths), so placement is unchanged: at the end of `<head>`, before the body, on both paths (the page's head scripts run before the bridge, its body scripts after). The URL is resolved against the PARENT document (`resolveBridgeScriptUrl(url, document.baseURI)`) before it is written into the srcdoc, never against the framed page: the injection follows any `<base href>` the page declares, so a relative URL left unresolved would let a hostile document point the viewer at an attacker-served bridge and defeat the version check. The srcdoc is rebuilt on `rawHtml`, theme and diff changes and the browser then re-fetches the asset from cache, so serve it with normal immutable-asset cache headers. An empty string counts as absent (inline). The prop is ignored in live (`src`) mode, where the proxy injects the bridge.

**CSP.** Author CSP meta tags are still removed. In the external bridge path, the viewer adds no CSP meta unless the server marked the page for `connect-src 'none'`. The opt-in self-contained policy requires the inline bridge. The srcdoc frame is an opaque origin, and a classic `<script src>` executes without CORS; no `crossorigin` attribute is set, so do not expect one. A `Content-Security-Policy` HTTP header on the host page IS inherited by the srcdoc document: a host with its own CSP must allow `script-src` for the origin the asset is served from (same-origin `'self'` in the wiring above). Note the asset form is easier under CSP than the inline form, which would need `'unsafe-inline'` or a nonce. One more header to check: an asset served with `Cross-Origin-Resource-Policy: same-origin` (common with COEP) is blocked for the opaque-origin frame; serve the bridge asset with a CORP that admits cross-origin loads (`cross-origin`) or without CORP.

**Protocol version.** `BRIDGE_PROTOCOL_VERSION` (exported from `components/html-viewer/bridge-script` and re-exported from `components/html-viewer`) is embedded in the bridge text and stamped on its `ready` message as `protocolVersion`. Note for the design record's "current state": `BRIDGE_SCRIPT` now carries its first `${}` interpolation (that constant, evaluated at module load); it remains a plain string export with no per-session values, so the CLI, Pi and the live proxy consume it exactly as before. The parent (`checkBridgeProtocolVersion`, `HtmlViewer`'s ready branch) compares it: on the inline path and in live sessions the two sides come from one bundle and always match; on the URL path a cached asset from a previous package version answers with an older stamp, or none, and the viewer logs one console warning naming both versions, shows a dismissible error banner over the top of the frame (`[data-bridge-error="version-mismatch"]`, `role="alert"`, a `[data-bridge-error-dismiss]` button; the page stays visible) and calls `onBridgeUnavailable` once. The ready is still honored (an older bridge answers every message shape it knows), so this is a loud diagnostic, not a refusal. Bump the constant whenever a bridge message shape changes in a way an older bridge or parent would misread; a bump forces a warning against any not-yet-redeployed asset, which is the point.

**Who renders the strip (`bridgeErrorDisplay`; 0.34.0, from 0.33.0 adoption feedback).** The package owns the failure strip by default: `bridgeErrorDisplay="banner"` renders the `[data-bridge-error]` element for both the mismatch and the timeout states exactly as 0.33.0 did, so Plannotator and every existing host are unchanged. A host that renders its own notice from `onBridgeUnavailable` passes `bridgeErrorDisplay="none"`: no strip and no dismiss button are rendered for either state, while `onBridgeUnavailable` fires exactly as before and a version mismatch still logs its one console warning. Through 0.33.0 the strip could not be suppressed, so such a host showed two banners. The prop is meaningless on the inline path, which never shows a strip. Pinned by the two `bridgeErrorDisplay` cases in `components/html-viewer/HtmlViewer.bridgeAsset.test.tsx`.

**Ready timeout.** On the URL path only, `bridgeReadyTimeoutMs` (default 5000) is armed once per document load (URL or srcdoc change), read through a ref, so changing the prop after the bridge is ready never re-arms it; with no `ready` in time the surface shows `[data-bridge-error="timeout"]` naming the URL and the wait (not dismissible: the surface is dead), and `onBridgeUnavailable({ kind: 'timeout', url, timeoutMs })` fires. A late `ready` clears it. The inline path arms no timer and can never show a banner.

**Dropping the literal from the host chunk (optional).** The URL path alone leaves the inline string in the chunk unused, because `srcdoc.ts` imports it statically (the default must stay synchronous). To remove it, alias the package's `./bridge-script` resolution to the generated lite module in your bundler; with Vite:

```ts
resolve: {
  alias: [{
    find: /^\.\/bridge-script$/,
    replacement: "@plannotator/ui/components/html-viewer/bridge-script.lite",
  }],
}
```

The `find` is anchored on purpose (0.34.0; 0.33.0 documented `/\/bridge-script$/`). Every import of the module inside the package is the relative sibling form, `./bridge-script` (`srcdoc.ts`, `useHtmlAnnotation.ts`, `index.ts`), so `/^\.\/bridge-script$/` matches exactly those. The unanchored form matched any specifier ENDING in `/bridge-script`, which is also the shape of another package's entry point (`some-dependency/bridge-script`) or of a deeper import in your own tree (`../vendor/bridge-script`), and would have silently swapped those for the lite module too. If your own source has a sibling module named `bridge-script`, add an importer check (a `customResolver` on the alias entry, or a `resolveId` plugin that tests `importer` for `@plannotator/ui/components/html-viewer/`) rather than widening the pattern.

Under that alias an `HtmlViewer` rendered WITHOUT `bridgeScriptUrl` throws at render (`buildBridgeScriptTag` refuses to emit an empty inline script), so the misconfiguration cannot ship as a silently dead surface. Measured on the proof harness (PR #1398's description): the viewer chunk shrinks by the size of the literal, 557 kB to 371 kB (168 kB to 118 kB gzip).

**Live app annotation is unaffected.** `packages/shared/live-proxy-bridge-inline.test.ts` pins at source level that both proxy transports and both runtimes' composers still ship the inline bridge from the proxy route and never reference `bridgeScriptUrl` or the generated files.

Pinned by `components/html-viewer/bridgeAsset.test.ts` (generator bytes, manifest wiring, the single injection point, no CSP meta, the real bridge's stamped ready), `components/html-viewer/HtmlViewer.bridgeAsset.test.tsx` (URL srcdoc, stale-asset warning and banner, timeout and late ready, inline path unchanged), `packages/shared/live-proxy-bridge-inline.test.ts` and the bridge marker count in `tests/entry-assets.test.ts`.

---

## Frozen markdown diff (0.28.0)

One additive component for the Workspaces versions/approvals surface: `components/MarkdownDiff`, a theme-bridging shim over `@plannotator/markdown-editor@0.4.0`'s `MarkdownDiff` — a **frozen two-revision markdown comparison**. The newer revision renders as the real document (uncollapsed, full length); deletions are projected struck-through at their original positions; changed spans get character/word emphasis; a toolbar shows the change count with prev/next navigation; a clickable, keyboard-accessible overview rail and a changed-line gutter complete the review chrome. Every 0.27.0 surface is unchanged.

1. **Same shim pattern as `MarkdownEditor`.** Import from `@plannotator/ui/components/MarkdownDiff` — never `AtomicDiffEditor` or `@plannotator/atomic-editor` directly (outside the import allowlist). The shim resolves the color mode from `ThemeProvider` (hosts without the provider pass `mode` directly), imports the same `@plannotator/markdown-editor/themes/plannotator.css` theme the editor shim imports, and maps `gridEnabled` to the identical design-system card chrome — so toggling editor ↔ diff over the same document doesn't jump.

2. **The byte contract lives on the handle.** `editorHandleRef` receives a `MarkdownDiffHandle`: `getMarkdown()` returns the exact `modifiedMarkdown` supplied and `getOriginalMarkdown()` the exact `originalMarkdown` — **byte-identical, including CRLF and trailing whitespace** (the handle returns the caller's strings, not a CM6 read-back). Navigation rides the same handle: `getChangeCount()`, `goToNextChange()`, `goToPreviousChange()`, plus `getContentDOM()` for host-level inspection.

3. **Frozen means frozen.** The surface is never editable: document-changing transactions are rejected at both the state and view dispatch boundaries, and the content DOM is `contenteditable="false"`. Rendered links still work (`onLinkClick`).

4. **`extensions` composes like the editor's.** Same seam, same calling convention: build `wikiLinks(config)` (still re-exported from `components/MarkdownEditor`) and pass it through `extensions` — wiki-links render inside the frozen view. Captured ONCE per mounted comparison (keyed on `documentId` + both document strings): pass a stable array, feed changing data through callbacks that close over live state, and build against your own `@codemirror/*` copies (one shared `@codemirror/state`, as ever).

Seam pinned end-to-end by `components/MarkdownDiff.reexport.test.tsx` (public surface + types) and `components/MarkdownDiff.frozen.test.tsx` (byte preservation incl. CRLF/trailing-space fixtures, `contenteditable="false"`, change navigation, wiki-link composition through the shim, theme/host-class forwarding).

**Dependency note:** 0.28.0 requires `@plannotator/markdown-editor ^0.4.0` (adds `MarkdownDiff`) and `@plannotator/atomic-editor ^0.8.0` (adds the frozen diff engine; new required peer `@codemirror/merge`, which `@plannotator/ui` now declares — single-copy discipline unchanged).

---

## Raw-HTML annotation viewer + syntax-highlighting migration (0.29.0)

0.29.0 blesses the rebuilt raw-HTML annotation viewer as supported host surface and carries one **breaking** migration inherited from the diff-pane highlighter unification. Read both parts before upgrading from 0.28.0.

### BREAKING: `.hljs` is gone — style code via `pn-code`

highlight.js was removed from the package; the single highlighter is now Shiki via `@pierre/diffs` (new dependency, pinned `1.3.2`). Consumer impact:

1. **Any host CSS targeting `.hljs` or `.hljs-*` token classes is inert.** Fenced code blocks now carry `pn-code font-mono language-{lang}` — import `CODE_BLOCK_CLASS` from `utils/codeHighlight` instead of hardcoding class strings.
2. **Per-theme token CSS is the wrong layer now.** Fences resolve a real Shiki theme from the active palette (`utils/syntaxTheme`, `hooks/useFenceTheme`); to change code colors, map the palette to a different Shiki theme — don't write token-class CSS.
3. **New supported utils:** `utils/codeHighlight` (`applyHighlight`, `highlightToHtml`, `codeBlockClassName`, `onCodeHighlightSwap`), `utils/codeBlockMark` (annotation marks that survive highlight swaps), `utils/syntaxTheme`. All pure/browser-safe.
4. **Language-less fences render as plain text — there is no auto-detection anywhere.** Don't reintroduce it host-side; it breaks the byte-identity contract the annotation layer depends on.
5. **Remove any bundler alias on `highlight.js`.** A host that aliased `highlight.js/lib/common` (or any hljs path) while consuming ≤0.28.0 will now **fail at config load** — the module no longer exists in the dependency tree. Delete the alias along with the `.hljs` CSS. (Reported by the first 0.29.0 adopter.)
6. **Known cosmetic install warning:** `@pierre/diffs@1.3.2` → `@pierre/theming@1.0.0` declares a peer of `@pierre/theme@^1.1.0` while `2.0.0` resolves. Upstream ranges we don't control; harmless, appears in every consumer's install output.

### Blessed: `components/html-viewer` (`HtmlViewer`)

The overlay-projection annotation viewer for raw HTML (placed comment markers, pinpoint element anchors, shift-click multi-target, drag selection) is now on the supported allowlist, same standing as `components/Viewer`. The full architecture handoff (anchor model, reconcile loop, message protocol, test map) is a separate document — ask the maintainer for `HANDOFF_HTML_ANNOTATION_v0.26.8.md`. The contract summary:

1. **The contract is props + the validated message protocol — not `configurePlannotatorUI`.** `HtmlViewer` is driven by its props (`rawHtml`, `annotations`, `onAddAnnotation`, `onSelectAnnotation`, `selectedAnnotationId`, `mode`, `inputMethod`, `readOnly`, …) and adapts the sandboxed iframe's validated bridge messages to the same annotation controls the markdown `Viewer` uses. The `configure()` seams still govern what surrounds it (storage, drafts, images, AI), but nothing about the viewer itself routes through `configure()`. Integrate on props; that is the path we maintain.
2. **Numbering derives from the `annotations` prop — drive the prop.** Marker numbers are computed from the prop's array order (matching `exportAnnotations` numbering, globals occupying slots) and synced to the iframe on every prop change. Mounting with an empty prop and driving the viewer imperatively is NOT supported and will leave bubbles unnumbered; the imperative handle (`applySharedAnnotations`, `removeHighlight`, `clearAllHighlights`) exists for repaint scenarios on top of a prop-driven mount, not as a substitute for it. If your host architecture truly cannot supply the prop, ask for a numbering seam rather than working around it.
3. **`readOnly` is view-only, not blank.** With `readOnly`, committed annotations still restore, markers still paint with correct numbers, and clicking a marker still fires `onSelectAnnotation`; every authoring entry point (composer, toolbar, quick label, vim) is disabled. Pinned by the "readOnly view-only contract" tests in `components/html-viewer/htmlPinpointProtocol.test.tsx`.
4. **Security envelope: opaque-origin `srcdoc` sandbox only.** The iframe is `sandbox="allow-scripts allow-modals"` (no `allow-same-origin`; `allow-modals` lets alert/confirm/prompt open, #2063) and both sides authenticate messages by source identity with `targetOrigin: "*"`. That pattern is safe **only** because a `srcdoc` sandbox has an opaque origin. If a host serves annotated content from a real origin (a proxy, a hosted iframe), it must add strict `targetOrigin` and origin checks — do not reuse the `"*"` pattern there.
5. **Multi-target cap is 16 on our side.** `htmlAdditionalTargets` accepts up to 16 additional anchors per comment; a host enforcing a smaller product cap (e.g. 7) should cap at composer level before submit — the stored schema is unchanged either way. As with every anchor field, persist `htmlAnchor`/`htmlAdditionalTargets` as opaque JSON and round-trip them unchanged (see "The annotation anchor schema").

### `@plannotator/core` 0.23.0

Additive only, but required: `@plannotator/ui` 0.29.0 imports the new `@plannotator/core/annotatable` subpath (absent from published core 0.22.0), so core 0.23.0 must be installed/published first. Also picks up additive exports in `agent-jobs`, `config-types`, `favicon`, `feedback-templates`, and an external-annotation PATCH-merge fix (tool-submitted `source` markers are no longer clearable via PATCH).

---

## Unanchored-annotation reporting + readOnly footer fix (0.30.0)

Two consumer-driven changes: the `onUnanchoredChange` callback (the accepted ask from the 0.29.0 adoption) and a behavior fix to `AnnotationPanel`'s readOnly mode.

### `HtmlViewer` `onUnanchoredChange?: (ids: string[]) => void`

Fail-closed anchors hide markers rather than guess, which previously meant an annotation whose content vanished from the page disappeared silently. The viewer now reports it:

1. **The callback receives the complete current set** of annotation ids with no live representation on the page — every target dead (element disconnected AND text unfindable), or the restore never resolved anything. It fires only when the set changes, including back to `[]` on recovery. An id being merely offscreen, clipped, or style-hidden is NOT unanchored: its content exists, so no report.
2. **It fires in readOnly mode too** — view-only surfaces are exactly where silently missing markers go unnoticed.
3. **Bounded like every bridge message:** at most 512 ids of at most 256 chars; an out-of-contract report is rejected whole at the parent trust boundary.
4. **Timing:** reports ride the overlay reconcile (rAF-coalesced), so expect them shortly after load, after page mutations, and after your own `annotations` prop changes — not synchronously with them.

Pinned by "unanchored ids are reported on change" in `components/html-viewer/srcdoc.test.ts` (bridge behavior) and the "unanchored report" suite in `components/html-viewer/htmlPinpointProtocol.test.tsx` (trust boundary + readOnly delivery).

### `AnnotationPanel` readOnly no longer suppresses the host footer slot

**Behavior change.** Through 0.29.1, `readOnly` dropped the `renderCardFooter` slot entirely, which threw away host READ affordances (a replies list, a copy link) along with mutations — view-only panels lost their replies. As of 0.30.0 the footer slot always renders; `readOnly` hides only the built-in mutation affordances (delete/edit, direct-edit discard). **The host gates its own footer contents:** if you render mutation UI in the footer, gate it on your own view-only state. A host that relied on the automatic suppression must add that gate when upgrading.

---

## HTML annotation parity seams (0.32.0)

Nine additive seams so a host can run the raw-HTML annotation surface with the same experience Plannotator ships, without app-local code around `HtmlViewer`. Every default reproduces 0.31.0 behavior; Plannotator's own app passes the same defaults and renders the same DOM (proven by a real-browser A/B of the header, the overlay markers and the annotations panel on a main build versus this build).

1. **`projectHostThreads(threads, { openOnly?, documentLevel?, maxTargets? })`** and **`buildPersistedHtmlAnchor(source, { maxBytes = 16384, maxTargets = 16 })`** are exported from `components/html-viewer` (pure, from `@plannotator/core/html-anchor`). The first projects a host's stored rows (`{ id, originalText, htmlAnchor?, htmlAdditionalTargets?, state?, text?, author?, createdA?, images? }`) onto the `annotations` prop **in the host's order, which is the marker numbering**; an element anchor without quoted text stays a page `COMMENT`, anchors validate fail-closed, and `maxTargets` caps additional targets on read (default: the viewer's 16). A row with nothing restorable (no quote, no element anchor) projects by `documentLevel`: **`'global'` (the default, Plannotator's model)** makes it a `GLOBAL_COMMENT`, a document-level comment the panel renders without a quote line and the unanchored report never names; **`'unanchored'`** keeps it a page `COMMENT` with an empty quote and no anchor, which the unanchored report names (the panel shows an empty quote line), for hosts that treat such rows as comments that lost their place. The second trims a composed comment's anchor for persistence: product cap first, then a byte budget that truncates the quote down to its 400-char floor before shedding targets from the end, with `droppedTargets` (the total), `capDroppedTargets` and `sizeDroppedTargets` reported (a size drop must never be announced as the product cap). Kept targets serialize with keys in `text, label, anchor` order, the reference host's wire order, so stored anchors and fingerprints over them are stable on adoption. An input already in that order and within every bound round-trips byte-identical. **`projectHostThreads` is HTML-only.** The projection carries exactly what the raw-HTML surface reads (`originalText`, `htmlAnchor`, `htmlAdditionalTargets`, the type, the presentational fields) and pins `blockId` to `""`, `startOffset` / `endOffset` to `0`, with no `startMeta` / `endMeta`. On the markdown `Viewer` a projected `COMMENT` with quoted text still re-anchors: `hooks/useAnnotationHighlighter` requires `blockId` only on the math path and for a metas restore, and with no metas it falls to `findTextInDOM(originalText)`, a whole-container text search never scoped by block. What such a row loses with `blockId` `""` and offsets `0`: export ordering (`exportAnnotations` sorts by block index, which is `-1` for every such row, so they all sort first and tie), the "lines N-M" location label (`null` without a block), disambiguation when the same text appears more than once (first match wins), and the no-flash meta restore. A host that needs any of those carries `blockId`, the offsets and the web-highlighter metas in its own projection; a markdown-aware projection is more than a metas passthrough (the block id and offsets are the anchor) and is deliberately not attempted here.

2. **`onUnanchoredChange` is complete over the `annotations` prop and keyed to the bridge's restore.** On every bridge `ready` (a fresh document, a srcdoc reload) the viewer posts its restore batch and then asks the bridge for one complete report (`report-unanchored`); the bridge answers after its next complete overlay pass **even when the set is unchanged, the empty set included**, and that answer is the first delivery for that document. Nothing is delivered before it, per document and per reload generation: a prop-side change that lands before the bridge's first post-restore report is folded into that report, not delivered on its own, so a host must not wait on a prop-side set arriving before the restore (a "no callback yet" state until then is the contract, not a missed event). Later bridge reports deliver as they arrive; a prop-side change delivers only when the union actually changes. The union adds what the bridge cannot see: page rows with no quoted text and no element anchor are reported without being posted (a `GLOBAL_COMMENT` is not, by design), and an id the viewer minted for a locally created comment that the host swapped out of `annotations` for its own id is dropped. What this replaces on the host side: the `mark-applied` bookkeeping that fed an unanchored set (failed verdicts, textless rows, the swapped-out local id). It does not replace `mark-applied` for the local-to-server mark swap itself: the package still does not parse that message, and a host that wants the no-flash swap keeps removing its local mark with `removeHighlight` on its own refetch (a host content with one frame of no mark removes it on the prop change instead).

3. **`hooks/useHtmlRefresh({ enabled?, documentKey?, fetchSnapshot, onSnapshot, onUnanchored?, onResult? })`** returns `{ canRefresh, isRefreshing, reloadGeneration, refresh, reportAnnotationRestore }`. `fetchSnapshot(documentKey)` resolves `{ status: 'ok', rawHtml } | { status: 'missing' } | { status: 'unavailable' }`; a rejection counts as `unavailable`. Key the viewer on `reloadGeneration` and wire its `onUnanchoredChange` to `reportAnnotationRestore`. The hook owns the guards: a fetch superseded by a newer refresh or by a `documentKey` change never applies, and the restore acknowledgement fires once per reload generation with the viewer's first report for the remounted document, which by item 2 is the bridge's post-restore set, the empty set included, so a host clears its chip when a previous orphan re-anchors. Notifications are the host's, through `onResult`.

4. **`components/HtmlSurfaceControls({ armed, onToggleArmed?, toolsHidden?, onToggleTools?, canRefresh?, onRefresh?, isRefreshing?, compact?, labels? })`**: the eye, the refresh and the pen with the exact markup, data attributes (`data-html-tools-toggle`, `data-html-refresh`, `data-html-annotate-toggle`), `aria-pressed` on the pen and the eye, `aria-disabled` on an in-flight refresh (focus is kept), and the pen's pixel-stable border. Descriptions ride the package's `Tooltip` (hover AND focus-visible) instead of a native `title`, with the control's shortcut under it as keycaps; `shortcuts` (`{ annotate?, tools?, refresh? }`, normalized bindings, `null` for none) overrides them and defaults to the `html-annotate` scope. Each control renders only when its handler is passed; `compact` renders nothing. `labels` overrides any string per key (`annotateTitle`, `interactTitle`, `annotateLabel`, `interactLabel`, `hideTools`, `showTools`, `refresh`, `refreshing`, `refreshTitle`, `refreshingTitle`); the defaults are Plannotator's pen and eye strings, the refresh default is the neutral "Refresh document", and no pen `aria-label` is emitted unless a label is passed. Pin the armed state to `annotateModeActive` and pass `onAnnotateModeExit` / `onAnnotateModeToggle` / `onToolsToggle` to the viewer so Esc, Mod+Shift+A and Mod+Shift+X work with focus inside the frame.

5. **`AnnotationPanel` `unanchoredIds?: ReadonlySet<string>`** renders a small "Unanchored" chip (`data-annotation-unanchored`) on matching cards. Absent, the DOM is unchanged (pinned by comparing the markup against an explicit empty set).

6. **`HtmlViewer` `scrollBehavior?: 'smooth' | 'auto'`** rides `scroll-to { id, behavior? }` so a host can carry its `prefers-reduced-motion` across the iframe boundary. Absent means smooth, as before; anything else fails closed to smooth.
   **`HtmlViewer` `scrollClear?: () => HtmlScrollClear | null`** rides the same message as `clear: { left, top, bottom }` (frame pixels of a host panel over the frame's right side): a mark under it scrolls just below it where the page can scroll; absent, null or malformed, it is centred as before.

7. **`HtmlViewer` `maxAdditionalTargets?: number`** (0..16, default 16) is the host's product cap on shift-click targets per comment: enforced at the parent trust boundary, on submit and on restore, and carried on `arm-multi-select { key, max }` so the bridge's toggle stops at the same number for that draft (reset with the arm on every draft; a value above 16 never raises the package cap). Absent leaves the arm message unchanged. A host that adopts the package's 16 needs neither this prop nor a message-counting listener. Consequence for a host that passes a smaller cap: because it is enforced upstream at every step (the bridge stops the toggle, the parent boundary trims on submit and on restore, `projectHostThreads` `maxTargets` trims on read), a composed comment never reaches host code with more targets than the cap, so the host's own cap-dropped handling (`capDroppedTargets` from `buildPersistedHtmlAnchor`, or a counting listener) is unreachable in normal operation. Keep it only as a backstop for rows written by an older host build or another writer; the byte-budget drop (`sizeDroppedTargets`) is a different path and remains reachable.

8. **`ExternalAnnotationTransport.subscribe` may emit `snapshot` from a host push.** `useExternalAnnotations` falls back to 500 ms version-gated polling only when the stream errors before its first event. A transport whose `subscribe` delivers a `{ type: 'snapshot', annotations, version }` event whenever the host's realtime layer signals a change (a Durable Object poke, a socket message) keeps the hook on the push path and the fallback poll is never entered. No package change; this is the sanctioned shape.

9. **Blessed imports:** `shortcuts` (`useHtmlAnnotateShortcuts` and the scope registry) and `utils/inputMethod` join the supported table above. Both are fetch-free and `/api`-free (verified by grep over the modules and everything they import); `utils/inputMethod` persists through the `storageBackend` seam.

Behavior is pinned by `../core/html-anchor.test.ts`, `components/html-viewer/unanchored.test.ts` and the "unanchored report" suite in `components/html-viewer/htmlPinpointProtocol.test.tsx`, `hooks/useHtmlRefresh.test.tsx`, `components/HtmlSurfaceControls.test.tsx`, `components/AnnotationPanel.unanchored.test.tsx`, and the cap and scroll-to cases in `components/html-viewer/srcdoc.test.ts` and `htmlPinpointProtocol.test.tsx`.

### `@plannotator/core` 0.25.0

Additive only, but required: `@plannotator/ui` 0.32.0 imports the new `@plannotator/core/html-anchor` subpath (`projectHostThreads`, `buildPersistedHtmlAnchor`), absent from published core 0.24.0, so core 0.25.0 must be installed/published first. Also carries the regenerated `guide-viewer-manifest` that pins the guides.show stylesheet with the `HtmlSurfaceControls` rules (see "Publishing & versioning").

0.32.0 also ships the WebMCP provider engine (`@plannotator/ui/webmcp`, the `webmcp` seam on `configurePlannotatorUI`, and the additive `Annotation.inReplyTo` field); see README.md "WebMCP provider".

---

## Theme-aware Mermaid diagrams (0.40.0)

Mermaid diagrams used to render from one static config in every palette and both modes: `MERMAID_CONFIG` pinned Mermaid's `dark` base theme plus a slate `themeVariables` palette, so a diagram was blue-on-slate under GitHub Light and Catppuccin alike. Diagrams now follow the active colour theme and mode the way code fences already do (`resolveFenceTheme` / `useFenceTheme`), through ONE dynamic mapping rather than per-palette themes.

**How it works.** `utils/mermaidTheme` has three layers. `readThemeTokens(el?)` reads the theme custom properties off the document element (`--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`, `--border`, `--muted`, `--muted-foreground`, `--primary`, `--primary-foreground`, `--secondary`, `--accent`, `--destructive`, `--success`, `--warning`, `--font-sans`) via `getComputedStyle`, resolving anything the pure parser cannot read as written (`color-mix()`, a `var()` chain) through a throwaway probe element, and returns `undefined` when neither `--background` nor `--foreground` resolves. `buildMermaidThemeVariables(tokens, mode)` is pure: it parses the tokens (hex, `rgb()`, `hsl()`, `oklch()`, `oklab()`, `lab()`, `lch()`, `color()`; alpha composited over the background, output always opaque hex because Mermaid's colour library does not read `oklch()`), fills any missing optional token from the two required ones, and returns `{ theme, themeVariables }` — base theme `dark` when the resolved mode is dark, `default` when light, with a complete override for every documented family: general, flowchart, sequence (`actor*`, `signal*`, `note*`, `activation*`, `labelBox*`, `sequenceNumberColor`), state, class, ER (`attributeBackgroundColor*`, `rowOdd/Even`), requirement, gitGraph (`git0..7`, `gitInv*`, `gitBranchLabel*`, `commitLabel*`, `tagLabel*`), gantt, pie (`pie1..12`, `pieOpacity: 1`), the `cScale*` scale behind mindmap/timeline, journey (`fillType0..7`), quadrant, venn, architecture, C4, plus the nested `xyChart`, `packet`, `radar`, `wardley`, `cynefin` objects. `applyMermaidTheme(mermaid, key, root?)` is the runtime step `MermaidBlock` runs before every render: `mermaid.initialize` is global, so it runs only when the `(palette, mode)` key (`mermaidThemeKey(colorTheme, mode)`, from `useTheme()`) or the runtime object changed since the last apply; a key change also re-runs the block's render effect, which is what re-themes an already rendered diagram (the fence re-highlight pattern).

**Token → variable mapping** (the canvas is `muted` at 30% over `card`, matching the block container's `bg-muted/30`; the same mix over `background` is also checked as a surface, since the container can sit on either): `background`/`labelBackground`/`edgeLabelBackground`/`commitLabelBackground`/`relationLabelBackground`/`altSectionBkgColor` ← canvas; node/actor/state/entity/requirement/person fills (`primaryColor`, `mainBkg`, `nodeBkg`, `actorBkg`, `stateBkg`, `requirementBackground`, `tagLabelBackground`, `attributeBackgroundColorOdd`, `rowOdd`) ← `card`; their text (`primaryTextColor`, `nodeTextColor`, `actorTextColor`, `stateLabelColor`, `classText`, `requirementTextColor`, `tagLabelColor`) ← `card-foreground`; borders (`primaryBorderColor`, `nodeBorder`, `border1`, `actorBorder`, `activationBorderColor`, `compositeBorder`, `taskBorderColor`, `gridColor`, `pieOuterStrokeColor`, `archGroupBorderColor`, `quadrant*BorderStrokeFill`) ← `border`; edges and arrowheads (`lineColor`, `arrowheadColor`, `defaultLinkColor`, `signalColor`, `actorLineColor`, `labelBoxBorderColor`, `transitionColor`, `relationColor`, `archEdge*`, `innerEndBackground`, `specialStateColor`) ← `muted-foreground`; page text (`textColor`, `titleColor`, `labelColor`, `signalTextColor`, `transitionLabelColor`, `commitLabelColor`, `pieTitleTextColor`, `pieLegendTextColor`, `taskTextOutsideColor`, quadrant/xyChart/wardley text) ← `foreground`; cluster/subgraph, composite state, label box, activation and gantt section fills (`clusterBkg`, `secondaryColor`, `secondBkg`, `compositeBackground`, `labelBoxBkgColor`, `activationBkgColor`, `sectionBkgColor`, `doneTaskBkgColor`) ← `muted`; `tertiaryColor` ← `popover`; notes ← `card` tinted 18% toward `warning` with a `warning` border; error fills ← `card` tinted toward `destructive`; accents (`activeTaskBorderColor`, `vertLineColor`, `quadrantPointFill`, `taskTextClickableColor`) ← `primary`; `todayLineColor`/`critBorderColor` ← `destructive`. The twelve categorical fills (`cScale0..11`, `pie1..12`, `git0..7`, `fillType0..7`, `venn1..8`, `taskBkgColor`, `activeTaskBkgColor`, `xyChart.plotColorPalette`) are seeded from the palette's own accent tokens in the order `primary`, `accent`, `success`, `warning`, `destructive`, `secondary` (greys skipped, hues closer than 18° merged) and completed with hue rotations of the first seed, all normalized to one OKLCH lightness per page polarity (0.74 on a dark page, 0.50 on a light one; chroma clamped to 0.06..0.15) so one ink — the `background` token — reads on all of them (`cScaleLabel*`, `gitBranchLabel*`, `gitInv*`, `pieSectionTextColor`). `fontFamily` ← `--font-sans` when present. `darkMode` follows the mode.

**Contrast rule.** Every text-on-fill pair the mapping produces must reach WCAG 4.5:1 and every line-on-canvas pair 3:1 (`ensureContrast`; the mapping adds 0.1 of headroom because a browser composites the container tint in its own space). Page-level text and lines are guarded against every surface they can cross rather than one: the canvas (the block's `bg-muted/30` tint over the document card, which is where Plannotator's article puts it, and over the bare page for a host that mounts the block there), node fills (`card`), cluster and composite-state fills (`muted`), popovers and ER rows — the first sweep found edges at 2.4–2.9:1 and cluster titles at 4.0:1 in 20 palettes precisely because they had been guarded against the page background alone. A pair that falls short is repaired by moving the text or line colour toward the mode's `foreground` token by the smallest OKLab step that satisfies the ratio (hue is kept where possible); when `foreground` cannot reach the ratio on that fill, the `background` token is used as the ink; when neither token can, pure black or white is the last resort (a mid-luminance fill such as the line colour under a sequence number); ratios are measured on the 8-bit colour Mermaid receives. Categorical fills are additionally pushed in lightness until the `background` ink reaches 4.5:1 on each. Structural strokes (node, cluster, actor borders) are guaranteed 1.5:1 against the canvas, nudged toward `muted-foreground`, so a palette with a near-invisible `border` still draws outlines. Page polarity (which lightness the fills are normalized to) is decided from the measured luminance of the `background` token, not from the mode label, so a dark-only palette rendered under a light label still gets fills its ink can carry; the label only picks the Mermaid base theme. `packages/ui/utils/mermaidTheme.test.ts` sweeps every palette in `packages/ui/themes` in both modes against these pairs, so a new palette cannot regress the guard.

**Fallback contract for hosts.** Nothing changes for a host that does not use the tokens: with no `--background`/`--foreground` on the document (no `ThemeProvider`, no `theme.css`), `readThemeTokens` returns `undefined`, `buildMermaidThemeVariables` returns `null`, `buildMermaidConfig(null)` is `MERMAID_CONFIG` itself, and `applyMermaidTheme` records the key without calling `initialize` at all, so the runtime keeps the static config the loader or the eager entry initialized it with and renders byte-identically to 0.39.0 (pinned by `utils/mermaidTheme.test.ts` and `components/MermaidBlock.theme.test.tsx`). Outside a `ThemeProvider`, `useTheme()` yields the default context (Plannotator dark), which only names the key. `MERMAID_CONFIG` keeps its value and meaning (`securityLevel: 'strict'` still pinned by `components/MermaidBlock.test.ts`; `flowchart.htmlLabels` and `curve` are carried into the dynamic config unchanged) and `loadMermaidRuntime` / the eager entry are untouched: the runtime is still initialized once at registration, and the theme apply is a second, cached `initialize` on top. A host that ships its own tokens under the same names gets themed diagrams for free; a host that wants the old slate look in a themed document can keep the tokens off the diagram's ancestors, since `readThemeTokens` reads the document element by default. New exports are additive; the only behaviour change is for documents that carry the tokens, where diagrams now follow them.

**Node shadow (the one thing that is not a colour).** Mermaid 12's neo look paints a drop shadow on every node, cluster and actor, from its own fixed `drop-shadow(1px 2px 2px rgba(185,185,185,1))` — a grey that reads as a halo on a themed page and follows no palette. The look is kept and that one filter is replaced: `buildMermaidThemeVariables(tokens, mode, options?)` takes an optional **`options.shadowAmount`, 0..1, default `DEFAULT_MERMAID_SHADOW_AMOUNT` (0.7)**, and publishes `themeVariables.dropShadow` from the new pure `buildMermaidShadow(ground, amount)`; the returned `MermaidThemeSpec` carries the resolved `shadowAmount`. Geometry scales over a small floor — `x = 0.3 + 0.7a`, `y = blur = 0.6 + 1.4a` — so **1 reproduces Mermaid's `1px 2px 2px` exactly** and **0 publishes `dropShadow: false`** (plus `nodeShadow: false`, the only thing that reaches the inline `filter:url(#…-drop-shadow-small)` on a state diagram's small start/end dots), which the neo rules render as `filter: none`. The colour comes from the palette's own ground and its POLARITY follows the page, the same rule Mermaid's `insertLookDefs` uses (`floodColor = theme.includes('dark') ? '#FFFFFF' : '#000000'`): on a dark page the ground lifted 82% toward white at alpha `0.18 + 0.72a`, on a light page darkened 40% toward black at `0.25 + 0.3a`, each asserted to differ from the ground in the direction that reads (falling back to plain white or black; to Mermaid's own grey when the ground is not a usable colour at all). Polarity, not just alpha, is the point: a black shadow on a near-black ground is a valid filter that paints nothing.

`mermaidThemeKey(colorTheme, mode, shadowAmount?)` takes the amount as a third argument and appends `#s<amount>` to the key **only when it is not the default**, so the cache key for a host that never names an amount is byte-identical to the `(palette, mode)` key of 0.40.0 and no extra `initialize` happens. `DiagramTheme` (`utils/diagram-render`) gains an optional `shadowAmount`, which `DiagramBlock` fills from Plannotator's cookie-only `diagramShadow` setting (Settings → Display → "Diagram Shadow": 0 / 40 / 70 / 100 on a 0-100 percent scale; `utils/diagramShadow` exports `DEFAULT_DIAGRAM_SHADOW`, `DIAGRAM_SHADOW_OPTIONS`, `isDiagramShadow` and `diagramShadowAmount`, and is deliberately import-free so the settings registry can read it without pulling the diagram mapping into every surface's module graph).

**What a host does.** Nothing, to get the toned-down default. To keep **Mermaid's own grey**, pass your own `themeVariables.dropShadow` after ours (`{ ...buildMermaidConfig(spec), themeVariables: { ...spec.themeVariables, dropShadow: 'drop-shadow(1px 2px 2px rgba(185,185,185,1))' } }`) — or simply `buildMermaidThemeVariables(tokens, mode, { shadowAmount: 1 })` for the same geometry in your palette's own colour. To ship **no shadow**, pass `{ shadowAmount: 0 }`, or build the key with `mermaidThemeKey(palette, mode, 0)` if you drive `applyMermaidTheme` yourself. The static `MERMAID_CONFIG` a token-less host renders with carries the same 0.7 geometry with one fixed light colour (its own slate palette is dark) — that is the ONE byte that changed in the fallback config; `securityLevel: 'strict'`, `startOnLoad`, `flowchart.htmlLabels` and `curve` are untouched. The shadow is paint-time only: at every amount the fills and label colours the mapping produces are identical (pinned in `utils/mermaidTheme.test.ts`, which also sweeps every shipped palette in both modes for a default shadow in the readable direction).

**Known limits.** `GraphvizBlock` already maps its output to `var(--foreground)` / `var(--muted-foreground)` / `var(--muted)` and needs nothing. Mermaid hardcodes a `#000000` stroke on the sequence `crosshead` marker (lost messages, `-x`), which no theme variable reaches; it stays as in every Mermaid theme. The Mermaid 12 upgrade shipped in the same 0.40.0 publish and reuses this mapping unchanged; the re-sweep on 12 is in "Mermaid 12 (0.40.0)".

## Element context through the host seam (0.40.0)

`@plannotator/ui` 0.39.0 captured **element context** on raw-HTML and live-app pinpoints but deliberately left `@plannotator/core/html-anchor` untouched, so a host persisting through `buildPersistedHtmlAnchor` and reading through `projectHostThreads` dropped the field on save and never got it back on projection. That gap (#1521) is closed: the field now survives the whole host round trip.

**The validator lives in core.** `parseHtmlElementContext` is exported by **`@plannotator/core/html-anchor`**, beside `parseHtmlElementAnchor`, along with `MAX_ELEMENT_CONTEXT_BYTES` (2048) and `MAX_PAGE_URL_LENGTH` (2048). `@plannotator/ui/components/html-viewer` imports it and **re-exports it unchanged**, so the 0.39.0 import site keeps working and no host code has to move; what is gone is the hand-mirrored copy that used to live in `components/html-viewer/useHtmlAnnotation.ts` (the rule since core 0.25.0: no mirror validators). Behavior is byte-faithful to 0.39.0 — the same scalar bounds, the same `CONTEXT_ATTR_ALLOWLIST` with href/src scrubbed of query and fragment, the same `outline → text → attrs → classes → path → heading → landmark → component` shed order inside the 2 KiB serialized bound, and the same fail-closed `undefined` for anything that is not a record or carries no `tag`. A host that calls the validator directly gets identical output for identical input.

**What a host passes.** `buildPersistedHtmlAnchor(source, options)` now accepts `elementContext?: HtmlElementContext | null` on `source`, and each entry of `source.htmlAdditionalTargets` accepts `context?`. Both go through the same fail-closed parser the read path uses, so nothing is persisted that would be refused on read back. `HostThread` (the `projectHostThreads` input) accepts `elementContext?` the same way.

**What a host gets back.** `PersistedHtmlAnchor` gains `elementContext?` and `HtmlAnnotationTarget` gains `context?`. **Key order is fixed and matters:** `elementContext` serializes strictly AFTER `htmlAdditionalTargets`, and a target's `context` after its `anchor` (so a kept target's key order is `text, label, anchor, context`). A row that carries no context serializes byte-identically to what 0.39.0 wrote — the key is absent, not `undefined` — so a wire fingerprint over stored anchors does not move when you adopt this. `projectHostThreads` returns `elementContext` on the projection and `context` on each projected target, so a host's panel and its per-row Copy (which calls `exportAnnotationEntry`) see the field. Paint never reads it: the repaint path still posts only anchors to the bridge.

**The 16 KiB budget is unchanged, and contexts are the first thing it sheds.** `DEFAULT_HTML_ANCHOR_MAX_BYTES` stays 16384: one primary context at 2 KiB plus 16 extras at 1 KiB each already exceeds it, and raising the default is not the answer (the 48 KiB figure that appeared in the design write-up was never shipped). Under `maxBytes` the stages are now: the quote down to its 400-char floor → **per-target contexts, from the end** → **the primary context** → targets from the end → the rest of the quote. Shedding context before targets is deliberate: a context is descriptive and re-derivable on the next click, while a dropped target loses a marker the reviewer placed. Context shedding is silent — `droppedTargets`, `capDroppedTargets` and `sizeDroppedTargets` count targets only and keep their exact 0.39.0 meanings, so a host notice that distinguishes a product-cap drop from a size drop is unaffected.

**The field stays descriptive.** Restore never reads it, `HtmlElementAnchor` and the restore path are untouched, there is no `BRIDGE_PROTOCOL_VERSION` bump, and share links still drop it exactly as they drop anchors.

### Export without the outline

`elementContextExportBlock(ann, opts)` and `exportAnnotationEntry(ann, opts)` on `@plannotator/ui/utils/parser` take a new **`includeOutline?: boolean`, default `true`**. Pass `false` to print the identity lines (`selector`, `path`, `role · name · component`, `attrs`, `text`, `route`, `box`, `near`) WITHOUT the fenced HTML skeleton: in a model turn the 600-char outline is the expensive part per annotation, and the identity lines are what an agent greps. Defaulting to true keeps every existing caller's bytes unchanged.

**Default change to know about before you upgrade:** `exportAnnotationEntry`'s **`includeRoute` now defaults to `true` per field**, not only when `opts` is omitted. In 0.39.0 the default lived on the parameter (`opts = { includeRoute: true }`), so passing any explicit options object replaced it and `exportAnnotationEntry(ann, {})` silently dropped the live-app `route` line. A host that was passing an options object in order to suppress the route must now pass `includeRoute: false` explicitly. Callers that pass nothing, or that already pass `{ includeRoute: true }` or `{ includeRoute: false }`, are unaffected. `elementContextExportBlock`'s own default is unchanged (route off unless asked, because the grouped export prints a `## Page:` heading above the entries).

Behavior is pinned by `../core/html-anchor.test.ts` (the wire fingerprint of a context-less row, the shed order, and the projection) and the element-context cases in `utils/parser.test.ts`.

---

## Displayed context through the host seam

`HtmlViewer` accepts an optional `displayedContextAttributes` list of `{ key,
attribute }` pairs. These pairs select labels from `document.documentElement`
(the framed page's `<html>` element), not from the selected element. The page
owns the label values. No form fields, descendant attributes, or nested state
are read. With no prop, capture is off and a `displayedContext` field is
ignored everywhere, including on a reopened annotation and on a snapshot the
bridge sends anyway. Plannotator's own hosts do not pass it.

```tsx
import { HtmlViewer, type HtmlDisplayedContextAttribute } from '@plannotator/ui/components/html-viewer';
import type { Annotation } from '@plannotator/ui/types';

const labels = [
  { key: 'screen', attribute: 'data-demo-screen' },
  { key: 'state', attribute: 'data-demo-state' },
] satisfies readonly HtmlDisplayedContextAttribute[];

function CartReview({ annotations, onAdd }: {
  annotations: Annotation[];
  onAdd: (annotation: Annotation) => void;
}) {
  return (
    <HtmlViewer
      rawHtml={'<!doctype html><html data-demo-screen="cart" data-demo-state="empty"><body><p>No items</p></body></html>'}
      displayedContextAttributes={labels}
      annotations={annotations}
      onAddAnnotation={onAdd}
      onSelectAnnotation={() => {}}
      selectedAnnotationId={null}
      mode="selection"
      inputMethod="pinpoint"
    />
  );
}
```

A comment in this frame can carry `displayedContext: { entries: [{ key: 'screen',
value: 'cart' }, { key: 'state', value: 'empty' }] }`. Use the same attribute
names as the page when it updates those values.

- **Timing.** Text selections and pins capture when the bridge reports the
  selection. Each shift-clicked target captures separately. Removing the primary
  target promotes the next target and its snapshot. A reopened target draft
  keeps the saved annotation's snapshot, including its absence. Global comments
  capture at each composer opening, even when the composer restores kept words.
  A missing or stale bridge reply does not delay Save and adds no context.
- **Limits.** Up to eight pairs. Keys are unique, start with a letter, and use
  1–40 letters, digits, `_`, `-`, or `.`. Attribute names are unique lowercase
  `data-*` names of up to 64 characters. Values are non-empty strings of up to
  160 UTF-16 units. Missing or empty attributes are omitted. If no labels
  remain, the annotation has no snapshot. A malformed or over-limit snapshot, including one whose UTF-8 JSON exceeds 2 KiB, is dropped
  whole. Values are never cut. Invalid configuration turns capture off and logs
  one warning per viewer. Configuration is sent after each bridge `ready` for
  inline HTML, a script URL, or a live frame. Older bridges ignore these
  messages; there is no protocol version change.
- **Persistence.** With `{ displayedContext: true }` in their options,
  `buildPersistedHtmlAnchor` and `projectHostThreads` preserve
  `displayedContext` on the primary annotation and each extra target
  (`parseHtmlAdditionalTargets` takes the same option as its third argument).
  Without it they ignore the field and return exactly what they returned
  before this feature, for any input. The new
  fields serialize after the existing fields. If the row exceeds the 16 KiB
  default byte budget, the helper trims the quote to its 400-unit floor, sheds extra-target
  element context from the end, then primary element context, extra-target
  displayed context from the end, then primary displayed context. It then drops
  targets from the end and only then cuts the rest of the quote. Shedding
  metadata is silent and does not change the target-drop counts.
- **Export and trust.** With `includeDisplayedContext: true` in the options of
  `exportAnnotationEntry` or `exportAnnotations` (or the second argument of
  `additionalTargetsExportBlock`), feedback prints an escaped line for each
  snapshot, including on global comments. Without it the field is ignored and
  the export is byte-identical to before. Plannotator's own exports never pass
  it. Labels are descriptions, not proof of state,
  permission, or revision. They do not replay state. The external annotations
  API does not author them; PATCH preserves an existing value. The feedback
  archive keeps them only in exported text. The Inbox store passes annotations
  through. Share URLs and WebMCP replies do not include the field.

`@plannotator/core/html-anchor` owns `HtmlDisplayedContext`,
`HtmlDisplayedContextAttribute`, `parseHtmlDisplayedContext`,
`parseHtmlDisplayedContextAttributes`, and the `MAX_DISPLAYED_CONTEXT_*` limits.
`@plannotator/ui/components/html-viewer` re-exports all of these unchanged;
`@plannotator/ui/types` re-exports the two types only. **Publish core before UI**, and update UI's exact core
dependency to that release before packing UI.

## Mermaid 12 (0.40.0)

`@plannotator/ui` 0.40.0 moves the diagram runtime from `mermaid` `^11.17.2` to an exact `mermaid` `12.0.0` and, in the same release, stops registering it eagerly in Plannotator's own plan editor. The theme mapping from 0.39.x (see "Theme-aware Mermaid diagrams") is unchanged and was re-swept on 12: all 52 palettes in `packages/ui/themes` in every mode they define (78 combinations — 26 palette halves do not exist, 22 palettes being dark-only and 4 light-only — 15 diagrams each), 12,870 text-on-fill pairs and 7,410 line-on-canvas pairs measured from the rendered SVG in Chromium, **0 failures** against the 4.5:1 / 3:1 rule and 0 render errors. This section is the contract a host needs to adopt 0.40.0; the publish order is at the end.

**What Mermaid 12 changes, and what we took.** We take 12's defaults rather than pinning the 11 ones (owner ruling). Concretely:

- **ELK is the effective default layout** for flowchart (`graph`, `flowchart`), state, class, ER and requirement diagrams — through Mermaid 12's per-diagram defaults, while the top-level `config.layout` still reads `dagre` (so do not infer the renderer from that key): orthogonal right-angle edge routing, tighter node boxes with more label wrapping, different subgraph packing, and a different rendered `viewBox` for the same source. ELK is now part of `mermaid` itself (`elkjs` is a dependency; the separate `@mermaid-js/layout-elk` package is gone) and is loaded by Mermaid's own internal `import()` on the first ELK layout, so in a chunked host build it is a separate `elk-*.js` chunk (1,435 KB, 438 KB gzip) whether or not you import `mermaid-eager`. `flowchart-elk` as a diagram id still parses and renders (`aria-roledescription="flowchart-elk"`). The `defaultRenderer` option under `flowchart` / `class` / `state` config is removed upstream; use the top-level `layout` option if you need dagre back (`mermaid.initialize({ ..., layout: 'dagre' })` on the runtime after ours; `MERMAID_CONFIG` does not set `layout`).
- **Per-diagram default theme/look** (`redux-color` theme and the `neo` look for flowchart, class, state, ER, requirement, sequence, use case, swimlane, Venn and agentflow) does not reach a Plannotator-themed document: `applyMermaidTheme` passes an explicit base theme (`dark` / `default`) and a complete `themeVariables` set, and `MERMAID_CONFIG` passes `theme: 'dark'`, so the rendered look is the classic one in the 0.39 sweep and in the 0.40 sweep alike. A host that renders with no theme tokens keeps `MERMAID_CONFIG` (still `theme: 'dark'`, still `securityLevel: 'strict'`, pinned by `components/MermaidBlock.test.ts`).
- **Legacy diagram ids** `flowchart`, `class`, `state` are gone from `detectType`; `flowchart-v2`, `classDiagram`, `stateDiagram` are what 11 already returned for the same sources, and every `aria-roledescription` in the sweep is identical 11 → 12.
- **Removed public exports** (`clearLayoutRenderState`, `createCommonLayoutRenderer`, `defaultMeasureLayout`, `paintLayoutData`, the `CommonLayout*` types) are internal layout helpers that nothing in `@plannotator/ui` used or re-exported.
- **`lodash-es` override does not travel.** This repo pins `lodash-es` to `4.18.1` through a root `overrides` entry (the Mermaid 12 dependency tree pulls an older range); npm does not apply a dependency's `overrides`, so a consumer adds its own root `"overrides": { "lodash-es": "4.18.1" }` (pnpm: `pnpm.overrides`) to get the same tree.
- **Browser floor: Safari 17.4+ and ES2024.** Mermaid 12 is built to that target ("Mermaid is now built to target Safari 17.4+ and ES2024"; Node 22.12+ for anything that imports it server-side, e.g. a test harness). A host that must render diagrams on an older Safari stays on ui 0.39.x. Nothing else in `@plannotator/ui` moved its floor.

**SVG ids are byte-identical 11 → 12** (measured from the real rendered SVG in the plan editor across 15 diagrams in 7 families, all 12 ids per diagram matched). `MermaidBlock` renders with `mermaid.render("mermaid-" + block.id, source)`, so every id below is prefixed by that render id (`{renderId}`), and a host that anchors on these keeps working:

| Family | Anchor | Pattern (11 and 12) |
|---|---|---|
| flowchart / `graph` / `flowchart-elk` | node | `<g id="{renderId}-flowchart-{nodeId}-{n}" class="node default">` |
|  | edge | `<path id="{renderId}-L_{from}_{to}_{n}" class="flowchart-link">` |
|  | subgraph | `<g id="{renderId}-{subgraphId}" class="cluster">` under `g.clusters` |
|  | markers | `<marker id="{renderId}_flowchart-v2-{pointEnd\|pointStart\|circleEnd\|circleStart\|crossEnd\|crossStart}[-margin]">` |
| state (`stateDiagram-v2`) | state | `{renderId}-state-{stateId}-{n}` (`.node.default.statediagram-state`); pseudo-states `{renderId}-state-{scope}_start-{n}` / `_end-{n}`; composite cluster `{renderId}-state-{stateId}-{n}` (`.statediagram-cluster`) |
|  | transition | `<path id="{renderId}-edge{n}" class="transition">` (note `edge{n}`, not `L_a_b_0`); markers `{renderId}_stateDiagram-barbEnd` and, new under 12, `{renderId}_stateDiagram-barbEnd-margin` |
| class | class box | `{renderId}-classId-{ClassName}-{n}` |
|  | relation | `<path id="{renderId}-id_{From}_{To}_{n}" class="relation">`; markers `{renderId}_classDiagram-{kind}[-margin]` |
| ER | entity | `{renderId}-entity-{ENTITY}-{n}` |
|  | relationship | `<path id="{renderId}-id_entity-{A}-{i}_entity-{B}-{j}_{n}" class="relationshipLine">`; attribute cells are class-only (`.attribute-type`, `.attribute-name`, `.attribute-keys`, `.row-rect-odd/even`) |
| requirement | node / relation | `{renderId}-{reqId}` / `<path id="{renderId}-{a}-{b}-{n}">` |
| sequence | lifeline / root | `line#actor{n}`, `g#root-{n}` — **global, un-prefixed**; messages, notes, activations and loops carry classes only (`.messageLine0/1`, `.messageText`, `.sequenceNumber`, `.note`, `.activation0`, `.loopLine`) and no ids |
| gitGraph / pie | — | no ids at all (`.commit`, `.commit{n}`, `.branch{n}`, `.pieCircle`, `.slice`); the per-commit hash class on gitGraph circles is derived from generated commit ids and was never stable |
| every family | gradient | one `<linearGradient id="{renderId}-gradient">` |

Three class-level deltas, none of which breaks an id- or class-based selector: `g.edgePaths` gains a second class (`<g class="edges edgePaths">`, additive, same element); empty `g.edgeLabel > g.label > div.labelBkg` placeholder groups are no longer emitted for edges without a label (a host that assumed one `.edgeLabel` per edge must count labeled edges only); and the gitGraph auto-hash class differs, as it always could.

**One DOM-order change a host must know about.** Children of `g.edgePaths` are now in **declaration order**. Under 11/dagre the eval's state diagram emitted `edge0, edge1, edge5, edge6, edge10, edge2, edge3, edge4`; under 12/ELK it emits `edge0 … edge10` in source order. Anything that indexes edges by DOM position (`edgePaths.children[i]`, `:nth-child`, walking siblings to pair an edge with a label) breaks; anything that selects by id (`{renderId}-L_{from}_{to}_{n}`, `{renderId}-edge{n}`, `{renderId}-id_{From}_{To}_{n}`) does not. If you need a stable order, sort by id or by the numeric suffix, never by position.

**Lazy-load contract.** Since 0.32.0 `utils/mermaid` has loaded the runtime through a slot: filled, it resolves at once; empty, `loadMermaidRuntime()` runs `import('mermaid')` on the first diagram, memoized, with a rejected load dropped so the block's automatic re-attempt and its Retry issue a fresh import (`utils/mermaid.test.ts`, `components/DiagramBlock.lazyRetry.test.tsx`). Through 0.39.0 Plannotator's plan editor filled the slot eagerly by importing `utils/mermaid-eager`, so a host copying its entry got the same. **0.40.0 removes that import**: with 12's runtime ~1.8 MB larger, a plan with no diagram must not pay for it, so Plannotator itself now takes the lazy path, and `tests/entry-assets.test.ts` fails if the eager import comes back into either app. What that means for a host:

- Nothing to change to get the lazy behaviour: it is the default of the package and always was. The first diagram on a page fetches `mermaid.core-*.js` (625 KB, 148 KB gzip on this checkout's portal build) and, for an ELK family, Mermaid then fetches `elk-*.js` (1,435 KB, 438 KB gzip); until the SVG lands the block shows the source fence under a quiet `role="status"` line ("Rendering diagram…", `data-mermaid-pending`), never the error panel, and the panel with the source plus Retry appears only for a failure (pinned by the "Mermaid pending state" case in `DiagramBlock.lazyRetry.test.tsx`).
- To keep the 0.39 behaviour — runtime registered and initialized at startup, in your entry chunk, unable to fail separately from the app — add the one line Plannotator used to have, before the first render: `import '@plannotator/ui/utils/mermaid-eager';`. It statically imports `mermaid`, runs `mermaid.initialize(MERMAID_CONFIG)` at module evaluation and fills the slot (`setMermaidRuntime(mermaid, 'plannotator-mermaid-eager')`); the ELK chunk is still Mermaid's own lazy import and is not hoisted by this.
- Own loader: `setMermaidRuntime(runtime, 'host')` after your own `import('mermaid')` + `initialize(MERMAID_CONFIG)` fills the slot the same way; there is no `mermaidRuntimeLoader` seam on `configurePlannotatorUI` (the test hook `__setMermaidRuntimeLoaderForTests` is not host surface).
- `applyMermaidTheme(mermaid, key)` is keyed on the **runtime object** as well as the `(palette, mode)` key, so a lazily loaded runtime is themed on its first render exactly like an eagerly registered one, and a host that swaps runtimes gets a fresh `initialize` (pinned by `components/MermaidBlock.theme.test.tsx`).
- At 0.40.0 the single-file builds gained nothing from the lazy import: `inlineDynamicImports` inlined the `import('mermaid')` target (and ELK) into the one HTML file. Since #1618 they no longer inline: the plan and review apps ship as one packed file whose server answers each chunk at `/assets/*`, so these imports are network fetches there too, and a chunk that cannot load leaves its block showing the source with a Reload line (`components/LazyBlockBoundary`). The 0.40.0 numbers: Plannotator's own hook bundle is 21.74 MB → 23.50 MB (+1.76 MB, +8.1%; gzip 6.66 MB → 7.19 MB); that delta is Mermaid 12's own size, not the loading strategy, and the review bundle is unchanged (17.43 MB, byte-identical to main) because it never carried Mermaid. On the chunked share portal the entry chunk goes 4,688 KB → 4,044 KB (-645 KB, -13.7%) with `mermaid.core` moving to its own chunk.
- **Block-level chunk failures stay inside the block (#1618).** A lazy `Viewer` block (Mermaid, Graphviz, HTML/SVG embed), the diagram popout and the Source pane each sit in `components/LazyBlockBoundary`, so a chunk that fails to load shows that block's source under "Couldn't load this view. Reload" ("This page was updated. Reload to see this" on a 404) and no longer reaches the host's route error boundary.
- **`ThemeProvider` keeps an inline `color-scheme` it finds on `<html>` (#1618).** Plannotator's packed pages set one from the theme cookie before any script runs, so the empty page does not paint white under a dark theme; from its first render `ThemeProvider` keeps that value equal to the resolved mode. A host page that sets no inline `color-scheme` gets none, so its rendering is unchanged.

**Theming contract, restated for 12.** `MermaidBlock` calls `applyMermaidTheme(runtime, mermaidThemeKey(colorTheme, mode))` before every render. `readThemeTokens()` reads `--background`, `--foreground`, `--card`, `--card-foreground`, `--popover`, `--border`, `--muted`, `--muted-foreground`, `--primary`, `--primary-foreground`, `--secondary`, `--accent`, `--destructive`, `--success`, `--warning` and `--font-sans` off the document element (resolving `color-mix()` / `var()` chains through a probe element); `buildMermaidThemeVariables(tokens, mode)` turns them into the base theme (`dark` / `default`) plus a complete `themeVariables` set for every family (node fills ← `card`, text ← `foreground` / `card-foreground`, borders ← `border`, edges and arrowheads ← `muted-foreground`, clusters ← `muted`, twelve categorical fills seeded from `primary`, `accent`, `success`, `warning`, `destructive`, `secondary`; every colour opaque hex, every text-on-fill pair guarded to 4.5:1 and every line 3:1 against every surface it can cross), and `mermaid.initialize(buildMermaidConfig(spec))` runs once per key change. **Without tokens** (no `ThemeProvider`, no `theme.css`, or the tokens kept off the document element) `readThemeTokens` returns `undefined`, `buildMermaidThemeVariables` returns `null`, nothing is re-initialized, and the runtime keeps the static `MERMAID_CONFIG` it was initialized with (12's own `dark` base theme with the slate `themeVariables`, ELK layout). None of the variable names changed between 11 and 12; the 0.40 sweep (78 combinations, 12,870 text pairs, 7,410 line pairs, 0 failures) is the proof that the mapping holds under ELK's re-laid-out geometry.

**Publish order.** `@plannotator/ui` 0.40.0 pins `@plannotator/core` `0.25.3` exactly, so **publish `core` 0.25.3 first, then `ui` 0.40.0** (`npm publish` in `packages/core`, then in `packages/ui`; both by hand from `main` after merge — CI never publishes these packages). Nothing under `packages/core` changed for Mermaid 12 itself. Core 0.25.3 also carries #1549 (`parseHtmlElementContext`, `MAX_ELEMENT_CONTEXT_BYTES`, `MAX_PAGE_URL_LENGTH` on `@plannotator/core/html-anchor`, and the element-context round trip; see "Element context through the host seam"), which is why the ui pin moves: a ui 0.40.0 on a published core 0.25.2 would fail to compile in a consumer.

---

## Diagram engine (0.41.0)

`@plannotator/ui` 0.41.0 makes the Workspaces diagram viewer THE diagram engine of the package (owner ruling: "the new engine, not an option"). `MermaidBlock` and `GraphvizBlock` keep fence parsing, `diagramLanguages.ts` and the lazy-retry contract, and render through ONE renderer slot and ONE canvas: their own viewBox math, `applyView` and per-block zoom controls are gone, and the popout is the same `DiagramViewer` at full size over the document (the `TablePopout` chrome). A host that installs 0.41.0 gets the viewer, its overlay and Source pane, the anchor codecs and the runtime slots as supported surface; a host that already renders the copies Workspaces carried re-pins onto these exports and deletes the copies. Requires `@plannotator/core` 0.25.4 (the `diagram-anchor` subpath), so **publish core 0.25.4 first, then ui 0.41.0**.

**New exports.**

- `@plannotator/ui/components/diagram` (barrel; the components also resolve as `components/diagram/<Name>`): `DiagramViewer` (+ `DiagramViewerProps`), `DiagramPopout`, `DiagramCanvas` (+ `DiagramCanvasHandle`, `DiagramEscapeOutcome`, `svgContentSize`, `KEY_PAN_PX`; props `pickTarget`, `className`), `DiagramOverlay`, `DiagramComposer`, `DiagramSourcePane`, `useDiagramComments` (+ `DiagramComment`, `DiagramCreateComment`, `DiagramComposerDraft`, `DiagramHover`, `ResolvedDiagramComment`), `useDiagramRender` (+ `DiagramRenderState`), `useDiagramSourceDraft` (+ `DiagramSourceDraft`, `SaveResult`, `PREVIEW_DEBOUNCE_MS`), `useDiagramViewport` (+ `Viewport`, `ContentSize`, `ZOOM_MIN`, `ZOOM_MAX`, `ZOOM_STEP`, `WHEEL_ZOOM_SENSITIVITY`, `DRAG_THRESHOLD_PX`, `TOUCH_DRAG_THRESHOLD_PX`, `FIT_PADDING_PX`). Also `components/diagram/anchorClaims`: `DiagramAnchorClaims`, `DiagramAnchorClaimsContext`.
- `@plannotator/ui/utils/diagram-render`: `renderDiagram(kind, renderId, source, theme)`, `diagramFinder(kind)`, `sanitizeDiagramSvg`, `parseDiagramSvg`, `scrubDiagramSvg`, `scopeDiagramCss`, `widenEdgeHitAreas`, `diagramHitSource`, `DIAGRAM_HIT_ATTR`, `DIAGRAM_HIT_LAYER_ATTR`, `EDGE_HIT_STROKE_WIDTH`, `themeGraphvizSvg`, types `DiagramTheme`, `DiagramRenderResult`, `DiagramRenderError`, `DiagramKind`; test hook `__setDiagramSvgParserForTests`.
- `@plannotator/ui/utils/graphviz`: the Graphviz runtime slot, the same shape as `utils/mermaid` — `loadGraphvizRuntime`, `setGraphvizRuntime`, `getGraphvizRuntime`, `getGraphvizRuntimeSource`, `getGraphvizRetryDelayMs`, `__setGraphvizRuntimeLoaderForTests`, types `GraphvizRuntime`, `GraphvizRuntimeSource`, `GraphvizRuntimeLoader`. `@viz-js/viz` is pinned exactly at `3.30.0`; the only runtime spelling of the package is the slot's `import('@viz-js/viz')`.
- `@plannotator/ui/utils/diagram-anchor`: the Mermaid finder over a rendered svg — `DiagramFinder` (the seam: `targetSelector`, `targetFromElement`, `findTarget`, `sourceLine`), `MERMAID_FINDER`, `DIAGRAM_TARGET_SELECTOR`, `diagramFamilyOf`, `nodeIdsOf`, `splitEdgeStem`, `targetFromElement`, `findDiagramTarget`; it re-exports everything from `@plannotator/core/diagram-anchor` so a host imports one module.
- `@plannotator/ui/utils/diagram-anchor-graphviz`: `GRAPHVIZ_FINDER`, `GRAPHVIZ_TARGET_SELECTOR`, `graphvizTargetFromElement`, `graphvizFindTarget`, `graphvizSourceLine`.
- `@plannotator/ui/utils/diagram-projection`: `projectElement(el, hostRect)` (+ `ScreenRect`).
- `@plannotator/core/diagram-anchor` (core 0.25.4): types `DiagramFamily`, `DiagramTargetKind`, `DiagramTarget`, `DiagramAnchor`, `DiagramKind`; `parseDiagramAnchor`, `parseDiagramTarget`, `parseDiagramAdditionalTargets`, `buildDiagramAnchorValue`, `buildDiagramAnchor` (the opaque-blob shape a host that stores every anchor kind in one JSON column writes), `sameTarget`, `diagramTargetText`, `diagramTargetName`, `diagramAnchorLocationLine`, `lineMentions`, `diagramSourceLine`, `diagramWholeSourceLines`, `diagramFirstSourceLine`, `DIAGRAM_ANCHOR_KEY`, `DIAGRAM_ADDITIONAL_TARGETS_KEY`, `MAX_DIAGRAM_ANCHOR_STRING_LENGTH`.
- `Annotation.diagramAnchor?: DiagramAnchor` on `@plannotator/ui/types` (also re-exported there as a type), and additive `annotations`, `selectedAnnotationId`, `onSelectAnnotation`, `onAddAnnotation`, `readOnly`, `onRestoreReport` props on `MermaidBlock` / `GraphvizBlock` (`DiagramBlockProps`; `Viewer` passes its own).

**Removed.** `components/mermaidSvg` (`normalizeMermaidSvgMarkup`) is gone: it never sanitized anything (it baked `max-width: none`, `preserveAspectRatio` and `height="100%"` into the root tag for the old innerHTML mount), and the canvas now sizes the mounted node itself. A host that imported it drops the import. `GraphvizBlock` no longer exports `__setVizLoaderForTests` as its own function; the name is kept as an alias of `__setGraphvizRuntimeLoaderForTests`.

**The adapter (`DiagramViewer` props).** `kind: 'mermaid' | 'graphviz'`, `source: string`, `theme: { colorTheme, mode: 'dark' | 'light' }` (the pair `useTheme()` resolves; a host without `ThemeProvider` passes any palette id with the mode it renders in — with no tokens on the document the Mermaid entry keeps the static `MERMAID_CONFIG`), `comments: DiagramComment[]` (`{ id, anchor: DiagramAnchor, additionalTargets?, text, author?, resolved? }`; array order is the badge numbering), `onCreateComment?(anchor, text, additionalTargets)` (absent: clicks open nothing; `anchor.sourceLine` already carries `sourceLineOffset`), `onSave?(source) => Promise<SaveResult>` with `SaveResult = { status: 'ok' } | { status: 'stale', currentSource }` (absent: no Source pane; a thrown error is the save error shown in the pane; `stale` shows the Reload strip, holds Save and keeps the draft, and Reload adopts `currentSource` as the baseline), `readOnlySource?` (pane shown, no Save), `sourceOpen?` (the host owns the toggle; `DiagramPopout` renders one), `selectedCommentId?` / `onSelectComment?`, `onUnanchoredChange?(ids)` (once per membership change after every render, the `HtmlViewer` contract), `onResolutionChange?(map)` (every comment's verdict, whenever one changes or the list does), `canvasClassName?` (the canvas is `touch-action: pan-y` so a finger can scroll the page past an inline diagram; a viewer that owns the screen passes `touch-none`, as `DiagramPopout` does), `onDismiss?` (Escape with nothing left to close), `renderId?` (two viewers over one document need two), `sourceLineOffset?` (0 when the document IS the diagram; a fence's opening line for a fence, so `sourceLine` names document lines), `maxAdditionalTargets?` (default 0: a comment covers one part; pass 16 to keep shift-click multi-select — Workspaces' `MAX_PERSISTED_ADDITIONAL_TARGETS`), `commentingDisabledReason?` (the composer shows the reason and a Close instead of a textarea — what `CommentingPolicy.reason` was), `retryToken?`, `onRenderState?`, `renderFallback?` (what to show while there is no svg yet), `autoFocus?`, `className?`. Nothing else reaches the viewer: identity, storage, the comments rail and the save transport are the host's.

**The anchor shape** (`DiagramAnchor`; Workspaces' `diagram` value plus two additive members within `v: 1`, the `sequence` family and the `diagram` kind): `{ v: 1, family: 'flowchart' | 'state' | 'class' | 'er' | 'requirement' | 'sequence' | 'other' | 'graphviz' | 'plannotator-diagram', kind: 'node' | 'edge' | 'cluster' | 'diagram', id?, from?, to?, label, sourceLine: [first, last] | null }` — the diagram's own id for the part (never the rendered element id with its counter, never geometry), the label at write time, and 1-based DOCUMENT lines. Restore order: id, label, source line (the pane's gutter mark), unanchored but listed. `parseDiagramAnchor` is the one fail-closed validator (strings capped at 400, a bad `sourceLine` drops to null while the target survives); the external-annotations POST (both runtimes), the feedback archive and the export all run it. Share links drop the anchor exactly like `htmlAnchor` (pinned by `sharing.multiTarget.test.ts`).

**Codec families.** Flowchart, state, class, ER and requirement parts are addressed by Mermaid's own ids (table in "Mermaid 12"). **Sequence** diagrams carry classes, not ids, so the ids are the codec's: an actor is a `node` whose id is the actor's `name` attribute (`rect.actor`, `text.actor`, `line.actor-line`; the top and bottom boxes of one actor are the same target, and the element is the top box); a message is an `edge` `msg-<n>` by document order (`.messageLine0/1`, and its `text.messageText` resolves to the same message; `from` / `to` come from the line's `data-from` / `data-to` when the renderer wrote them; the label is the message text); a note is a `node` `note-<n>` (`rect.note` + `text.noteText`); a loop / alt / opt frame is a `cluster` `frame-<n>` (the group that holds its `line.loopLine`s, label from `text.labelText` + `text.loopText`). `sourceLine` for an ordinal is the n-th statement of its kind in the text (`diagramSourceLine`). Because an ordinal moves when a statement is inserted above it, sequence restore checks the label too: the part at the ordinal when its label still matches, else the ONE part that carries the stored label, else the part at the ordinal (its text was edited in place). Everywhere, the label fallback (restore step 2) applies only while the label names exactly one part; with duplicates it is skipped and the comment falls through to the source line. gitGraph and pie carry neither ids nor stable classes: a comment there is a whole-diagram comment.

**Comments that name no diagram block.** A comment composed in a block carries that block's `blockId`. One posted through `POST /api/external-annotations` carries `blockId: "external"`, and one whose fence was deleted carries a dead id. `Viewer` provides `DiagramAnchorClaimsContext` (`components/diagram/anchorClaims`, a `DiagramAnchorClaims` over the document's diagram block ids in order); every diagram block tries such a comment against its own render (`onResolutionChange`, the per-comment verdict map the viewer reports whenever a verdict or the list changes) and reports to the coordinator; the FIRST block in document order whose finder resolves it shows it, and when every block has answered and none did, the first block reports it unanchored (a document with no diagram at all: `Viewer` reports it). A block rendered without the context coordinates with itself only. A Graphviz-family anchor is only ever tried against dot fences.

**The runtime slots.** Mermaid: `utils/mermaid` as before (`loadMermaidRuntime`, `setMermaidRuntime`; the eager entry unchanged), with `applyMermaidTheme(runtime, mermaidThemeKey(colorTheme, mode))` still called per (palette, mode) before every render — `MermaidBlock.theme.test.tsx` and the `securityLevel: 'strict'` pin are unchanged. Graphviz: `utils/graphviz`, the same shape, filled lazily on the first dot fence or by a host through `setGraphvizRuntime(await import('@viz-js/viz').then((m) => m.instance()), 'host')`. Both are loaded with ONE automatic re-attempt after the slot's retry delay; a load failure resolves the render to `{ ok: false, runtimeUnavailable: true }`, which is the one failure the block's Retry (a shared epoch per engine, so one Retry re-attempts every failed sibling) can change.

**The sanitizer, and the delta.** `sanitizeDiagramSvg` = `parseDiagramSvg` (DOMPurify under the svg, svg-filter, html and MathML profiles — MathML for a Mermaid `$$...$$` label, which KaTeX writes as MathML; `mglyph` forbidden — with `foreignobject` added back the way Mermaid's own pass adds it, `RETURN_DOM_FRAGMENT`, the root adopted into the page document) + `scrubDiagramSvg` (in place on the tree about to be mounted: `script`/`iframe`/`object`/`embed`/`link`/`meta`/`mglyph`/`maction`/`annotation-xml` removed, no `href`/`xlink:href`/`src` on a MathML element, every `<style>` reduced by `scopeDiagramCss(css, rootId)` to the rules scoped under the svg's own root id plus `@keyframes` — `@import` and every other statement at-rule dropped, any rule that fetches dropped (`url(` that is not a `#fragment`, `image-set(`, `image(`, `src(`, `cross-fade(`, `paint(`, `element(`; CSS escapes are decoded first, so `u\72l(` is caught), any rule with a selector NOT starting at `#<rootId>` dropped (it could restyle the page around the diagram), `@media` / `@supports` / `@container` / `@layer` filtered recursively, `@font-face` and the rest dropped; a style element left empty is removed. Mermaid scopes every rule it emits under the render id, so all of its rules survive: pinned over six captured families, and in Chromium the computed node, label and edge styles equal main's on three palettes with identical rule counts, every `<a>` loses `href`/`xlink:href` so a `click A "https://…"` binding cannot turn a pinpoint click into a navigation, every `on*` attribute removed, `href`/`xlink:href`/`src` kept only for `#fragment` or `http(s)` values). No markup string ever reaches the app DOM: the canvas mounts the node with `replaceChildren`. Delta against what Plannotator had: nothing to merge in the security direction (the old `normalizeMermaidSvgMarkup` and the old Graphviz regex rewrite did no sanitizing); the one case ours covered that the moved code did not — a Graphviz root whose size is only `width="206pt" height="188pt"` with no `viewBox` — is now handled in `svgContentSize`, which accepts `pt`/`px`-suffixed lengths as the fallback. Also consolidated: the old Graphviz stroke color `var(--muted-foreground)` becomes `var(--foreground)` (the moved `themeGraphvizSvg`), so dot fences and Workspaces' `.dot` documents draw the same line. **Test note:** happy-dom cannot host DOMPurify (its `DOMParser` lands the fragment in a foreign realm and mislabels svg namespaces; in-place mode reads `nodeName` through a cached `Node.prototype` getter happy-dom overrides on `Element`), so DOM tests parse through an inert XML/`<template>` parse via `__setDiagramSvgParserForTests` (`test-setup/diagramSvg.ts`) while `scrubDiagramSvg` still runs on every test render; the DOMPurify parse is proven in Chromium.

**Labels that navigate or leave the diagram.** A Mermaid source is untrusted text, and Mermaid's strict mode still lets HTML into node labels (inside `foreignObject`) and CSS into its sheet and `style` attributes. Checked in Chromium, Firefox and WebKit: an image map's `<area href>` and a `<form>` (a button, a submit or image input, `formaction`) in a label navigated or submitted the tab on click; and in WebKit, which does not clip a `foreignObject`'s self-painting content to the svg, a label pinned to the window (`position: fixed` from an inline style, a custom property, a `themeCSS` or `classDef` rule, or the page's own utility classes such as `fixed inset-0`) left the Inbox's artifact tile (Artifacts grid and Wall) and covered the app. Inside the diagram canvas the transformed wrapper already held it. Now: (1) **Mermaid's own label pass** gets `dompurifyConfig` in `MERMAID_CONFIG` (`MERMAID_LABEL_FORBIDDEN_TAGS`: `style` (Mermaid's default), `form`, `button`, `input`, `select`, `option`, `optgroup`, `datalist`, `textarea`, `map`, `area`, `base`; `MERMAID_LABEL_FORBIDDEN_ATTRS`: `action`, `formaction`, `ping`, `target`, `usemap`), listed in Mermaid's `secure` keys so a directive or front matter cannot replace it; a removed element's text is kept. No hook on the shared DOMPurify instance (code review's diagram engine bundles its own copy). (2) **`scrubDiagramSvg`**, the belt for a runtime a host set up itself: removes `input`, `area`, `base`, unwraps (keeps the text of) `form`, `button`, `select`, `option`, `optgroup`, `datalist`, `textarea`, `map`, and removes those five attributes from every element; and `keepContainedDeclarations` drops every `position` that is not `static`, `relative` or `absolute` (so `fixed`, `sticky`, `var(--p)`, `inherit`, escaped spellings) from each `style` attribute and from each rule `scopeDiagramCss` keeps, splitting declarations at least where a browser does (strings end at a line break, comments read as a space, escapes outside strings honoured) and dropping a nested block; a list with nothing refused is left byte for byte. Mermaid's own sheet uses only `absolute`, `relative` and `static`. (3) **Confinement:** every mount outside the canvas is paint-contained (`contain: paint` on `.ib-art-svg` in `inbox.css`, the box `ArtifactDiagramFace` mounts into, and on the VS Code Guides overview diagram), so even a page utility class (which no sanitizer can see) stays in the box; the class list is left alone. SpaceFace draws its diagram as an image, which cannot overlay. **Not changed:** anything that only loads. A label's picture, media, table background, CSS `url()`, a `themeCSS` image and a picture node (`A@{ img: … }`) load as before, under the page's own policy: the Inbox window's CSP (`img-src 'self' data: blob:`, `media-src` the same) never lets them reach the web; plan review, annotate and code review have no page CSP and show a plan's own web images by design (a markdown `![x](https://…)` passes through `getImageSrc` unchanged), so a diagram's picture is the same exposure. `href`/`src` keep a fragment or `http(s)` as before. Real diagrams are unchanged: every captured fixture and the real-diagram set sanitize identically, full renders match except where Mermaid differs run to run, and real diagrams in the tile render pixel-identical with and without the containment in Chromium, Firefox and WebKit. Pinned by `utils/diagramLabelScrub.test.ts` (the label config's lists, the position filter on attributes and rules, the navigation belt, fixtures unchanged) and in a browser by `tests/e2e/diagram-label-scrub.spec.ts` (no click navigates or submits, Mermaid's own drawing never holds a navigating element even with a loosening directive, every diagram that drew before draws the same, pictures included) and `tests/e2e/diagram-label-scrub-webkit.spec.ts` (nothing a label draws is hit or painted outside an Inbox tile, the containment changes nothing in a real tile, the clicks in WebKit).

**Diagrams that load nothing from another host (`diagramRemoteLoads: false`).** For a host that consumes `@plannotator/ui` and must never let a diagram call another host (a signed-in hosted app): `configurePlannotatorUI({ diagramRemoteLoads: false })`. Plannotator's own apps never set it, and with it unset (true) every path is exactly as above: `mermaidConfigForRemoteLoads` returns `MERMAID_CONFIG` itself, the post-pass rules are gated off, and no DOMPurify hook is installed. The value is read at each render (`utils/diagram-render`, `applyMermaidTheme` caches on it as well as the theme key), so a call after the first diagram applies to the next one. With it off:
- **Mermaid's own label pass** (`dompurifyConfig`, already in `secure`) also forbids `picture`, `source`, `track`, `audio`, `video` and `srcset`, `imagesrcset`, `poster`, `background`, `lowsrc`, `dynsrc` (`MERMAID_NO_REMOTE_LABEL_TAGS` / `_ATTRS`), and carries a mark (`MERMAID_NO_REMOTE_LABEL_MARK`) that an `uponSanitizeAttribute` hook (put on ui's DOMPurify before every render with the option off, removed and re-added each time so a host's own `removeHook` / `removeAllHooks` cannot leave it off, the probe below re-run when it had gone; acting only on a config with the mark) reads: a `src` / `href` / `xlink:href` keeps only a `#fragment` or a `data:` picture (png, jpeg, gif, webp, avif; not svg+xml), a `style` loses each declaration that loads, and any other attribute whose value loads as CSS goes. So nothing in a label is fetched while Mermaid measures it in the live page. The hook reaches Mermaid only when Mermaid sanitizes with the same DOMPurify (one copy in the host's bundle; a bundler dedupes it, Mermaid depends on `^3.4`); one tiny probe render per runtime checks that, and when it does not, the label pass falls back to forbidding `img`, svg `image` and `svg`, and `src`, `href`, `xlink:href`, `style` in labels (a label then loses its pictures and its colours, but still loads nothing).
- **Directives and front matter** cannot set `themeCSS`, `fontFamily` or `altFontFamily` (`MERMAID_NO_REMOTE_SECURE_KEYS`, added to `secure`; Mermaid applies `secure` at every level, so a diagram's `themeVariables.fontFamily` is ignored too and the page's font applies). These are written into Mermaid's sheet while it draws, before any sanitizer; every other string config key was tried with CSS that loads and none loaded. Escapes in the directive's JSON (`\u0075rl`) or the front matter's YAML (`\x75rl`) and padding past Mermaid's 4096-character limits do not matter: the key itself is dropped.
- **The post-pass** (`scrubDiagramSvg`, `keepLocalAttributes`; `scopeDiagramCss` with `{ remoteLoads: false }`) drops every `src` / `href` / `xlink:href` / `poster` / `background` / `lowsrc` / `dynsrc` that is not a `#fragment` or a `data:` picture (read as a browser reads a URL: surrounding C0 controls and spaces, and tabs and line breaks anywhere, ignored), every `srcset`, every `style` declaration and kept rule declaration that loads, and any presentation attribute that does (`fill="url(https://…)"`; `url(#g)` stays). "Loads" (`cssLoads`): after CSS escapes are decoded, a `url(` whose argument does not start with `#` (a `data:` one included), `image-set(` / `image(` / `cross-fade(` / `element(` / `paint(` / `src(` with or without a vendor prefix (`-webkit-image-set("…")`, the string form, included), `@import`, or a `src:` descriptor. A `data:` picture is kept here (with the option on it is dropped, as before), so it draws.
- **Still loads, before any sanitizer, when Mermaid draws the fence:** a diagram's own `style` / `classDef` statements, which Mermaid applies itself (seen in state, class, block and treemap diagrams), plus picture nodes and sequence actor icons. Mermaid writes the statements into the diagram's sheet and its nodes' `style` attributes in the live page while it draws, and fetches a picture node with `new Image()` to size it; there is no Mermaid hook or config between parsing the diagram and that (the sheet is built from the diagram's class definitions and inserted before drawing; the inline styles are set while drawing), so this cannot be closed in the library without a text rule over the source (racing Mermaid's grammars, escapes and protocol-relative addresses) or a patch of page-wide globals, and neither is used. Every spelling the grammars accept loads: `url(https://…)` where the grammar allows it, `url(//host/…)` and CSS escapes (`https\00003a\00002f…`) where it rejects a plain `https://`. Checked with the option off and no page CSP, on a page with an http origin: state `classDef` and `style`, class `style`, block `classDef`, treemap `classDef`, picture nodes (any spelling of the key, `//host` included) and sequence actor icons load in Chromium and WebKit (Firefox likewise); a `fill: url(…)` pointing at another host's svg (state, class and block `style`) loads in Chromium only. **For a guarantee the page's CSP is REQUIRED, not optional, and it must be enforced:** `img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:`, sent as `Content-Security-Policy` (a response header or a `<meta http-equiv>`), as the Inbox window has. Enforced, it stops every one of them (0 requests in `tests/e2e/diagram-remote-loads.spec.ts`, which runs in Chromium and WebKit). A `Content-Security-Policy-Report-Only` policy does not block; the browser only reports. Under the shipped switch (`'pele-where-safe'`) Pele drew each of the sources above and nothing loaded (next bullet), so these reach Mermaid only in a fence that falls back to it. The source can decide which engine draws a fence, and Pele failing to load sends every fence to Mermaid (next bullet). Under it each such diagram draws without its picture or loading style, except **a picture node pointing at another host, which fails to draw** ("The source image cannot be decoded." in Chromium, "Loading error." in WebKit): Mermaid awaits the picture's `decode()` to size the node. Making it draw without its picture was looked at and not built: replacing `window.Image` during a render would also redirect any image the host's own code creates in that window (renders take up to hundreds of milliseconds, and a call stack cannot scope it), and stripping the picture from the parsed diagram is not possible because `render()` parses the source itself and exposes no parsed diagram to edit before drawing. A `data:` picture node still draws. Rendering inside a network-less sandboxed frame would stop these without a CSP, but Mermaid measures in the page's own document with the page's fonts, and a picture node's `new Image()` belongs to the page's window, so it is a larger change with layout risk.
- **What stops a load from another host, layer by layer, as shipped (`'pele-where-safe'`, ui 0.65.0 onward).**
  - *A fence Pele draws.* Before Pele, the label step (`pele-labels.ts`) drops a picture or a Font Awesome icon beside words and keeps a colour only when it matches a strict pattern. Pele is called with links and images off, ignores `themeCSS`, a theme name and a font from `%%{init}%%` or front matter, draws in the page's fonts, and runs with no DOM, so it fetches nothing while it draws. After Pele, the same sanitizer as Mermaid's runs (DOMPurify's parse, then the post-pass above), then a pass that removes any `style` attribute that fetches. For every source tested, Pele's own svg held no picture, icon, link or loading style, and nothing loaded from another host, with the option on or off and with no CSP. That is what was observed, not a guarantee: the enforced CSP above is still required. Tested in a browser by `tests/e2e/diagram-remote-loads.spec.ts` ("as shipped": the sources in the bullet above, with the option on and off, no CSP; pictures, icons, links, svg `image` / `use`, stylesheets and fonts with the option off) and in bun by `utils/hostDiagramSafety.test.ts` (the drawn svg, option on and off).
  - *A fence that falls back to Mermaid.* Any Pele failure other than a host's refusal falls back (`engineSwitchRenderer` and `renderPele` in `utils/diagram-render.ts`): the source can decide which engine draws a fence, and so can Pele failing to load. A host whose bundling or CSP stops `pele/lazy` or its chunks from loading gets Mermaid for every fence. Such a fence is drawn exactly as before Pele: with the option off, Mermaid's label pass, the refused directive keys and the post-pass hold everything they reach, and what Mermaid applies or fetches while it draws (the bullet above) loads unless an enforced page CSP blocks it. With the option on, an `http(s)` `href` / `src` stays in the drawn svg, as before.
  - *A host's `accept` check* (`DiagramSvgAcceptContext`) runs on the engine's svg after DOMPurify's parse and before the post-pass. It is handed the svg, not the source, and never the final svg: the post-pass, and for a Pele svg the pass that removes styles that fetch and the style sheets Plannotator adds, all run after it. It cannot stop what Mermaid fetched while drawing. What it sees depends on the engine and the option: in the cases tested, Pele's own output held no reference to another site; down the Mermaid fallback, with the option on, it gets the http(s) references Mermaid kept, and with the option off Mermaid's label pass has already removed a label's picture, so it may see none. Never use it to detect what a source names (see "What changed for hosts" under the Pele section).
  - *What a host must do itself*: set `diagramRemoteLoads: false`, and send the CSP above as an enforced `Content-Security-Policy`. Neither engine, nor `accept`, refuses a fence for what its source names: a host that must refuse such a fence checks the source itself before the markdown reaches the `Viewer` (the Inbox's Plans page does).
- **Code review's diagram engine** (`apps/review/dist/diagram-engine/engine.js`, which also renders a `@plannotator/review-editor` `MarkdownFilePreview` or guide overview a host embeds with the engine) reads the page's switch: `utils/diagramRemoteLoadsPolicy` is in `DIAGRAM_ENGINE_SHARED_MODULES`, and the engine build refuses its own copy. Its `mermaid.js` carries its own DOMPurify, so with the switch off the probe answers no and it renders on the fallback label pass (labels keep their words, not their pictures or colours; nothing loads). Plannotator's own review page never turns it off. Graphviz output is post-passed the same way; `@viz-js/viz` loads nothing (`stylesheet`, `image`, an HTML label's `IMG`, `URL` were tried).
- Pinned by `utils/diagramRemoteLoads.test.ts` (the default is the same config object; off, the lists, the refused keys, the re-initialize on a change; `cssLoads` and `isLocalReference` spellings; the post-pass on a label and on the sheet; every captured fixture unchanged with the option off) and in a browser, Chromium and WebKit, on an http-origin page, by `tests/e2e/diagram-remote-loads.spec.ts` (off: no request at all for each class above, Mermaid's own drawing holds nothing from another host, real diagrams and `data:` pictures draw; on: as before, and a late call reaches the next render; the hook survives a host removing DOMPurify's hooks; a bundle where Mermaid has its own DOMPurify loads nothing on the fallback; what loads before any sanitizer, in each spelling above, does load without a CSP, the CSP above stops it, and under it every such diagram draws except a picture node pointing at another host).

**Interaction (owner feedback, twice: watching the first runs, then testing the build by hand).** Click-to-select, drag-to-pan: a press that travels under the drag threshold is a click and opens the composer (so a slightly moving click still selects); one that travels further is a pan and never opens it. The threshold is pointer-type aware: `DRAG_THRESHOLD_PX` (4 px) for a mouse or pen, `TOUCH_DRAG_THRESHOLD_PX` (10 px) for a finger. **Hover targeting was removed at the owner's request** — it read as messy and fought the pan hand — so nothing highlights on a plain mouse-over; the one pre-click affordance left is the ring and label chip under the pointer while the platform modifier is held (Cmd on macOS, Ctrl elsewhere; `isModKeyHeld`), and it disarms on the modifier's release, on any other key while it is held, and on window blur, like the code review's token cards. Canvas keys (`+` `-` `0`, arrows) ignore events carrying Meta, Ctrl or Alt, so `Mod+0`, `Mod+-` and `Alt+Arrow` stay the browser's. The wheel ignores `|deltaY| < 0.1`.

**The hit layer and the priority rule.** Edges were nearly impossible to click. Measured cause (headless Chromium, `elementsFromPoint` at 20 points along every edge of a flowchart with nested subgraphs, a state, a class and an ER diagram): the ONLY thing painted over an edge is that edge's **own label** (`g.edgeLabel > foreignObject > … > p`), which covers 5–40% of every labelled edge, centred on its midpoint — exactly where a person clicks an edge; unlabelled edges were reachable at 20 of 20 points. Mermaid 12 + ELK emits ONE `g.root` even with nested subgraphs, and clusters are painted before the edge paths, so nested roots and cluster rects cover nothing. The fix is structural anyway, so it also holds for a renderer that does nest: `widenEdgeHitAreas(svg)` (exported from `utils/diagram-render`, with `DIAGRAM_HIT_ATTR`, `DIAGRAM_HIT_LAYER_ATTR`, `EDGE_HIT_STROKE_WIDTH`, `diagramHitSource`) collects one invisible hit path per edge into ONE `<g data-diagram-hit-layer>` appended LAST in the svg root. Each hit path is a bare element of the edge's tag carrying only its geometry (`d` / `x1 y1 x2 y2` / `points`), a `transform` that re-creates the ancestors' placement (every ancestor's `transform` attribute joined outermost first, plus the edge's own: an svg transform list composes left to right, so this needs no layout and runs on the detached node), `data-diagram-hit="<index>"`, `stroke: transparent`, `fill: none`, `stroke-width: 14`, `pointer-events: stroke`, the width, stroke, dash pattern and markers also set `!important` inline. It keeps NO `id`, `class`, marker, inline style or `data-*` of the edge, so a host's `[data-id="L_A_B_0"]` still matches exactly what it matched before. `diagramHitSource(hitEl)` (a WeakMap) maps one back to its visible edge. Covered: Mermaid `g.edgePaths > path`, `path.flowchart-link`, `path.transition`, `path.relation`, `path.relationshipLine`, the sequence `.messageLine0/1`; Graphviz `g.edge > path`. Because the layer sits over the nodes too, `DiagramCanvas` never trusts the topmost element: it takes `document.elementsFromPoint` at the pointer, maps hit paths to their edges, reduces each element to its addressable ancestor, and hands the candidates (topmost first) to `pickTarget`, which the viewer implements as **node, then edge, then cluster** (`useDiagramComments.pickTarget`). An edge LABEL is a target too and resolves to its edge (`g.edgeLabel` → the edge whose id its `data-id` names); the composer and the ring always land on the part's ONE element (`finder.findTarget` canonicalizes). Numbered badges and rings for existing comments are unchanged.

**A click never does nothing: the `diagram` kind.** A click that resolves no part opens the composer on the WHOLE diagram (with a draft already open it closes the draft instead): `{ kind: 'diagram', family, label: <the diagram's first source line>, sourceLine: <the source's full range, offset into the document> }`, no `id`. This covers gitGraph, pie, and any family the codec does not address. Its ring is the svg's content bounds and its badge sits top-left; it is never unanchored while the diagram renders (`findTarget` returns the svg root). The export line reads `Diagram (<family>), lines a–b`.

### 0.41.1 — the engine is lazy, and the controls are not part of the diagram

Two fixes, no API change: every export named in this section still resolves
from the same path, and a host upgrading from 0.41.0 changes nothing.

**Lazy.** 0.41.0 reached the whole engine through STATIC imports from
`components/Viewer`: `Viewer` → `MermaidBlock` / `GraphvizBlock` →
`DiagramBlock` → `DiagramPopout` and `DiagramViewer` → `DiagramSourcePane` →
CodeMirror. Any host that statically imports `Viewer` therefore shipped the
canvas, the overlay, the finders, the popout and the editor on EVERY document
read, including a markdown document with no diagram and — since no host passes
`onSave` for a fence — an editor that could never open. Three edges are now
`React.lazy`: the two block wrappers in `Viewer` (one chunk each over a shared
`DiagramBlock` chunk), `DiagramPopout` in `DiagramBlock` (loaded when Expand
is pressed, fallback `null`), and `DiagramSourcePane` in `DiagramViewer`
(loaded when the pane first opens, fallback a box with the pane's own class
list so the split never collapses). A host that imports `DiagramViewer`
directly still gets a working viewer; its pane simply arrives one chunk later.
`svgContentSize` moved to its own dependency-free module and is re-exported
from `DiagramCanvas` and the barrel, so both published paths are unchanged.
The Suspense fallback for a fence is the block's own pending state
(`components/diagram/DiagramPending`, new, exported for hosts that render
their own fence chrome), so the source fence under "Rendering diagram…" paints
once and neither wait flashes. Measured on `Viewer`'s own document-read
closure (minified, gzip): 980.3 KB → 829.4 KB, -150.9 KB. Single-file builds
inline everything and are unchanged, which is why
`components/Viewer.diagramClosure.test.ts` bundles the entry and walks its
static imports.

**Controls.** The canvas resolves a click over everything under the pointer
(`elementsFromPoint`, node → edge → cluster) because the edge hit layer sits
above the nodes. The chrome painted over the canvas is not in the svg, so that
walk stepped past it to the part behind: pressing Zoom out over a node opened
the composer on that node, and a press on the strip could start a pan. A
pointer event whose composed path contains a control surface now resolves no
target, opens no composer and starts no pan. Mark host chrome inside the
canvas with `data-diagram-control`; `button`, `[role=toolbar]`, inputs, the
composer and the source pane count without marking
(`components/diagram/diagramControls`).

**A diagram comment restored before its diagram mounts.** Making the two
block wrappers lazy opens a window in which the document has painted and a
draft has restored but no diagram exists in the DOM yet. That window was
investigated after a report of diagram comments being lost across a reload;
the report did not hold (the probe behind it never answered the "Draft
Recovered" modal and then counted an un-restored session), and the three
properties that make the window safe were already in place. They are now
pinned, because every one of them is a way to lose a comment that has no text
to fall back on:

- the highlighter skips a row carrying `diagramAnchor` outright — it is
  neither painted, attempted nor reported unanchored — including the shape
  with no quote and no `blockId` that a whole-diagram or label-less anchor
  produces (`hooks/useAnnotationHighlighter.diagramSkip.test.tsx`);
- `Viewer`'s "this document has no diagram, so nobody can resolve this row"
  report keys on the PARSE, never on what has mounted, so a lazy load does
  not flash the "Unanchored" chip on a comment that restores fine;
- the row stays listed either way, and the block claims it and paints its
  badge whenever it mounts — no second restore pass, no reload
  (`components/Viewer.diagramLazyRestore.test.tsx`, which holds the engine
  open on a gated runtime loader and asserts the panel row, the absent chip,
  then the badge).

**Migration for a host that carried the copies.** `useDiagramRender(kind, documentId, source, theme, { retryToken })` now takes the `{ colorTheme, mode }` theme and reports `error.runtimeUnavailable`; `useDiagramAnnotations` becomes the host's projection of its rows onto `comments` plus its mutation behind `onCreateComment` (the viewer half is `useDiagramComments`); `useDiagramDraft`'s `preview`/`dirty`/`stale`/`reload` semantics live in `useDiagramSourceDraft` behind `onSave` (the PATCH, `If-Match`, the query cache and the fence slice stay host-side; answer `stale` on a 412); `DiagramComposer` takes `disabledReason`/`error` instead of a `CommentingPolicy`; the canvas's `onEscape` returns `'consumed' | 'pass'` so a popout can walk the Escape ladder; arrow keys pan (`KEY_PAN_PX`, Shift ×5) in addition to `+` `-` `0`. Icons come from `lucide-react` (already a dependency).

---

## Host toolbar seams (0.43.0)

Two additive props, ruled in together by Plannotator's owner **on one
condition: each is an opt-in host capability that changes nothing for
Plannotator's own users when it is not supplied.** Plannotator is the provider
of these capabilities; it is not a product that uses them. It passes neither
prop anywhere, and `packages/editor` / `packages/review-editor` are untouched
by this release. Core is UNCHANGED at `0.25.5`, so **ui 0.43.0 publishes
alone**.

### 1. `AnnotationToolbar` `selectionActions` — the host's own commands on a selection

```ts
import type { SelectionAction, SelectionActionContext } from "@plannotator/ui/types";
// (also @plannotator/ui/utils/selectionActions)

interface SelectionActionContext {
  text: string;          // the toolbar's copy text, else the element's text
  blockId: string;       // the enclosing [data-block-id], '' on raw-HTML surfaces
  startOffset: number;   // offset of the selection inside that block's text
  endOffset: number;     // startOffset + text.length
  element: HTMLElement;  // the element the toolbar is anchored to
}

interface SelectionAction {
  id: string;
  label: string;
  detail?: string;         // dimmed second line
  icon?: React.ReactNode;  // a colored accent bar is drawn when absent
  onSelect(ctx: SelectionActionContext): void;
}
```

One toolbar button (a wand, `data-selection-actions`) opens the package's own
dropdown directly below it, in the quick-label picker's placement and chrome
(`components/SelectionActionsDropdown`: `SelectionActionsDropdown` is the list,
`FloatingSelectionActionsPicker` the portaled, viewport-clamped, flip-above
picker; rows carry `data-selection-action="<id>"` under `role="listbox"`).
Selecting an item calls `onSelect(ctx)` and closes the toolbar exactly as a
quick label does — **the package creates no annotation**; what an action means
is entirely the host's business.

- **Keyboard:** ArrowDown / ArrowUp move, Enter invokes, Escape closes the
  dropdown (and only the dropdown — the toolbar stays open). Nothing is
  preselected until the first arrow, the package-wide rule, so a stray Enter
  over an open dropdown never fires a host command. Pointer hover highlights a
  row and a click invokes it directly. While the dropdown is open, the
  toolbar's own type-to-comment and Alt+digit listeners stand down, the same
  way they do for `FloatingQuickLabelPicker`.
- **Where it sits:** the wand takes the slot the quick-labels Zap occupied and
  the Zap moves one place right (`Copy | Delete | Comment | Actions | Quick
  label | 👍 | Cancel`). Chosen over "actions to the right of the Zap" so that
  ONE geometry rule covers both host configurations: with `quickLabels: false`
  — the expected host setup — the wand sits exactly where the Zap sat, and a
  host that keeps both gets its own actions in the primary slot it opted into.
- `undefined` or `[]` renders no button at all, and the empty array is pinned
  by a test because "the host has no actions right now" is a real state.
- **The context is derived, not threaded.** `buildSelectionActionContext`
  (`utils/selectionActions`, pure) walks up from the anchor element for
  `[data-block-id]` and computes the offset by splitting the block's text on
  the selection — deliberately the same arithmetic
  `createAnnotationFromSource` uses, so an action sees the coordinates an
  annotation created from that same selection would carry. On a surface with
  no blocks (raw HTML) it degrades to `blockId: ''` and `startOffset: 0`
  (`endOffset` is then the selection's length; an HTML annotation itself
  stores `0`/`0`). The one deliberate deviation from the annotation path is
  a selection the block does not contain — one spanning two blocks — where
  the annotation path reports `blockText.length` and a host gets `0`.

### 2. `AnnotationToolbar` `quickLabels` — the opt-out switch

`quickLabels?: boolean`, default `true`. `false` hides the Zap picker button
**and** makes the Alt+digit label shortcuts inert on that toolbar (hiding the
button while leaving the keys live was the obvious bug; a test pins both). It
does not touch the one-click 👍, which is a separate affordance, and it does
not clamp editor mode — a host that persists `'quickLabel'` mode still keeps
that state out of `Viewer`, exactly as with `AnnotationToolstrip`'s
`hideQuickLabel` (0.35.0).

### 3. `CommentPopover` `mentionSource` — an `@` mention source for the composer

> **Agent tags (ui 0.53.1; opt-in, byte-identical when absent):** `MentionSource.kinds?: readonly ('user' | 'agent')[]` (default `['user']`) is the kinds `mentionMatches` offers; `MentionSource.matchDetail?: boolean` (default `true`) whether a query also matches `detail`; `MentionPerson.group?: string` makes `MentionPicker` draw each run of one group as `role="group"` (`data-mention-group`) labelled by its heading (`data-mention-group-heading`), the option ids unchanged (`<id>-option-<flat index>`); `MentionSource.renderNotice?: (tagged: readonly MentionPerson[]) => ReactNode` is drawn under the composer field in both `CommentPopover` layouts. The Plannotator Inbox uses all four to tag agent sessions in a file comment. `mentionGroups(people)` (`components/MentionPicker`) is the run splitter, exported for a host that draws its own grouped list.

> **0.43.2 additions (opt-in, byte-identical when absent):** `MentionSource.heading?: string | null` draws one non-selectable heading row (`data-mention-heading`, e.g. "People in this workspace") above the list; `MentionPerson.avatar?: { url?, initials?, tint? }` draws an avatar (`data-mention-avatar="image" | "initials"`) before the label — an `<img>` when `url` is set, else `initials` (defaulting to the label's first letter) on a disc tinted with `tint` (any CSS color; absent means the muted surface). Neither the grammar, the keyboard state machine, `onMentionsChange`, `onPickBlocked` nor `Annotation.mentions` changes.

```ts
import type { MentionPerson, MentionSource } from "@plannotator/ui/types";
// (also @plannotator/ui/utils/mentions)

interface MentionPerson {
  readonly id: string;                    // opaque host id, reported back verbatim
  readonly kind: "user" | "agent";        // agents are never taggable in a comment
  readonly label: string;
  readonly detail: string | null;         // right-aligned hint (an email, "Agent")
  readonly canOpen: boolean;              // host access data; see onPickBlocked
}

interface MentionSource {
  readonly people: readonly MentionPerson[];
  readonly emptyNotice?: string | null;                     // honest-empty row
  readonly heading?: string | null;                         // 0.43.2: heading row above the list, absent → none
  readonly onMentionsChange?: (ids: readonly string[]) => void;
  readonly onPickBlocked?: (person: MentionPerson) => void;
}
```

This is the shape the host's own reply box already uses (`MentionPerson` is
copied field for field from its `plannotator/mention-extension.ts`), so the
host fills `people` from its existing candidate hook and nothing has to be
mapped. The **package owns the typing rules and the picker**; the host owns
the people and what a mention means.

- **The grammar is ported, not reinvented** (`utils/mentions`, pure, unit
  tested): the same `MENTION_QUERY_RE = /@[\w .-]*$/`, the same word-boundary
  guard that makes `a@b.com` never open a menu, the same users-only /
  not-already-tagged filtering on label OR detail, the same `@Label ` insertion
  with the caret after it, the same `sanitizeMentionLabel`, and the same
  surviving-token rule — deleting a token untags that person, so the body and
  the reported ids can never disagree about who was named.
- **The picker** (`components/MentionPicker`) is portaled and `position:
  fixed`, measured from the textarea's rect, above it by default and below
  when there is not 196px of headroom — the composer card clips its own box,
  so a menu positioned inside the textarea's wrapper is cut off. `role=
  "listbox"` with `data-mention-picker`, rows `data-mention-option="<id>"`, the
  empty notice `data-mention-empty` (one non-selectable row; with `people: []`
  and no notice the menu simply stays closed).
- **Keyboard** (`hooks/useMentionAutocomplete`, modelled on
  `useSkillReferenceAutocomplete` and living in the same textarea beside it —
  `handleKeyDown` offers the event to the skill hook first, then this one):
  nothing is preselected, so Enter is a newline and Tab leaves the field until
  an arrow engages a row; ArrowDown from none lands on the first row, ArrowUp
  on the last; a mouse pick uses `mousedown` + `preventDefault` so it beats the
  blur. **One deliberate difference from the `/` and `$` trigger:** the arrows
  engage this menu even on a bare `@`, and Escape closes it whenever it is
  visible. `$` and `/` are ordinary prose characters whose menu must yield the
  arrows back to caret navigation; `@` at a word boundary is an unambiguous tag
  gesture, and typing `@` then ArrowDown is how the host's own reply box
  behaves.
- **`onPickBlocked` is the no-access rule.** When a `canOpen: false` person is
  picked AND the host supplied `onPickBlocked`, the handler fires and
  **nothing is inserted** (the host shows its own no-access dialog). Without
  the handler such a person inserts like anyone else — the package never
  renders a disabled row it cannot explain. Both branches are pinned by tests.
- **The ids reach the host two ways.** `onMentionsChange(ids)` fires on every
  text change with the surviving ids, and `onSubmit` gained an optional THIRD
  argument: `onSubmit(text, images?, mentions?)`. The third argument is passed
  **only when `mentionSource` is supplied** — without one the call is the
  two-argument call it has always been (`arguments.length === 2`, pinned).
  Hosts can use either; `onMentionsChange` alone is enough for a host that
  keeps its draft state outside the popover.
- Nothing is wired to Plannotator data: there is no mention provider in this
  repo, and `configurePlannotatorUI` gains no seam for one. A host passes the
  prop where it renders the composer, the `HtmlViewer` / `Viewer` pattern.

### Threading points

- `AnnotationToolbar` (`selectionActions`, `selectionActionsIcon`, `quickLabels`) — the props live here.
- **ui 0.45.2 (registry default):** `SETTINGS.reviewPanelView.defaultValue` is now `'tree'` (was `'sections'`). `configStore.ensureLoaded` seeds registry defaults into the host's `storageBackend`, so a host that never persisted a panel view now seeds `tree`; a persisted value still wins. No API change. Plannotator removed its first-run review setup dialog in the same change (#1587). `selectionActionsIcon?: React.ReactNode` (0.43.1) is the glyph on the wand button, forwarded by `Viewer` (both toolbars) and `HtmlViewer`; absent → the package's own wand, which 0.43.1 also simplified to one thick diagonal with a single star (the six-spark glyph read as noise at 16px). Name, `data-selection-actions`, size and behavior of the button are untouched either way.
- `Viewer` forwards both to BOTH of its toolbars (the text-selection toolbar
  and the code-block hover toolbar).
- `HtmlViewer` forwards `selectionActions` to its selection toolbar. It does
  not take `quickLabels`: that surface is already `commentOnly`, which hides
  the Zap and the Alt+digit keys outright.
- `plan-diff/PlanCleanDiffView` mounts a toolbar too and is deliberately NOT
  threaded: it is a Plannotator-only surface (the plan-version diff) and is not
  on the supported-import list. Ask if a host needs it.
- `CommentPopover` (`mentionSource`). `Viewer` does NOT forward it: the viewer
  owns several composers and a per-composer decision belongs to the host that
  renders them. Ask if you would rather pass it once on `Viewer`.
  **Answered in 0.43.1 — both viewers now forward it; see the next section.**

### The no-op guarantee, and how it is pinned

With neither prop supplied, the rendered DOM of both components is **byte-for-byte
what `origin/main` renders**: the same components were mounted on the base commit
and on this branch in the same harness and their `outerHTML` diffed to zero
(`.annotation-toolbar` + `[data-comment-popover]`, 6376 bytes each, identical).
On top of that, committed tests pin the structure rather than a snapshot:
the default toolbar's button set and order (`Copy, Delete, Comment, Quick
label, Looks good, Cancel`), the absence of `[data-selection-actions]` and of
the picker, the exact attribute list on the Zap button, and — for the composer —
that typing `@` opens nothing and that submit stays a two-argument call.
`useMentionAutocomplete` with no source registers no listener, opens no menu
state and returns one frozen empty id array; `AnnotationToolbar` renders no
extra element and spreads no extra attributes.

Tests: `utils/mentions.test.ts` (11, DOM-free),
`components/AnnotationToolbar.selectionActions.test.tsx` (8, DOM-gated),
`components/CommentPopover.mentionSource.test.tsx` (11, DOM-gated).

## `mentionSource` on the viewers (0.43.1)

0.43.0 left `mentionSource` on `CommentPopover` alone, with an open question
("ask if you would rather pass it once on `Viewer`"). The answer is yes, so
0.43.1 threads it one level up and gives the picked ids somewhere to land.
Same ruling as 0.43.0: an opt-in host capability that changes nothing for
Plannotator's own users when it is not supplied. `packages/editor` and
`packages/review-editor` are untouched by this release; core is UNCHANGED at
`0.25.5`, so **ui 0.43.1 publishes alone**.

### 1. The prop

`Viewer` and `HtmlViewer` each gain `mentionSource?: MentionSource` — the same
type, unchanged, from `@plannotator/ui/types` (also `utils/mentions`) — and
each forwards it to EVERY comment composer it mounts:

- `Viewer` → the text-selection composer (`useAnnotationHighlighter`'s) and the
  global / code-block one.
- `HtmlViewer` → the pinpoint (selection) composer and the global one.

A host that wants mentions on a surface passes one prop instead of reaching
into the viewer's composers. Passing it directly to a `CommentPopover` you
mount yourself still works and is unchanged.

Deliberately NOT threaded: `plan-diff/PlanCleanDiffView`, `CodeFilePopout` and
`goal-setup/GoalSetupSurface` mount composers too, but they are Plannotator-only
surfaces off the supported-import list — the same line 0.43.0 drew for
`selectionActions`. Ask if a host needs one.

### 2. `Annotation.mentions` — where the ids go

```ts
interface Annotation {
  // …
  mentions?: readonly string[];   // opaque host ids, additive
}
```

`onSubmit(text, images?, mentions?)` used to stop at the viewer: the third
argument was received and dropped. It now rides onto the annotation the viewer
hands `onAddAnnotation`, on every creation path behind those composers
(`createAnnotationFromSource`, `createAnnotationFromMathSource`, the code-block
path, both global comments, and the HTML pinpoint comment).

**The presence rule** is the whole no-op guarantee, so it is worth stating
exactly: the key exists only when a `mentionSource` was supplied AND at least
one id survived to submit. No source → no third argument → no key. A source
whose tokens the author deleted before submitting → `[]` from the composer →
still no key, never an empty array. Every write is a conditional spread
(`...(mentions && mentions.length > 0 ? { mentions } : {})`), not `mentions,`,
because the bare shorthand would put the key on the object with an `undefined`
value and `'mentions' in ann` would start answering true for Plannotator.

The ids are opaque to the package. Mapping one to a person, notifying them, or
rendering an avatar is entirely the host's business — `MentionPerson.id` is
reported back verbatim, exactly as it was handed in.

### 3. What the field does NOT touch

An id from a host's directory means nothing outside that host, so the field
stays out of everything Plannotator produces:

- **Export.** `exportAnnotations`, `exportAnnotationEntry` and
  `exportLinkedDocAnnotations` never print it: an annotation carrying
  `mentions` exports byte-identically to the same annotation without it
  (`utils/parser.mentions.test.ts`). The readable `@Label` token is in the
  comment body, which is what the coding agent reads.
- **Share links.** Dropped exactly like `htmlAnchor`, `elementContext` and
  `diagramAnchor` — the compact tuple format never carried extra fields, and a
  round trip restores `mentions: undefined` (pinned in
  `utils/sharing.multiTarget.test.ts`).
- **External annotations.** `POST /api/external-annotations` builds its rows
  from an explicit field list and `PATCH` from an allowlist, so a `mentions`
  key on the wire is dropped as any unknown key is. No change was needed in
  `@plannotator/core/external-annotation`, in either runtime.
- **The feedback archive.** `packages/shared/feedback-archive.ts` copies named
  fields into its record; `mentions` is not one of them and never reaches
  `index.jsonl` or a sidecar. No change needed.
- **Drafts** carry it for free (annotations are opaque JSON to the draft
  transport), which is the behavior a host wants: a restored draft still knows
  who was named.

### 4. Edit and reply paths

There is none to thread in these two viewers: both `Viewer` composers and both
`HtmlViewer` composers are CREATION composers. Editing an existing comment
happens in `AnnotationPanel`'s card, a plain textarea that has never had an
`@` picker and takes no `mentionSource`; replies (`inReplyTo`) are created by
the WebMCP catalog, not by a composer. So no annotation's `mentions` is
rewritten after creation by this package — a host that edits a comment owns
the field from then on. If you want the panel editor to pick people too, that
is a separate prop on `AnnotationPanel` and worth asking for.

### No-op guarantee, and how it is pinned

With no `mentionSource`, both viewers mount the composers they always did, no
`@` listener is registered, no picker DOM exists, and the annotation object
handed to `onAddAnnotation` has no `mentions` key at all (`'mentions' in ann`
is false, asserted rather than `toBeUndefined()` — the difference between the
conditional spread and the bare shorthand is invisible to the latter).

Tests (both DOM-gated, both in `tests/dom-test-list.txt`):
`components/Viewer.mentionSource.test.tsx` (5) drives the real Viewer — the
selection composer through the Vim toolbar's type-to-comment gesture and the
global composer through its button — and
`components/html-viewer/HtmlViewer.mentionSource.test.tsx` (3) drives the real
HtmlViewer through a bridge pinpoint message and its global button. Plus the two DOM-free pins in
§3 above.

## Mention token chips in the composer (0.44.0)

0.43.0-0.43.2 gave the composer an `@` picker; the token it inserted was
then plain text in the textarea. 0.44.0 paints it as a **chip**, so a tag
looks the same in the picker row, in the input, and in the comment the host
posts. Same ruling as the three releases before it: an opt-in host
capability that changes nothing for Plannotator's own users when it is not
supplied. `packages/editor` and `packages/review-editor` are untouched; core
is UNCHANGED at `0.25.5`, so **ui 0.44.0 publishes alone**.

### One overlay, two sources (the refactor)

`ComposerTextarea` already used exactly the right technique for skill
references: a mirrored, aria-hidden overlay rendered BEHIND a
transparent-text textarea (a textarea cannot style substrings), sharing the
font/padding/wrapping metrics and mirroring scroll, with `.pn-ref-composing`
hiding it during IME composition. Chips do not add a second overlay — two
mirrored layers could never stay pixel-aligned with each other, and only one
of them could own the scroll sync. Instead the overlay became a TOKEN
HIGHLIGHT LAYER fed by a merged list of ranges, and it turns on when EITHER
source is active.

The range computation moved out of the render loop into
`utils/composerTokens` (pure — no DOM, no styling, no React):

- `skillTokenRanges(tokens)` — today's positioned occurrences, unchanged.
- `mentionTokenRanges(text, people)` — every occurrence of each surviving
  person's readable `@Label` token.
- `mergeTokenRanges(text, groups)` — `groups` in priority order; drops
  ranges outside `[0, text.length)` and empty/inverted ones, then keeps
  earlier `start`, longer at the same start, earlier group at the same start
  and length, and drops anything beginning inside a range already kept.
  Nothing nests, so the overlay stays a flat sequence of spans.

With a single skill source this reproduces the pre-refactor loop exactly
(which dropped a token whose `start` fell behind the cursor or whose `end`
ran past the text). The component keeps the Tailwind classes and the `data-*`
attributes in `renderTokenSpan`, both so the class scanner still sees them
and so the metric rule below is read with the classes it governs.

### The chip

A chip is painted only for a person the author PICKED whose token still
survives — `useMentionAutocomplete` now also returns those survivors as
`mentions` (frozen-empty with no source, the same treatment `mentionIds`
gets), so the ranges come from the mention id model and never from a regex
over arbitrary `@words`. Editing one byte of a token un-chips it in the same
render that drops the id from `onMentionsChange`, so a chip follows the body
rather than a stale pick. The one case where the chips and the reported IDS
can still part company is the prefix case in the limitations below, which
the chips inherit rather than introduce.

```
<span data-mention-token="user_1" data-mention-kind="user" class="…">@Marcus Chen</span>
```

- `data-mention-token` is the opaque host id; `data-mention-kind` carries
  `MentionPerson.kind` verbatim — the host's styling hook. Know what that
  means today: the picker offers USERS ONLY (`mentionMatches` drops every
  person whose `kind !== 'user'`), so only a user can be picked, only a user
  can be tagged, and the attribute only ever reads `user`. `agent` is the
  reserved value for the day agents become taggable — a host rule for
  `[data-mention-kind="agent"]` matches nothing until then.
- `MentionSource.tokenClassName?: string` (new, optional) is appended to the
  span verbatim for a host that wants its own look.
- The package default is `text-primary bg-primary/15` and a 3px radius —
  the skill-reference treatment one shade stronger, so the two token kinds in
  one overlay read as siblings. Deliberately no ring: every class it uses is
  one the package already emitted, so a host's generated CSS is unchanged
  (and so is the portable guide viewer's bundle — `guide-viewer-manifest.ts`
  needed no regeneration, which is why core is untouched).

**THE METRIC RULE (and it is the host's too).** A chip may change COLOR,
BACKGROUND, BORDER-RADIUS, BOX-SHADOW and TEXT-DECORATION only. Padding,
margin, border width, font-weight, letter-spacing and font-size all move a
glyph, and the overlay's glyphs must coincide with the textarea's own layout
or the caret drifts away from the text it is painting. A pill's horizontal
breathing room is faked with `box-shadow: 0 0 0 Npx <background>`, which
paints without occupying space — that is the way to a pill look through
`tokenClassName`, and the reason the rule bans padding rather than the
appearance.

### What did NOT change

The overlay exists for the whole life of a mention composer, not only once
somebody is tagged, so the first pick never swaps the textarea element under
the caret. IME composition, scroll sync, the resize gutter, the placeholder,
the `/` + `$` skill autocomplete and its menu, the Alt-typing path, drafts
(`initialDraft` / `draftKey`), image attachments and `Mod+Enter` submit are
all untouched, and `onSubmit(text, images?, mentions?)` is the same call.
`Viewer` and `HtmlViewer` needed no change at all: they already forward
`mentionSource` (0.43.1), and the chips are inside the composer it reaches.

Three inherited limitations are worth stating rather than fixing here:

- **Two people whose labels sanitize to the same token** are
  indistinguishable in a plain-text body, so the FIRST of them listed owns
  every occurrence of it. That is the same first-match rule
  `survivingMentions` already applies to the ids; it renders and never
  throws.
- **A restored draft has no chips** until the author picks again, because
  the survivors come from the picks made in THIS composer — exactly the same
  reason `onMentionsChange` reports `[]` for a restored draft today (0.43.x
  behavior, unchanged). It reports no STALE ids either: a reopened draft
  starts with nobody tagged, so the chips and the ids agree on "none".
- **A label that is a prefix of another label** (`Ann` and `Anna Lee`, both
  picked): the CHIPS are right — longest-wins means `@Anna Lee` is painted
  whole and is never half-covered by an `@Ann` chip. The IDS are the loose
  end: delete `@Ann` from a body that still reads `@Anna Lee` and
  `survivingMentions` keeps reporting Ann, because it asks
  `text.includes('@Ann')`. So the id list can outlive the chip. That is
  0.43.x behavior in `survivingMentions`, unchanged here — the chips only
  make it visible. *(Fixed later: an occurrence of `@Ann` that is the start
  of a longer TAGGED token (`@Anna Lee`, with Anna Lee picked) belongs to that
  token, so deleting `@Ann` untags Ann while `@Anna Lee` stays. Nothing else
  changed: whatever follows a token (`@Ann2`, `@Annさん`, `@Anns`) it still
  counts, as it did.)*

### The no-op guarantee, and how it is pinned

The same components were mounted on `origin/main` and on this branch in one
harness and their `outerHTML` diffed:

- **No `mentionSource`, no `skillReferences`:** the composer is
  byte-identical — 3192 bytes, and the same `addEventListener` and
  `setTimeout` counts (287 / 1 in that harness). No overlay element exists
  at all.
- **`skillReferences` only:** the popover (4821 bytes) and the overlay
  itself (634 bytes) are byte-identical, same listener and timer counts
  (150 / 1). `data-skill-ref-overlay="true"` is written only when
  `skillReferences` is on, so a skill composer's overlay keeps the exact
  attribute list it had; a mentions-only overlay is found by its
  `data-pn-mobile-editable-mirror` attribute instead.
- A mention composer's overlay costs exactly one extra listener (the
  textarea's `scroll`, which is what mirrors the layer) — the same one a
  skill composer has always paid.
- **The portable guide viewer's build is byte-identical** (`viewer.*.js` and
  `viewer.*.css` hashes and their SRI unchanged against `origin/main`), so
  `packages/core/guide-viewer-manifest.ts` is in sync and core is untouched.
  That is also why the default chip reuses classes the package already
  emitted instead of introducing one.

**Real-browser metric proof** (headless Chromium, throwaway Vite harness):
typing `Nice catch @ma`, picking Marcus and continuing to type, the chip's
bounding rect and the textarea's own text run for that token agree to
**0.000px** on both axes and in width — at 420px and 1200px, on a wrapped
line (3 lines above it) and with the textarea scrolled (`scrollTop` 40) —
and the caret x after the token is **0.016px** from the span's end.

Tests: `utils/composerTokens.test.ts` (16, DOM-free) and
`components/CommentPopover.mentionChips.test.tsx` (11, DOM-gated, in
`tests/dom-test-list.txt`).

## Annotation card header slot and mentions on the edit box (0.45.0)

0.43.1 closed with an open question: "Editing an existing comment happens in
`AnnotationPanel`'s card, a plain textarea that has never had an `@` picker…
If you want the panel editor to pick people too, that is a separate prop on
`AnnotationPanel` and worth asking for." It was asked for, so 0.45.0 adds it —
together with the header twin of the panel's existing `renderCardFooter`.
Same ruling as the four releases before it: opt-in host capabilities that
change nothing for Plannotator's own users when they are not supplied.
`packages/editor` and `packages/review-editor` have ZERO source diff in this
release; core is UNCHANGED at `0.25.5`, so **ui 0.45.0 publishes alone**.

### 1. `renderCardHeader` — the twin of `renderCardFooter`

```ts
renderCardHeader?: (annotation: Annotation) => React.ReactNode;
```

Rendered inside each plan-annotation card's HEADER row — the row carrying the
type word, the `diff` / page / `Unanchored` chips and `author · time` — after
the timestamp and before the built-in edit/delete cluster, which keeps the
right edge on its `ml-auto`. That is the slot for a status stamp (resolved,
needs reply, a reviewer badge); the footer remains the slot for reply and
resolve UI.

It follows the footer's contract line for line:

- The wrapper is `[data-annotation-card-header="true"]` (the footer's
  `[data-annotation-card-footer="true"]` spelled for the header — the attribute
  the host queries and styles), and it stops `click` and `keydown`
  propagation, so interacting with your stamp never selects the card.
- **It renders under `readOnly`**, exactly as the footer does and for the same
  reason: the contents are host-owned and a stamp is a read affordance. The
  built-in mutation affordances stay hidden.
- In the All-files grouped view it rides the OPEN document's cards only
  (`group.isCurrent`), the footer's rule — a slot built from the open
  document's state has nothing to say about another document's card.
- Returning `null` / `undefined` / `false` for a card renders no wrapper for
  that card. Omitting the prop renders no wrapper anywhere: there is no empty
  container to lay out or style around.
- The header row is ONE non-wrapping flex line shared with the type word, the
  `diff` / page / `Unanchored` chips and the timestamp. The wrapper is
  `min-w-0` and shrinks, but a host node that cannot shrink will overflow
  toward the built-in actions rather than wrap — keep the stamp compact, or
  give it its own truncation.

**Not on `CodeAnnotation` cards.** `CodeAnnotationCard` (the review-editor
shape) takes no `renderCardFooter` either, so neither new prop was threaded
into it; mirroring the footer is the rule. Ask if a host needs both there.

### 2. `mentionSource` — the `@` picker on the card's edit box

```ts
mentionSource?: MentionSource;   // the same type, unchanged, from 0.43.0
```

Supplied on the panel and threaded to every plan-annotation card, it gives the
card's EDIT textarea the same `@` machinery `CommentPopover` has:
`useMentionAutocomplete` over the host's `people`, the portaled `MentionPicker`,
the same grammar (`@` at a word boundary, never inside `a@b.com`), the same
no-preselection keyboard rule (Enter is a newline until an arrow engages a
row), the same `onMentionsChange`, and the same `onPickBlocked` no-access
behavior (a blocked pick inserts NOTHING and the host shows its own dialog).

**Key order at the textarea.** The menu is offered the key FIRST, then the
card's own handlers run only if it did not consume the event:

- `Escape` while the menu is open closes the MENU (the hook consumes it and
  stops propagation). A second `Escape` cancels the edit, as it always did.
- `Enter` with a row arrowed to inserts that person. `Enter` with nothing
  active is untouched — still a newline.
- `Mod+Enter` is never consumed by the menu (the hook declines any event
  carrying a modifier), so save still saves.

ARIA follows `CommentPopover`: `aria-autocomplete="list"` and
`aria-haspopup="listbox"` exist only when a source is supplied,
`aria-controls` / `aria-owns` only while the menu is open, and
`aria-activedescendant` only while a row is active. With no source all five
resolve to `undefined`, so the rendered attribute list is the one the edit box
has always had.

### 3. The save rule

`handleSaveEdit` called `onEdit({ text })`. It now calls:

```ts
if (mentionSource && mentions.length > 0) onEdit({ text: editText, mentions });
else onEdit({ text: editText });
```

which is the presence rule the creation composers already keep, one level
down: **the key exists only when a source was supplied AND at least one id
survived to save.** Never `mentions: []`, never the key with an `undefined`
value — an untouched or pick-less edit calls `onEdit({ text })` byte for byte
as it did in 0.44.0, so it can never wipe tags the annotation already carries.
`source.onMentionsChange` fires from the hook exactly as it does in the
composer, which on this surface means it reports `[]` once when the editor
OPENS, before any pick: it is the live state of this edit session, not the
annotation's stored `mentions`. Only `onEdit` is authoritative — a host that
mirrors `onMentionsChange` into its own record must not treat that opening
`[]` as a clear. The Save BUTTON and `Mod+Enter` go through the same call.

**"This edit session" is literal.** The edit box was extracted into
`AnnotationEditComposer`, mounted only while a card is in edit mode, so the
hook's tagged-people state lives and dies with one session: reopen the editor
and nobody is picked, and a save with no new pick is `{ text }` again — even
if the previous session's `@Label` token is still sitting in the body. That is
the conservative direction (the host owns `mentions` from then on, 0.43.1 §4),
and it is the same reason a restored draft starts with nobody tagged.

### 4. No chips in the edit box (known difference, and the follow-up)

A picked token renders as a CHIP in `CommentPopover` (0.44.0) and as plain
text here. The chip layer is `ComposerTextarea`'s mirrored, aria-hidden
overlay behind a transparent-text textarea, with scroll mirroring and IME
handling; the card's edit box is a plain `<textarea>` with its own sizing and
classes. Duplicating that overlay for one more textarea is exactly the "two
mirrored layers" mistake 0.44.0 avoided.

**Named follow-up: move the card's edit box onto `ComposerTextarea`.** That is
the one change that gets chips here without a second overlay, and it is a
visible change to a surface Plannotator itself renders — a separate PR with
its own no-op argument, not a rider on a seam release.

Everything else about mentions is inherited unchanged and documented in the
0.43.x / 0.44.0 sections above, including the three limits: two labels that
sanitize to the same token, a restored draft reporting no ids, and a label
that is a prefix of another label.

### 5. One internal module, not a new seam

`components/MentionAutocomplete.tsx` (`MentionAutocompleteMenu` +
`mentionActiveOptionId`) is the glue between a `useMentionAutocomplete` result
and `MentionPicker` — the id→index lookup, the no-op hover and the
`aria-activedescendant` string. It exists so the third mount did not become a
third verbatim copy of the same fifteen lines; `CommentPopover`'s two mounts
were moved onto it in the same change, with no DOM difference (proven below).
It is **internal**: it is not on the supported-import list and hosts never
touch it — they pass `mentionSource`.

### The no-op guarantee, and how it is pinned

The same components were mounted on `origin/main` and on this branch in one
harness and their `outerHTML` diffed, with `addEventListener` and `setTimeout`
counts taken across each mount. With NEITHER new prop supplied, all six are
byte-identical with identical counts:

| scenario | bytes | listeners | timers |
| --- | --- | --- | --- |
| empty panel | 733 | 140 | 0 |
| nine cards (comment, deletion, global, quick label, external `source`, unanchored, `inReplyTo` reply, a card with `renderCardFooter`, a `diffContext` card) | 17543 | 141 | 0 |
| the same panel `readOnly` | 7854 | 141 | 0 |
| a card in EDIT mode | 18586 | 142 | 0 |
| the All-files grouped view (two document groups) | 19629 | 141 | 0 |
| `CommentPopover` (the module the glue refactor touched) | 3130 | 286 | 1 |

The edit-mode row is the one that matters for the hook: mounted with
`source: undefined`, `useMentionAutocomplete` registers no listener, opens no
menu state, returns the frozen empty id array, and the picker renders nothing —
one extra listener would have shown up as 143.

On top of the diff, committed tests pin the structure rather than a snapshot:
with neither prop there is no `[data-annotation-card-header]` on any card, the
edit textarea carries none of the five mention ARIA attributes, typing `@`
opens nothing, and `onEdit` is called with an updates object whose key list is
exactly `['text']`.

Tests (both DOM-gated, both added to `tests/dom-test-list.txt`):
`components/AnnotationPanel.cardHeader.test.tsx` (6) and
`components/AnnotationPanel.editMentions.test.tsx` (10).

## Discovered model catalogs (0.46.0, core 0.25.6) — BREAKING for hosts

Claude and Codex model lists are no longer hand-maintained in `@plannotator/ui`. They come from the installed CLIs through the Ask AI provider (`/api/ai/capabilities?activate=<id>`), in the shared `CatalogModel` shape from the new `@plannotator/core/model-catalog` subpath, with one small static fallback per provider (`CLAUDE_FALLBACK_MODELS`, `CODEX_FALLBACK_MODELS`). A host that imported any of the following must switch:

| Removed | Use instead |
| --- | --- |
| `@plannotator/ui/utils/codexModels` (the whole module: `CODEX_MODELS`, `CODEX_EFFORT_LABELS`, `codexReasoningOptions`, `clampCodexReasoning`) | `useModelCatalogs(capabilities)` for the live list, `effortSelectOptions` / `resolveEffortChoice` / `EFFORT_LABELS` from `@plannotator/core/model-catalog` |
| `CLAUDE_MODELS`, `CLAUDE_EFFORT`, `TOUR_CLAUDE_MODELS`, `CODEX_MODELS`, `codexReasoningOptions` exports of `components/AgentsTab` | the same catalog helpers (`modelSelectOptions`, `effortSelectOptions`) |
| `sanitizeCodexPerModel`, `migrateCodexSection` from `hooks/useAgentSettings` | nothing: saved picks now resolve at read time with `resolveModelChoice` |

Behaviour changes a host may notice:

- `DEFAULT_CODEX_MODEL` (and the tour/guide Codex defaults) are now `''`, meaning "the model the Codex list marks default"; `DEFAULT_CLAUDE_MODEL` is `'opus'` (was `'claude-opus-5'`).
- `useAgentSettings(catalogs?)` takes the catalogs and returns EFFECTIVE (resolved) model/effort values; called without catalogs it returns the saved values unchanged, as before.
- `AIProviderModel` is now an alias of `CatalogModel` (adds optional `resolvedId`, `fastMode`); `resolveAIModelForProvider` uses the shared resolver, so a stale pinned id keeps its model family instead of snapping to the provider default.

## Forge-aware `#123` / `@user` links (additive; #1596; published in core 0.25.6 / ui 0.46.x)

Bare `#123` and `@user` in a document used to link to github.com whenever `githubRepo` held a slash, so GitLab and GitHub Enterprise repos got links to the wrong forge. `InlineMarkdown` (and every block component that forwards `githubRepo`: `BlockRenderer`, `RenderedMarkdown`, `TableBlock`, `TablePopout`, `AlertBlock`, `Callout`, `proseBody`) gains an optional `repoHost?: string` beside it; `Viewer` passes `repoInfo.host`. The rule is the new `@plannotator/core/forge-refs` subpath (`forgeRefLinks`, `classifyForgeHost`, `normalizeForgeHost`). The host is normalized first: lowercased, port dropped, `www.github.com` / `ssh.github.com` / SSH aliases starting `github.com-` folded to `github.com` and `altssh.gitlab.com` to `gitlab.com`; a host that is not a plausible DNS name (no dot, brackets, `@`, a dotless SSH alias) counts as absent. Then a github host (`github.com`, `github.*`) links to `https://<host>/<path>/issues/N`, a gitlab host (`gitlab.com`, `gitlab.*`, `*.gitlab.*`) to `https://<host>/<path>/-/issues/N`, users to `https://<host>/<user>`, and any other host renders the ref as an unlinked span. **A host that passes no `repoHost` (or an implausible one) keeps the old github.com links**, so nothing changes until it opts in. Because ui imports a new core subpath and `@plannotator/ui` pins `@plannotator/core` EXACTLY (currently `"0.25.6"`), the core version bump and ui's pin must move together in the same release: bump core, set ui's `@plannotator/core` dependency to that same version, `bun install`, then publish `core` first and `ui` second. A ui built against this code on the old core pin would import a `forge-refs` subpath the pinned core does not ship.

## Guided Review generation in core (core 0.25.6, published, additive)

Core-only; `@plannotator/ui` imports none of it, so ui's exact `0.25.6` pin is unchanged. The pure half of Guided Review generation moved verbatim from the private `@plannotator/server` (`packages/server/guide/guide-review.ts`, which re-exports every name) so a host such as Workspaces generates guides with Plannotator's exact prompt and holds the output to the same coverage rule. All three subpaths are browser-safe and zero-dependency:

- `@plannotator/core/guide-prompt`: `GUIDE_REVIEW_PROMPT` (the organizer methodology), `GUIDE_SCHEMA_JSON` (the output JSON schema, as a string), `buildGuideUserMessage(patch, diffType, options?, prMetadata?, changedFiles?)`, `validateGuideOutput(raw, changedFiles)`, `GUIDE_NO_SECTIONS_ERROR`, the sanitizers `sanitizeGuideSection` / `sanitizeGuideSections` / `sanitizeUnplacedFiles`, and the types `GuideChangedFile` and `GuidePromptPRMetadata` (`{ url, baseBranch }`, structural, so a full GitHub/GitLab `PRMetadata` is accepted).
- `@plannotator/core/review-prompt` (what `buildGuideUserMessage` frames a local diff with): `getLocalDiffInstruction`, `buildWorkspacePromptContextLines`, and the types `LocalDiffInstruction`, `WorkspaceReviewPromptContext`, `WorkspacePromptRepoContext`, `WorkspaceChildVcsType`.
- `@plannotator/core/diff-type`: the `DiffType` union (including jj's `jj-commit:<id>`) plus `parseCommitDiffType`, `parseJjCommitDiffType`, `jjCommitRevset`, `commitFamilyId`, `parseWorktreeDiffType`, `JJ_TRUNK_REVSET`, `jjLineBaseRevset`, `jjCompareTargetRevset`, `parseRemoteBookmark`, `BARE_HEX_SHA_RE` (moved from `packages/shared/review-core.ts`, which re-exports them).

The guide chain's engine plumbing (Claude/Codex/marker commands, output parsing, `composeGuideMethodology`, sessions) stays in the server. It ships in core 0.25.6 alongside what that unpublished version already carries; ui needs no change for it.

## Host link widgets (0.47.0, core 0.25.7)

Additive. `components/MarkdownEditor` re-exports the engine's new link seam beside `wikiLinks`: `linkWidgets(...specs: LinkWidgetSpec[]): Extension`, `refreshLinkWidgets: StateEffectType<null>`, and the types `LinkWidgetSpec` (`{ match(link: LinkWidgetLink): WidgetType | null }`) and `LinkWidgetLink` (`{ url; text; title?; from; to }`). They are the engine's own objects (identity pinned by `MarkdownEditor.linkWidgets.test.tsx`); hosts import them from `@plannotator/ui/components/MarkdownEditor`, never from `@plannotator/atomic-editor`.

- **What it does.** For a single-line `[text](url)` link the inline preview would draw with its syntax hidden, the engine asks each registered spec in order; the first non-null widget replaces the whole link range (no link mark, no hidden `[` / `](url)` replaces, no open-in-new-tab icon beside it). `null` keeps the engine's link. Revealed links, multi-line links, reference / autolinks / wiki links, links inside tables and links wrapping an image are never offered. A spec that throws is logged once and skipped.
- **The reveal rule stays the engine's.** Caret inside, overlapping selection, focus, the pointer-press freeze and `MarkdownDiff` changed ranges decide when the raw bytes show, exactly as for a normal link, so a widget comes and goes when the hidden syntax would. The source text is never changed.
- **`match` runs on every rebuild** (selection, focus, document change): synchronous, no side effects, and implement `eq` on the widget so an unchanged widget keeps its DOM. Do not `preventDefault` on `mousedown` in the widget: it blocks a drag selection that starts on it.
- **Refreshing.** When a spec's answer changes without a document edit (a record arrives after mount), dispatch `view.dispatch({ effects: refreshLinkWidgets.of(null) })`. It changes no text, adds no history entry and sends nothing through collab bindings; during a held pointer press the rebuild waits for the release.
- **Composition.** `linkWidgets(spec)` goes in the same stable `extensions` array as `wikiLinks`, captured once per `documentId`. Several `linkWidgets(...)` extensions concatenate in extension order.

**Dependency note:** 0.47.0 requires `@plannotator/atomic-editor ^0.9.0` (adds the seam) and `@plannotator/markdown-editor ^0.5.0` (widens its engine peer to `^0.8.0 || ^0.9.0`). A host that pins either exactly (e.g. through package-manager overrides) must move both pins with the ui bump. Plannotator's own apps pass no `linkWidgets`, so their editor is unchanged.

Also new in 0.47.0 (all additive, all no-op for a host that passes nothing):

- **`useCodeAnnotationDraft` `persistViewedFiles?: boolean`** (default `true`, #1632). `false` leaves viewed-file state out of the draft: autosave omits `viewedFiles` / `autoViewSuppressed`, an empty-annotations session with only viewed files counts as empty, the restore banner ignores viewed counts, and `restoreDraft()` returns empty viewed lists. For hosts that persist review progress on their own (Plannotator's review app now does, server-side).
- **Model source hint** (#1616). New module `components/ModelSourceHint` (`ModelSourceHint`, `modelSourceHint`, `modelSourceToolForProvider`, types `ModelSourceTool` / `ModelSourceInfo`): a muted line under a Claude/Codex model picker ("From your installed Codex 0.155.1", or the built-in-list variant). `ModelCatalog` (`hooks/useModelCatalogs`) and `AIProviderConfig` (`utils/aiProvider`) gain optional `modelsSource` and `toolVersion`, read from `/api/ai/capabilities`; the hint renders only when the server sends `toolVersion`, so a host whose backend omits it sees no change. `AgentsTab`, `AISettingsTab` and `AIProviderBar` render it.
- **Guided Review Codex default** (#1616): `PREFERRED_GUIDE_CODEX_MODEL` (`'gpt-6-luna'`) from `hooks/useAgentSettings`; an unset guide Codex pick resolves to it when the catalog offers it, else to Codex's own default. Never written to the cookie.
- **Agent job warnings** (#1627): `AgentsTab` shows `AgentJobInfo.warning` under a job row when present.
- **Request changes on PR reviews** (#1611): `buildDecisionSpec`'s platform input takes optional `requestChangesSupported`. Absent keeps the previous copy; `false` says request-changes posts as a comment; `true` with `selfAuthored` mutes Request changes and adds a live `Comment…` row.

### `@plannotator/core` 0.25.7

Required by ui 0.47.0 (`components/ModelSourceHint` and `hooks/useModelCatalogs` import the new `ModelsSource` type). Changes since the published 0.25.6, all additive:

- `@plannotator/core/model-catalog`: new `ModelsSource` type (`'fallback' | 'discovered'`) and `cliVersionFrom(text, toolLine?)` (reads a CLI's version out of `claude --version` or the codex app-server `userAgent`). `CODEX_FALLBACK_MODELS` refreshed to what codex 0.155.1 reports (GPT-6 Sol / Astra / Luna, GPT-5.6 Sol / Terra / Luna, GPT-5.5; efforts up to `max` / `ultra`). `claudeCatalogFromSdk` names a model from `displayName` when the SDK `description` is only a tagline (no ` · `), which Claude Code 2.1.282+ emits (#1615).
- `@plannotator/core/agent-jobs`: optional `AgentJobInfo.warning` (#1627).
- `@plannotator/core/agents`: the `mistral-vibe` origin in `AGENT_CONFIG` (#1480, merged just after 0.25.6 was published).
- `@plannotator/core/review-prompt`: workspace review context lines now tell the model the inline diff is the complete combined changeset and to read files by folder-prefixed path, instead of suggesting `git -C` (#1629). Prompt text only.

Minor rather than patch because of the new exports (`cliVersionFrom`, `ModelsSource`).

## Questions in documents (0.48.0, core 0.25.8)

Additive. An agent can ask the reviewer questions inside a markdown document with a `:::question` directive, and the reviewer answers in place. The approved design is the "Card" variant: an eyebrow ("Question 2 of 4", "· pick any" on multi), a status tag (Open / ✓ Answered / Skipped / ✓ Settled), the prompt, its context, the choices, and a footer with Add note · Skip · a right-aligned **Accept recommended**.

```markdown
:::question
Where should losing conflict versions be kept?

Last-write-wins silently drops the loser unless we keep it somewhere.

- [ ] Local only, purged after 30 days — cheap, no server change
- [ ] Server-side per user — survives reinstall, needs a retention policy

Recommended: Local only, purged after 30 days
:::
```

**`@plannotator/core/question-block` (new subpath, pure):**

- `parseQuestionBlock(directiveKind, body)` returns a `ParsedQuestion` or **null** when the block is not a question (no prompt, wrong kind, over `MAX_QUESTION_BODY_CHARS`). It never throws. It is tolerant: tight or spaced markdown, `-`/`*`/`+`/`1.` markers, plain bullets as choices when there are no task-list items, indented continuation lines, `Recommended:` / `**Recommended:**` / `Recommendation:` / `➡️` / `->` / `=>` / `→`, a `label — reason` recommendation, and a `,` / `;` / `and` list on multi questions. `- [x]` means **settled** (already decided), not recommended.
- `indexQuestionBlocks(blocks)` numbers the document's question blocks, gives the prompt's document line, and de-duplicates keys (`-2`, `-3`…). It takes a structural block shape, so it works on your own block list.
- `questionKey(kind, prompt)` = `q-` + an 8-hex FNV-1a hash of the kind and the normalized prompt. It is stable across versions while the prompt is unchanged. A reworded prompt is a new question.
- `QuestionAnswer` (`{ v: 1, key, kind, prompt, selected: labels[], other?, text?, note?, skipped?, sourceLine? }`), `parseQuestionAnswer` (fail-closed: wrong types return null, strings are truncated to the caps), `isQuestionAnswered`, `isQuestionAnswerEmpty`, `recommendedQuestionAnswer`, `buildQuestionAnswerAnnotation` (structural record, `type: 'COMMENT'`).
- `formatQuestionAnswersSection(items, answers, { headingLevel })`, `questionExportItems(index)`, `formatQuestionAnswerLines`, `formatQuestionAnswerText`.
- `QUESTION_AUTHORING_GUIDE`: the syntax reference as one markdown string. Put it in your own agent prompts. Plannotator's `plannotator` skill carries the same text byte for byte (a test keeps them equal).

**`@plannotator/ui`:**

- `Annotation.questionAnswer?: QuestionAnswer`. An answer is ONE annotation, id `ann-question-<key>`, `blockId` = the question block, `originalText` = the prompt, `text` = a one-line answer (`Answer: Local only — note: …`), offsets 0. A consumer that does not know the field still reads it as a comment. Your annotation store and `draftTransport` carry it as opaque JSON. Nothing new to persist.
- `Viewer` `onAnswerQuestion?(blockId, answer | null, key)`: the only new prop. The Viewer derives every card's state from its `annotations` prop (matched by key, so an answer follows its question across re-parses). On a change it calls the handler with the next answer, or `null` when the answer became empty. Apply it with `upsertQuestionAnswerAnnotation(annotations, blockId, answer, key)` (`utils/questionAnswers`; replaces in place and keeps `createdA`, appends when new, removes on null/empty). With no handler, or `readOnly`, the cards render disabled and still show stored answers.
- `BlockRenderer` takes optional `question` / `questionTotal` / `questionAnswer` / `onAnswerQuestion`. Without them (plan diff, `RenderedMarkdown`) a question block is parsed alone and renders read-only and unnumbered.
- `components/blocks/QuestionBlock` is exported for a host that renders blocks itself.
- The highlighter skips rows carrying `questionAnswer` (neither painted nor attempted nor unanchored), the same rule `diagramAnchor` rows follow.
- Exporters: `exportAnnotations` prints `## Answers to your questions` right after the title (before reference images and the numbered feedback): `N of M questions answered.`, one `### Q<n>. <prompt> (line L)` entry per answered, skipped or noted question (`Answer: X (your recommendation)`, a bullet list for several picks, a blockquote for free text, `Skipped`, `Note: …`), an `### Unanswered` list, and answers whose question is no longer in the document. Answers are not counted in "I've reviewed this plan and have N pieces of feedback". Questions the agent settled with `[x]` and the reviewer left alone are neither counted nor listed as unanswered. `exportLinkedDocAnnotations` prints the same section per document one level deeper; `exportAnnotationEntry` prints one answer. A row whose `questionAnswer` fails validation exports as an ordinary comment. A document with questions but no answers and no feedback still exports `No changes detected.`
- Interaction: native `<input type=radio|checkbox>` inside a `<label>`. A click on a row picks only when the pointer moved less than 4 px (10 px touch) and no text is selected, so a drag across option text is an annotation, never a pick. The eyebrow, tags and footer are `annotation-exclude` / `select-none` / `data-pinpoint-ignore`; the prompt, context and choice text are not. "Other…" is always offered. There are no required questions and no new keyboard shortcuts.
- Fallback: an unparseable block renders through the existing directive `Callout`; a ui older than 0.48.0 renders every `:::question` that way (the prompt and the task list as text).

**Progress, the panel and history (also 0.48.0, the editor PR):**

- `AnnotationPanel` `questionRows?` + `onSelectQuestion?`: pass `buildQuestionPanelRows(blocks, annotations)` and the panel renders a **Questions** section (progress, one row per question with its answer or "Not answered yet" and an Open / answered / Skipped state) above a **Comments** heading, and stops listing answer rows as comment cards. A row whose question is no longer in the document shows the Unanchored chip and a "Remove answer" link that calls your `onDelete(annotationId)`; it still exports. Without `questionRows` the panel is unchanged (answers list as comment cards, as in the first 0.48.0 cut).
- `QuestionProgressChip` (`done`, `total`, `hasOpen`, `onJump`): the header "N/M answered" chip. `questionProgress(rows)` counts answered and settled questions; `nextOpenQuestionKey(rows, afterKey)` walks the open ones in document order and wraps; `focusQuestionCard(key)` scrolls the card to the centre and focuses its first control.
- Core: `questionStatus(question, answer)` is the one status rule (answered / skipped / settled / open) the card, the rows and the chip share. The export counts a settled `[x]` question the reviewer only added a note to as answered, printing its settled choice with the note, and a multi-line note keeps its line breaks as a blockquote.
- Card fixes: a double-click on a word in an option selects the word and takes back the pick its first click made; in pinpoint input mode a click on option text pins the text and does not pick the option (a click on the radio itself answers and does not pin); the free-text, "Other…" and note fields are `annotation-exclude`, so a text-search restore never lands inside typed text.
- History: `useUndoHistory` gains `replaceLast(expected, next)` (fold into the newest entry while it is still the one you recorded). Plannotator records one entry per answer change and folds a typing burst into one; a host with its own history can do the same.

**No `configurePlannotatorUI` seam** is involved. Plannotator's server does not change.

**guides.show:** the viewer JS is unchanged, but the shared stylesheet gained the card's utility classes, so `guide-viewer-manifest.ts` pins a new CSS hash. Deploy guides.show before a release that ships this manifest.

## Question host seams (ui 0.49.0, core 0.25.9)

Additive. What a host that keeps question answers ITSELF needs (Workspaces stores answers beside the document as structured records, not as Plannotator annotations, and turns some answers into project decisions). Plannotator passes none of the new props: its cards render exactly as in 0.48.0, except that a block carrying a `Decision:` line now shows it (below).

**`@plannotator/core/question-block`:**

- **Decision lines.** A `Decision:` line after the prompt, at the start of a line (no indentation), is read once per block and kept out of `context`:
  - `Decision: when answered` (case-insensitive, trailing period allowed) sets `ParsedQuestion.decisionOnAnswer: true`: the asker flags that the answer should become a recorded decision.
  - `Decision: [statement](url)` (exactly one markdown link, absolute `http:`/`https:` only) sets `ParsedQuestion.decision: { statement, url }` (`QuestionDecisionLink`): the decision exists. When both lines are present the link wins and `decisionOnAnswer` is absent.
  - Any other `Decision:` value (a relative or `javascript:` link, prose around the link, a second flag line) stays context prose. A `Decision:` line BEFORE the prompt is the prompt, as before. Neither form changes `questionKey`, so adding, removing or replacing the line never orphans an answer.
  - An older Plannotator shows both lines as one line of context, which still reads correctly.
- **`findQuestionBlocks(markdown, { frontmatter? })`** returns `QuestionBlockLocation[]`: `{ key, directiveKind, startLine, endLine, text }` per parseable question block in document order. Lines are 1-based lines of the original text (frontmatter counted); `endLine` is the closing `:::`, or the last line when the block is never closed (it then runs to the end, as it renders); `text` is the exact source of those lines. Keys are de-duplicated exactly like `indexQuestionBlocks` (`-2`, `-3`… for repeated prompts; one shared helper), so **always address a block by the returned key**. For a server that has to find or verify a question without the UI parser.
- **`@plannotator/core/markdown-structure`** (new subpath): the block splitter's structural rules, moved out of `@plannotator/ui/utils/parser` so `findQuestionBlocks` and `parseMarkdownToBlocks` share one copy: `splitFrontmatter`, `resolveReferenceLinks`, `markProtectedLines`, `htmlBlockEndAt` / `findHtmlBlockEnd` / `HTML_BLOCK_TAGS`, `codeFenceCloseIndex`, `scanDisplayMath`, `DIRECTIVE_OPEN_RE` / `directiveCloseIndex`. `utils/parser` still exports `HTML_BLOCK_TAGS`, `resolveReferenceLinks` and `extractFrontmatter`, unchanged. A parity test (`packages/ui/utils/questionBlockParity.test.ts`) runs both over fenced, nested, quoted, HTML, math, frontmatter, reference-link, CRLF and unclosed cases and asserts the same keys and lines.

**`@plannotator/ui` (`Viewer`, forwarded through `BlockRenderer` to `QuestionBlock`):**

- **`questionAnswers?: ReadonlyMap<string, QuestionAnswer> | Record<string, QuestionAnswer>`**, keyed by the de-duplicated question key. When given, the cards read their answers from it and NEVER from `annotations` (an empty map means "no answers"); entries that fail `parseQuestionAnswer` are dropped. Absent: the annotation path, unchanged. The pure resolver is `resolveQuestionAnswers(annotations, hostAnswers?)` in `utils/questionAnswers`.
- **`onSaveQuestionAnswer?(key, answer | null) => void | Promise<unknown>`**: explicit save mode, taking precedence over `onAnswerQuestion`. Edits stay a draft inside the card; while the draft differs from the host's answer the footer shows **Save answer** and **Cancel**, and **Skip is not offered** (skip is a live-mode draft state that a save never writes). Save calls the handler once with the key and the answer (null when the draft is empty); return a promise to keep the draft on screen until it settles, and a rejection keeps the draft for a retry (report the error yourself). Cancel returns to the host's `answer`. Ignored under `readOnly`.
- **`saveQuestionAnswerLabel?: string | ((question: ParsedQuestion) => string)`**: the Save button's label in explicit save mode (e.g. "Save and record decision" for a flagged question). Default "Save answer". The card never picks a label from `decisionOnAnswer` itself: the host does the recording, so only the host may claim it.
- **`renderQuestionFooter?(question: IndexedQuestion, answer: QuestionAnswer | undefined) => ReactNode`**: host actions at the right end of a card's footer (e.g. "Mark as decision"), given the SAVED answer, never the draft. Rendered in read-only cards too (return null for nothing). To make that work, read-only cards now disable each input instead of the whole `<fieldset>` (a disabled fieldset disables every button inside it); the fieldset carries `aria-disabled` instead.
- **Decision display.** A flagged question shows a "Records a decision" tag in the eyebrow and a row under the prompt reading "Answering this records a decision"; a linked one shows a "Decision" tag and a row with the statement as a link to the URL (new tab, `noopener noreferrer`). The card carries `data-question-decision="on-answer" | "recorded"` and the row `data-question-decision-row`. The banner's "Don't record a decision" toggle and the guest/no-project variants in the Workspaces frames are host UI: put them in the footer slot.

**guides.show:** the viewer JS is unchanged, but the shared stylesheet gained the decision row's utility classes, so `guide-viewer-manifest.ts` pins a new CSS hash. Deploy guides.show before a release that ships this manifest.

Not here (dropped with the owner's Q2 answer): record lines inside the block (`Other:`, `Answer:`, `Note:`, `Answered:`) and a `writeQuestionAnswer` byte rewriter.

## Fence theme seam and srcdoc frame height (0.50.0)

Additive; Plannotator passes nothing, so its output is unchanged.

- **`fenceTheme` on `configurePlannotatorUI`** (row in the seam catalog above; `FenceThemeResolver` type exported from `configure` and `utils/syntaxTheme`). Hosts that mutated `SHIKI_THEME_MAP` to pick their own code colors should move to it.
- **`HtmlViewer` frame height.** The bridge measured `document.body.scrollHeight`, which leaves out a first child's top margin (and a last child's bottom margin) that collapses through a margin-less body, so a page like `body{margin:0}` + a card with `margin-top` was cut short by its margins. It now measures body's box in document coordinates plus the bottom margins that can collapse through it (`measureContentHeight` in `bridge-script.ts`). It deliberately does not use `documentElement.scrollHeight`: that never drops below the frame's own viewport (and an `html{height:100%}` root is the frame's height), so the frame could grow but never shrink. Content sized by the frame itself (`html,body{height:100%}`, `min-height:100vh`, a `100vh` section) plus a margin around it always measures taller than the frame, so a feedback guard (`nextResizeHeight`) stops growing when the first measure after a grow the parent applied still overflows by as much as before: such a page settles one or two grows above its old height (e.g. 600 → 640) instead of growing forever, and a later content change still resizes the frame. Absolutely positioned content whose containing block is the root (not body) is still not measured, as before. No `BRIDGE_PROTOCOL_VERSION` bump: the `resize` message shape is unchanged, only the value is more accurate, so a cached older asset keeps the old measure and nothing misreads.

## Ask this session (shipped in 0.50.0; bridge-only change in 0.51.0, BREAKING for 0.50.0 consumers)

Ask AI can be answered by the agent session that opened Plannotator ("Ask this session"), when the server registers a `session-bridge` provider. A host whose backend never advertises one sees the same provider list, default selection, requests and DOM as before, and has nothing to pass.

As shipped in 0.50.0 the bridge sat beside the SDK providers: an explicit saved pick won over it, and a gone or blocked session offered "Ask a separate AI instead". **ui 0.51.0 makes the bridge the ONLY Ask AI choice** (Plannotator's servers now register nothing else for Ask AI while a bridge is present):

- **`utils/aiProvider`:** `resolveAIProviderSelection` selects a bridge in the list in every status (ready, busy, blocked, gone), ahead of any saved pick; the saved cookies are not rewritten, and with no bridge in the list the order is unchanged. New export `findSessionBridge(providers)`. Kept from 0.50.0: `AIProviderOption.label` / `sessionBridge`, `SESSION_BRIDGE_PROVIDER_NAME`, `SESSION_ASK_ERROR_CODES`, `isSessionBridgeProvider`.
- **`components/ai/SessionAskNotice`:** `SessionAskActions` keeps the busy actions ("Ask when it finishes" / "Interrupt and ask now", rendered only with `onAction`); for a gone or blocked session it renders a plain note (`[data-session-ask-unreachable]`, with or without `onAction`) instead of a fallback button.
- **Pickers:** with a bridge in the list, `AIProviderBar` renders only the bridge label (`[data-ai-provider-session-bridge]`, no `<select>`), and `AISettingsTab` shows the bridge read-only and writes nothing.
- **`hooks/useAIProviderActivation`:** additive. New optional `providers?: ReadonlyArray<{ id }>` option, the Ask AI providers the server currently lists: an id not in it is never activated (at page load a saved id such as `codex-sdk` can sit in the selection for one render before the resolver moves it to the bridge, and activating it would start model discovery Ask AI does not offer). Omitted keeps the old behavior.
- **`hooks/useModelCatalogs`:** additive. The launchers' catalog loader also reads `catalogProviders` from `/api/ai/capabilities?activate=<id>`. Plannotator's own servers no longer send it (a bridged server now lists the Claude / Codex providers under `providers` beside the bridge, #4693); the read stays for a backend that still sends it. A backend that never sends the field behaves as before.

**Removed (BREAKING for consumers of 0.50.0):**

| Removed | Use instead |
| --- | --- |
| `findUsableSessionBridge` (`utils/aiProvider`) | `findSessionBridge`; the bridge is selected whatever its status |
| `resolveSessionBridgeFallback` (`utils/aiProvider`) | nothing: there is no other Ask AI provider while a bridge is present |
| `'fallback'` member of `SessionAskAction` (`components/ai/SessionAskNotice`) | nothing: it is now `'wait' \| 'interrupt'` |
| `fallbackLabel` prop of `SessionAskActions` | nothing: gone/blocked render the note |
| `sessionAskFallbackLabel` prop of `DocumentAIChatPanel` | nothing |

Unchanged from 0.50.0: `hooks/useAIChat` (`AskAIParams.busyPolicy`, `retry(questionId, AIRetryOptions)`, `AIResponse.errorCode` / `status`; `AIRetryOptions.providerId` still exists for hosts that offer another provider), `hooks/useAIProviderConfig`'s `applyConfigChange(config, { persist: false })`, and `components/ProviderIcons`' `getProviderMeta(name, label?)`.

Also in 0.51.0 (#1703, additive): an answer the session stopped because another message took its turn over arrives as the error code `session_taken_over` (`SESSION_ASK_ERROR_CODES.takenOver`). `useAIChat` no longer treats it as an error: the streamed text stays, `AIResponse.notice` carries the server's note, `error` stays unset, and `DocumentAIChatPanel` renders the note under the answer through the new `SessionAskNote` (`components/ai/SessionAskNotice`, `[data-session-ask-note="taken-over"]`). A backend that never sends the code sees no change.

## Questions, restore, drafts and the rest (ui 0.51.0, core 0.25.11)

Everything host-facing that changed between ui 0.50.0 / core 0.25.10 and this pair, apart from the three sections above (Ask this session, composer trim, diagram Ask AI). Plannotator's own app needs nothing; a host that passes nothing new gets the fixes below and the noted behavior changes.

**Question cards (#1683, #1699, #1702).**

- **Pinpoint inside a card targets what was clicked (#1683).** The card (`fieldset.question-block`) is now one block target whose prompt, context and each choice's text are child targets, marked `data-question-part="prompt" | "context" | "choice"`. Before, every pinpoint hover or click in a card resolved to the prompt. Clicking the radio/checkbox still answers.
- **Each card tag carries `data-question-tag="<tone>"`** (`rec`, `ok`, `skip`, `open`, `warn`) on ui's `Tag` span, so host CSS can target the Recommended tag inside a choice without also catching an image or inline code there (both carry `rounded` too). Nothing else about the tag changed.
- **Plain-bullet choices keep their wrapped lines (#1699, core).** A `:::question` / `:::question-multi` with no task-list items reads each plain bullet the way CommonMark reads a list item (indented lines, lazy lines, an indented paragraph after a blank line), and those lines no longer leak into `context`. A bullet written `- **Name:** prose` (bold name set off by punctuation, `**` only) takes `Name` as its label and the prose as its description; a label longer than `MAX_QUESTION_CHOICE_LABEL_CHARS` (200) is cut at its first sentence, the rest leading the description; two bullets never end up with the same label. A `Recommended:` line continues onto the next line only when that line wraps the same sentence. **Task-list choices (`- [ ]`) parse exactly as before**, and `questionKey` does not change.
- **Behavior change for hosts that store answers themselves:** the labels of PLAIN-BULLET choices can differ from what core 0.25.10 produced (the wrapped text joins the label, or a bold lead becomes the label). An answer stores the labels it picked, so core 0.25.11 adds **`QuestionChoice.aliases?: string[]`** (the older names of a plain-bullet choice: its full text, its first line, that line's earlier label) and **`canonicalQuestionAnswer(question, answer)`** (`@plannotator/core/question-block`), which maps a stored label that names exactly one choice by an alias to its current label and returns the same object when nothing maps; an ambiguous label stays as stored. `QuestionBlock`, the Questions panel rows (`utils/questionAnswers`), WebMCP `read_document` and `formatQuestionAnswersSection` all read answers through it, so a host that renders `QuestionBlock` with its stored answer sees the right pick without changes. **A host that reads stored answers on its own (turning an answer into a decision, its own export) should run them through `canonicalQuestionAnswer` too.** `QuestionExportItem` gains an optional `choices` (label + aliases) so the export prints current labels.
- **Context renders with the document's block renderers (#1699).** A card's context goes through `parseMarkdownToBlocks` + `BlockRenderer` (new `components/blocks/QuestionContext`), so tables, lists, fences, quotes, headings and images look as they do in the document. Those blocks carry no `data-block-id`. Its styles are a `<style href="plannotator-question-context" precedence="default">` that React 19 hoists into `<head>` once, so a host needs no Tailwind change. `useActiveSection` observes only headings that have a block id, so a heading inside a card never stalls the table of contents.

**Restore after an edit (#1717).**

- **`AnnotationRestoreReport.moved?: RestoredAnchor[]`** (`hooks/useAnnotationHighlighter`, additive): when a restore re-anchors comments by their text after the document changed, each comment whose stored `blockId` no longer holds its text is listed with `{ id, blockId, startOffset?, positionsStale }`, where `blockId` is the block the highlight landed in or `''` when the text is gone, and `positionsStale` says the stored `startMeta`/`endMeta` should be dropped. An unchanged document reports nothing here. **A host that derives line numbers from `blockId` (an export, a gutter) should write these back**; Plannotator does so in `packages/editor/restoredAnchors.ts`. A restore that paints nothing is now reported unanchored even when there were no stored positions to try.
- **`utils/annotationOwnsHighlight`** (new): `annotationOwnsHighlight(annotation)` is false for diff-view comments, general comments, checkbox toggles (`CHECKBOX_ANNOTATION_PREFIX`) and question answers, which the text highlighter never draws. The highlighter skips them itself; a host that re-applies a stored list through `ViewerHandle.applySharedAnnotations` should filter with it, as `useLinkedDoc` now does, or those rows come back unanchored.

**Drafts (#1710).** `DraftTransport.save` may now resolve `{ staleGeneration }` (`DraftSaveRefused`, `hooks/useAnnotationDraft`) when the store refused the body as stale; the hook raises its counter above that generation and saves once more. Resolving nothing (the old `Promise<void>`) keeps the old behavior, so a host transport needs no change. Also documented in the seam catalog above. The hook's return value gains `flushPendingSave()`, which sends a pending debounced save now. Plannotator's DEFAULT transport now reads a `409 { draftGeneration }` as that refusal (never when the body says `decided: true`).

**The agent closes a review (#1709).** `ExternalAnnotationEvent` (`@plannotator/core/external-annotation`) gains a member that is not an annotation change: `{ type: "session-closed"; by: "agent"; unsentAnnotations: number }`. `useExternalAnnotations` takes an optional `onSessionClosed({ unsentAnnotations })` and calls it when the stream delivers that event (the polling fallback never does). A host transport that never emits it is unaffected. **A host with an exhaustive `switch` over `ExternalAnnotationEvent['type']` (a `never` check) must add the case.** `utils/agentClosed` (new) holds the copy Plannotator shows (`AGENT_CLOSED_TITLE`, `agentClosedSubtitle(count, surface)`).

**HTML pinpoints and exports (#1694, #1700).**

- A text-less pinpoint's quote (`originalText`) now names the element, not just its kind: `[element: Image "Team photo" (team.jpg)]` instead of `[element: Image]` (hover label, accessible name, and for media the scrubbed file name). Restore never reads the quote, so older pins keep restoring.
- `HtmlElementContext.sourceName?` (ui `types` and core `html-anchor`, additive, validated by `parseHtmlElementContext`): the file a media element shows, resolved by the bridge the same way the quote names it. The export heading reads it, falling back to the `src` attribute for older contexts. Core exports the shed order as `ELEMENT_CONTEXT_SHED_ORDER`; `sourceName` is shed last.
- Ask AI from an HTML pinpoint composer sends the element's identity: `CommentAskAIContext.detail?` / `AIQuestion.scope.detail?` (additive), built by the new `elementIdentityForAskAI(targets)` (`utils/parser`), which `buildDefaultPrompt` appends under "Selected element:". It is not shown in the chat.
- Export order: comments made in the plan/version diff view (`blockId` `diff-block-N`) now print AFTER the document's other comments, in diff order (they printed first). A list with no diff comments sorts exactly as before.

**Linked documents and several-file reviews (#1696, #1718).**

- `useLinkedDoc` gains `getFeedbackDocuments()` → `FeedbackDocuments { root, documents }`: the root once and every other document once. `getDocAnnotations()` also carries the active document's live state (for counts), so an export that used it beside the host's own live annotations printed the open document twice. Export from `getFeedbackDocuments()`.
- `exportLinkedDocAnnotations(docAnnotations, heading?)` takes an optional heading (`LINKED_DOC_EXPORT_HEADING` default, `FOLDER_DOC_EXPORT_HEADING`, `BUNDLE_DOC_EXPORT_HEADING`) and renders every document through the same entry renderer as `exportAnnotations`: document order, `[In diff content]`, quick labels with their tip and Label Summary, threaded replies. Plain comment, deletion and global output is unchanged.
- `groupAnnotationsByDocument` / `buildAnnotationDocumentGroups` (`utils/annotationScope`) take an optional fixed `order` of paths. `DocBadges`' `linkedDocInfo.onBack` is optional (absent: no Close pill). `PlanHeaderMenu` item ids gain `'bundle-previous' | 'bundle-next'`. Core: `AnnotateContext.bundlePosition?: { index, total }`.

**Agent tool switch and offer (#1725, ui only).** Additive; a host whose server never sends the fields sees no row and no offer.

- **`Settings`** takes optional `agentToolSetting?: AgentToolSetting` and `onAgentToolChange?: (enabled: boolean) => Promise<void>`. Only when BOTH are passed does General render the row `[data-agent-tool-setting="<host>"]` ("Let the agent open reviews (plannotator tool)"). A rejected `onAgentToolChange` shows its message in `[data-agent-tool-setting-error]`; the switch is disabled when `setting.env` is set (`PLANNOTATOR_AGENT_TOOL` decides).
- **`utils/agentToolSetting`** (new): `AgentToolHost` (`'claude-code' | 'pi' | 'opencode'`), `AgentToolSetting` (`host`, `enabled`, `configured`, `env?`), `parseAgentToolSetting(serverConfig)`, `withSavedAgentTool(setting, value)`, `saveAgentToolSetting(value, fetchImpl?)` (POST `/api/config` `{ agentTool }`, rejects with a readable message unless the server confirms), and the copy helpers `agentToolHostName`, `agentToolAppliesWhen`, `agentToolCostNote`. `parseAgentToolSetting` returns `undefined` unless the server config carries `agentToolHost` and a boolean `agentToolEnabled`, so a Workspaces-style backend gets nothing to render.
- **`hooks/useAgentToolSetting`** (new): `{ setting, adopt(serverConfig), save(enabled) }`, the shared state the Settings row and the offer read: `adopt` takes the fields from a `/api/plan` or `/api/diff` `serverConfig`, `save` calls `saveAgentToolSetting` and then `withSavedAgentTool`.
- **`utils/agentToolAnnouncement`** (new, cookie gate for the one-time offer: `needsAgentToolAnnouncement`, `markAgentToolAnnouncementSeen`, `agentToolAnnouncementPendingThisLoad`, `agentToolOfferApplies`, `agentToolOfferHostOf`, `agentToolAnnouncementEligible`) and **`components/AgentToolAnnouncementDialog`** (new): the one-time offer to turn the tool on, shown on Pi and OpenCode 2. Nothing in the library mounts it; Plannotator's apps do.

**Internal exports, deliberately not supported.** `XMark` (`components/TerminalToolsAnnouncementDialog`, exported in #1690 so the announcement dialogs share one close icon) and `hooks/useLatchedTrue` (#1725, the apps' "an announcement was shown on this load" latch) are exported only so Plannotator's own components and apps can share them. They are not seams, carry no compatibility promise, and may change or move in any release; a host should not import them.

**Smaller changes.**

- **`DecisionControl` / `DecisionNoteDialog` (#1711):** the keyboard hint under the decision note composer is gone; keys unchanged.
- **Pi thinking levels (#1704):** core `model-catalog` adds `PI_THINKING_LEVELS`, `PI_SESSION_SCOPED_THINKING_VERSION`, `piThinkingLevelsSupported`, `piSupportedThinkingLevels`, `piCatalogFromRpc`, `PiRpcModel`, and an `off` entry in `EFFORT_LABELS`. `AgentsTab`'s `PI_THINKING` is now derived from them (same values and labels as before).
- **"Ask this session" announcement (#1690):** new `components/AskSessionAnnouncementDialog`, `utils/askSessionAnnouncement` (cookie `plannotator-announce-ask-session-seen`) and `hooks/useFirstRunAnnouncementWindow`. Plannotator's apps mount it; nothing in the library mounts it for a host.
- **gruvbox palette (#1721):** sets `--diffs-addition-color-override` (dark `#b8bb26`, light `#79740e`), so added diff lines draw in gruvbox green instead of the text colour. This changed the guides.show viewer stylesheet (see "Publishing & versioning").

## Two fewer forced layouts on document open (ui 0.53.1)

No API change. Two reads that forced a synchronous layout every time a
`Viewer` mounted are gone (found by the Workspaces perf program: a warm
document open spent most of its mount task in forced layouts):

- **`useVimSelection`** no longer resets on a mount, or on a `contentVersion`
  change, while vim was never on. The reset (state, focus, HUD, and the page
  selection inside the viewer through `window.getSelection()`) now runs only
  when vim goes from on to off. Behaviour change a host may notice: with vim
  off, a selection already inside the viewer's container is no longer
  cleared when the document mounts or its content changes; it is left to the
  browser, as on any page. Turning vim off still clears it, and a selection
  outside the container is never touched (0.46.1).
- **`AnnotationToolstrip`**'s buttons no longer read `offsetWidth` in a layout
  effect. The label's width comes from layout: a hidden copy of the label sits
  in a one-column grid whose column animates `0fr` -> `1fr`, and the visible
  label is placed beside the icon with `inset-inline-start` (so it follows the
  icon under `dir="rtl"`) and clipped by the button. Collapsed
  size, padding, gap, the 180 ms curve, compact / iconOnly / touch rules and
  colours are unchanged; an expanded button is now its exact subpixel width
  (up to 0.5 px wider than the integer `offsetWidth` it used before). The
  button still carries the label twice in its text (the old hidden measure
  span did too); the copy is `aria-hidden`.

## Viewer `answerOnly` (ui 0.53.0)

Additive, one optional `Viewer` prop; Plannotator passes none, so its render is unchanged. Added for the Plannotator Inbox window (`packages/inbox`), which shows an agent's message with answerable `:::question` cards and takes no comments on the message text.

- **`answerOnly?: boolean`**: every annotation affordance is off exactly as under `readOnly` (the selection and code-block toolbars, both comment composers, quick labels, pinpoint hover, the annotation header, the global comment and attachments buttons, Vim), and the document actions (Global comment, Copy) are not drawn at all. Unlike `readOnly`, question cards keep `onAnswerQuestion` / `onSaveQuestionAnswer` / `onToggleQuestionDecisionRecording` and checkboxes keep `onToggleCheckbox`. `readOnly` still wins: `readOnly` with `answerOnly` is plain read-only.
- Inside, `Viewer` computes `authoringOff = readOnly || answerOnly` and uses it wherever it used `readOnly` for authoring; the question and checkbox handlers still read `readOnly`. Absent or false, every path is the one it was.
- The article keeps its card padding; a host that wants the bare text (as the Inbox does) overrides it from its own CSS on `[data-print-region="article"]`.

## Viewer `textComments` (ui 0.53.1)

Additive, one optional `Viewer` prop; Plannotator's plan review and annotate pass none, so their render is unchanged. Added for the Plannotator Inbox (approval "inbox-message-comments", 2026-10-19), where the person comments on the words of an agent's message.

- **`textComments?: boolean`** on `Viewer`, with `answerOnly`: a text selection opens the selection toolbar again, comment-only (the toolbar's `commentOnly`: Comment and the one-click 👍, no Delete, no label picker), with its comment composer, and `annotations` are drawn as highlights (the highlighter is enabled). Question cards (and a host's `renderQuestionCard`) are wrapped `annotation-exclude`, so their words are never commented on. Nothing else of authoring comes back: no pinpoint, code-block toolbar, Global comment, Copy or Vim. Ignored without `answerOnly` and under `readOnly`. Inside, `selectionCommentsOn = !authoringOff || (answerOnly && textComments && !readOnly)` replaces `!authoringOff` for the highlighter and the selection toolbar, its composer and its label picker only.
- **Diagrams follow it (ui 0.56.0; no API change).** Under the same condition a Mermaid or Graphviz fence takes comments on its parts, inline and in the popout, and a host's `onAskAI` reaches its composer as it reaches the text composer: `onAddAnnotation` gets the row `DiagramBlock` has always made (`diagramAnchor`, the fence's `blockId`, the part's label as `originalText`). A host that passes `textComments` must keep that row and pass it back in `annotations`; plain `answerOnly` and `readOnly` documents stay read-only, unchanged. Two touch fixes reach every host that comments on diagrams: a second finger cancels the press (it opened a composer), and the composer lifts to stay inside a canvas that would clip it.

## Dependency bumps: KaTeX 0.18, @pierre/diffs 1.5.2, Mermaid 12.2 (published in ui 0.54.0)

Release as a **minor**: 0.53.1 → 0.54.0. No ui API changed, but a host that serves its own KaTeX stylesheet has to act.

- **`katex` is now `^0.18.11`** (was `^0.16.47`). Mermaid 12.2 needs `katex ^0.18`. With ui still on 0.16, a host build (and Plannotator's own plan, Inbox and phone-surface pages) carried two KaTeX copies: about 265 to 285 KB more per single-file page. With one version the tree dedupes to one. It also fixes CVE-2026-103923 (low).
  - **Hosts that load `katex.min.css` themselves must move it to 0.18** (CDN or self-hosted; see "Math rendering (KaTeX)" above). KaTeX 0.18 renamed 21 internal classes. Twenty now carry the `katex-` prefix: `.accent`, `.base`, `.fix`, `.hdashline`, `.hline`, `.inner`, `.newline`, `.overlay`, `.overline`, `.root`, `.rule`, `.sizing`, `.smash`, `.sout`, `.stretchy`, `.strut`, `.tag`, `.thinbox`, `.underline` and `.vbox` (so `.base`→`.katex-base`, `.strut`→`.katex-strut`). `.hbox` has no rule any more. With a 0.16 stylesheet over 0.18 markup the renamed rules never apply, so equations lay out wrong.
  - A host that bundles `katex/dist/katex.min.css` (option 3) gets the right version on its next install. `.katex` and `.katex-display`, the only KaTeX classes ui's own CSS and code target, are unchanged. KaTeX 0.17's only other break was the internal `__defineFunction` API, which ui does not use.
- **`@pierre/diffs` is exactly `1.5.2`** (was `1.3.6`). 1.5 repairs a hunk whose declared line counts are wrong and reports it with `console.error("parsePatchContent: hunk line count mismatch: …")`. Before, it was silent. A host that treats console errors as failures will see the message for a miscounted patch. Git's own diffs are never miscounted.
- **`mermaid` is exactly `12.2.0`** (was `12.0.0`). **`@base-ui/react` is `^1.9.0`** (was `^1.7.0`). Also: `@viz-js/viz` `3.31.0`, `lucide-react` `^1.59.0`, `tailwind-merge` `^3.7.0`, CodeMirror and Lezer patch releases.
- The React peer range is unchanged (`^19.2.3`); only the dev copy moved to 19.3.1.

## Viewer `belowTitle` (published in ui 0.54.0)

Additive, one optional `Viewer` prop; Plannotator passes none, so its render is unchanged. Added for Workspaces, which draws a references block (Linear-style property rows) under a document's title and had been inserting it into the Viewer's DOM.

- **`belowTitle?: ReactNode`**. Placement: when `blocks[0]` is a level-1 heading, the node is drawn right after that heading's element (`data-placement="below-title"`); otherwise at the top of the body, before the first block and after the frontmatter card (`data-placement="top"`), so a host never has to parse the body to know whether to pass it. An empty body draws it alone. The heading element is the same as without the prop.
- **The wrapper** is `<div data-viewer-below-title="<marker>" data-placement data-pinpoint-ignore data-print-hide class="annotation-exclude">`, with no `data-block-id`. `<marker>` is `BELOW_TITLE_SLOT_MARKER`, random per page load: the translation only counts a direct child of the article carrying exactly that value, so a `<div data-viewer-below-title>` an author writes as raw HTML (DOMPurify keeps `data-*`) never turns it on. A host's CSS matches the attribute by presence. So: no selection starts or ends in it as a comment (a selection wholly inside it paints nothing and opens no toolbar; one that crosses into the body is snapped past it, like any excluded chrome), the restore text search and quote repair skip its text, pinpoint and Vim targeting skip it (`[data-pinpoint-ignore]`), print hides it, and the TOC, heading slugs, exports, share links and WebMCP read `blocks`, not the DOM.
- **Positions.** web-highlighter's `parentIndex` is an element's index among every element of its tag in the article, and the slot is inside the article. `utils/belowTitleSlot` translates at the hook's two edges: a new selection's metas are rewritten to the index the element has with the slot's elements left out (`metaWithoutBelowTitle`, in the CREATE handler), and a stored meta is mapped back to the live element before `fromStore` (`metaWithBelowTitle`). A selection with one end inside the slot (from the title into it) has that end moved out before the library reads it (`snapRangeOutOfBelowTitle`: an end back to the end of the last comment text before the slot, a start on to the first after it, in the pointer, touch and `highlightRange` paths), and `metaWithoutBelowTitle` does the same to a meta as a backstop, so a stored meta never points into the slot. With no `[data-viewer-below-title]` in the article both return their argument unchanged, so a document without the slot stores and restores exactly as before. Metas stored by a host before it adopted the prop (or by its prototype that inserted into the DOM) were counted with whatever was there; Viewer's content verification plus the text search recover those as for any drift (see "The annotation anchor schema").
- **No-op guarantee, and how it is pinned:** `components/Viewer.belowTitle.test.tsx` (absent / null / false / true render the same article HTML as no prop; placement with and without a leading `# title`; a comment made on the paragraph after the title stores the same metas with and without a slot holding `<p>`, `<span>` and `<a>`; a stored comment on the second of two identical paragraphs restores onto that paragraph with the slot present, which a counted slot would paint on the wrong one; a selection inside the slot makes no comment and opens no toolbar; a selection from the title into the slot stores `plan` with both metas in the title; raw HTML carrying the attribute, with no prop, stores the metas web-highlighter computes) and `utils/belowTitleSlot.test.ts` (identity without a slot, the round trip, sentinels left alone, boundaries moved out of the slot, raw HTML or a nested marker never taken for the slot).

## Viewer `resolveLocalLink` (ui 0.53.0)

Additive, one optional `Viewer` prop; Plannotator's plan review and annotate pass none, so their render is unchanged. Added for the Plannotator Inbox, where a link in a message to a file the message attached opens that file beside the thread.

- **`resolveLocalLink?: (href: string) => LocalLinkResolution | null`** (`components/LocalLinkContext.tsx`): asked about every markdown link and raw-HTML `<a href>` whose target is a local path (`isLocalLinkTarget`: not `#anchor`, not `//host`, no URL scheme). `{ kind: 'open', open, title?, href? }` draws a real link whose click (and Enter) calls `open` and never follows the href. With `href` (the host's own address for the same thing), that is the link's href and a new-tab click (Cmd/Ctrl/Shift, middle button), "Open in new tab", drag and copy use it; without it the href is the target as written and a middle click is suppressed. `{ kind: 'unavailable', title }` draws the link text as an inert span (raw HTML: the `<a>` loses its `href`), so nothing is fetched. `null` keeps the renderer's default for that link. External links are never passed to it.

## Viewer `questionDecisionLocked` (ui 0.53.0)

Additive, one optional `Viewer` prop; Plannotator passes none, so its render is unchanged. Added for the Plannotator Inbox (step 3, decisions), where one message can hold a sent question and an open one. The Inbox no longer passes it: it records no decisions since #1985, parses its cards with `questionDecisionLines={false}` and locks sent questions with `questionReadOnly` instead.

- **`questionDecisionLocked?: (question: IndexedQuestion) => boolean`**: true for a question passes it neither `onToggleQuestionDecisionRecording` nor `onOpenQuestionDecision`, so its decision tag draws as a plain tag (on or dimmed off, as `questionDecisionRecording` says), exactly as under `readOnly`. Other questions in the same `Viewer` keep their switch and opener. Absent or false, every path is the one it was.

## Viewer `renderQuestionCard` and `renderQuestionBelowPrompt` (ui 0.53.0)

Additive, two optional `Viewer` props; Plannotator passes none, so its render is unchanged. Added for the Plannotator Inbox's replaced questions, where an agent supersedes an earlier question and the host draws it as a card nobody can answer.

- **`renderQuestionCard?: (question: IndexedQuestion, answer: QuestionAnswer | undefined) => ReactNode | undefined`**: a returned node is drawn in place of that question's answer card, inside a `<div data-block-id data-block-type="directive">`; `undefined` keeps the answer card. Adds no classes to the shared stylesheet.
- **`renderQuestionBelowPrompt?: (question: IndexedQuestion) => ReactNode`** (`QuestionBlock`'s `renderBelowPrompt`, through `BlockRenderer`'s `renderQuestionBelowPrompt`): host content right under a card's prompt, e.g. "Replaces <an earlier question>"; null for none.

## The composer handed to the host: `onHostDraft`, `stepPin`, `hideRedline` (ui 0.53.0)

Additive, all opt-in; Plannotator passes none of it, so its render is unchanged. Added for the Plannotator Inbox surface (PLAN step S1, `packages/inbox/surface`), the single-file build a phone's native shell hosts: the shell's own sheet writes every comment, so the viewers report what a comment would be on and draw no composer.

- **`HostDraft`** (`types`): `{ annotation, intent: 'selection' | 'compose', label?, cancel }`. `annotation` is the one a comment there would carry, with an empty `text`. `cancel()` drops the pending highlight or pin; a draft already replaced by a newer one ignores it. After saving, the host calls `cancel()` and draws the saved annotation through `annotations` / `applySharedAnnotations`.
- **`Viewer` `onHostDraft?: (draft: HostDraft | null) => void`** (and the same option on `useAnnotationHighlighter`): whenever the selection toolbar or the comment composer would open, the draft goes to the host instead (`'selection'` for a settled selection, `'compose'` for Comment mode), and null when it closes. A pinpoint tap opens it as `'compose'`; the next tap replaces an open draft. The document actions (Global comment, Copy), the code-block and table hover toolbars are not drawn, and a pinpoint tap on a code block does nothing. Ignored when authoring is off. `createAnnotationFromSource` was split into a side-effect-free `buildAnnotationFromSource` and the create step; created annotations are unchanged.
- **`HtmlViewer` `onHostDraft`** (and on `useHtmlAnnotation`): a text selection reports `'selection'`, a pin `'compose'` with the pinpoint label; the selection clearing reports null. Nothing of the package's toolbar or composer opens. Interact and Annotate set from outside need no new prop: `annotateModeActive` already is that seam.
- **`ViewerHandle.stepPin?: (direction: 'parent' | 'child') => void`**, implemented by `HtmlViewer` only: moves a pinned draft to the element around it, or back the way it came (then the first element child), by posting the new bridge message `plannotator-bridge-step-pin`. The bridge re-pins through its own pinpoint path, so the parent sees an ordinary pinpoint selection. Additive to the protocol: an older bridge asset (`bridgeScriptUrl`) ignores it, so `BRIDGE_PROTOCOL_VERSION` is unchanged.
- **`DiagramViewer` `onHostDraft?: (draft: DiagramHostDraft | null) => void`**: a click on a part reports `{ anchor, cancel }` (the ring stays drawn) and no `DiagramComposer` is rendered; the host passes the saved comment back in `comments`. Counts as being able to comment, like `onCreateComment`. `DiagramHostDraft` is exported from `components/diagram`.
- **`AnnotationToolstrip` `hideRedline?: boolean`**: omits only the Redline action, as `hideQuickLabel` omits Label.
- **Fix, `HtmlViewer` and `useHtmlAnnotation`:** both register their frame-message listeners in a layout effect instead of a passive one. A passive effect can run after a fast srcdoc frame has already posted the bridge's `ready`; the lost ready left the bridge with no input method or mode, so no pin could land (seen on a Linux WebKit CI runner in the surface's proof). Listening from the commit that inserts the iframe closes that race; nothing else changes.

## `HtmlViewer` `hostNavigates`, `ViewerHandle.revealPin` and `ViewerHandle.takeSelection` (ui 0.53.0)

Additive, opt-in; Plannotator passes none of it, so its render is unchanged. Added for the iPhone app's attachment screen (PLAN step M2): the app's `WKWebView` decides every link itself, and a link in an agent's page must reach it as a new window opened by a person's tap, which the app checks against its own record of the touch, rather than as a frame message, which a page's script can forge.

- **`HtmlViewer` `hostNavigates?: boolean`**: in Interact, a person's tap on a non-fragment link opens it as a new window (`window.open(href, '_blank', 'noopener')`; the srcdoc sandbox becomes `allow-scripts allow-modals allow-popups`) instead of being reported through the frame protocol, so `onOpenLink` does not fire for it. The host's web view hands the window to its own delegate, which decides it; the frame itself never navigates (the surface's CSP would refuse an off-folder frame load in any case). A scripted click (`isTrusted` false) opens nothing. In-page `#` links still scroll in the frame and an armed pinpoint tap still pins.
- **Bridge message `plannotator-bridge-set-host-navigates`** (`{ active }`), posted on ready while the prop is set. Additive to the protocol: an older bridge asset ignores it and keeps cancelling, so `BRIDGE_PROTOCOL_VERSION` is unchanged.
- **`ViewerHandle.revealPin?: () => void`** (`HtmlViewer`): scrolls the pinned draft into the middle of the frame through the new bridge message `plannotator-bridge-reveal-pin`, for a host whose own panel covers the page's lower part (the iPhone's comment panel shrinks the frame and the pin must stay in sight while Parent and Child move it). Additive to the protocol; an older bridge asset ignores it.
- **`ViewerHandle.takeSelection?: () => boolean`** (markdown `Viewer`, from `useAnnotationHighlighter`): with `onHostDraft` set on a touch screen, a text selection is no longer painted as a pending highlight, neither by the library at `touchend` (`highlighter.run()` is not called) nor when it settles (400 ms after the last `selectionchange`); painting replaced the system selection, and the iPhone's edit menu with it, before the person could reach the app's Comment. The host calls `takeSelection()` from its own Comment action: the same paint runs then and the draft goes out through `onHostDraft` as `'selection'`. Returns false with nothing selected in the document. Without `onHostDraft`, and with a mouse, nothing changes.

## Comments on part of an image (published in ui 0.54.0 and core 0.25.14; #2100; additive, needs a new core subpath)

Everything below is opt-in and byte-identical when a host passes none of it.

- **core `image-region`** (new subpath, so core must publish before ui): `ImageRegion` (`{ v: 1, src, sourceLine, box: { x, y, w, h }, naturalWidth, naturalHeight }`, the box in the image's own pixels), the fail-closed `parseImageRegion`, and `imageRegionLocationLines` / `imageRegionFileName` / `imageRegionSize`. `external-annotation` validates `imageRegion` on POST and PATCH with it (a PATCH may not clear it).
- **`Annotation.imageRegion`** (ui `types`, re-exports `ImageRegion` / `ImageRegionBox`). The highlighter and `annotationOwnsHighlight` skip such rows; the exporters print `Feedback on a region of the image <src>`, `Image: <src> (line N)` and `Region: x=… (of W×H)`; share links drop it.
- **`Viewer` `imageRegionComments`**, with `onDeleteAnnotation` / `onEditAnnotation`: the lightbox gets a Move | Region switch over markdown images, draws boxes, opens `CommentPopover` beside a box and saves an ordinary COMMENT through `onAddAnnotation`. Selecting such an annotation from outside opens the lightbox on it. **`ImageLightbox` `regions`** (`LightboxRegionComments`) and **`LightboxImage` `writtenSrc` / `line` / `blockId`** are the same seam one level down; `collectDocumentImages` fills `writtenSrc` and `blockId` from `InlineMarkdown`'s new `data-image-src` attribute.
- **`ImageZoomStage`** `drawing` / `onDraw` (`ZoomDraw`), `onViewChange`, `description`, `children`, and the handle's `zoomTo(box)` / `visibleBox()`; `imageZoom` adds `naturalBoxFromPoints`, `naturalBoxToStage`, `stageToNatural`, `visibleNaturalBox`, `viewportForBox`.
- **`CommentPopover`** `placement: 'side'`, `headerText`, `zIndex`; `computeCommentPopoverPosition` takes the placement as a third argument.
- **`AnnotationPanel` `imageRegionSrc`**: region cards show a crop thumbnail (absent: no crop, the file, size and line still show). The quick-actions footer is no longer drawn when it would hold no button.
- **`components/ImageRegions`**: `RegionToolStrip`, `RegionBoxLayer`, `RegionThumb`, `RegionCardInfo`, `RegionNumber`, `regionOf`, `imageRegionNumbers`, `imageSourceLine`, `loadableImageSrc`.

## Publishing & versioning

- **Unreleased: core and ui (HTML comments over several lines).** Nothing removed or renamed. A comment that starts a line and runs over several (a PR template's notes, a license header, a commented-out section) now draws nothing, whatever its lines look like. Before, its first blank line, heading or list item ended it and the rest printed. `parseMarkdownToBlocks` keeps it whole as text of the block it is in, where `InlineMarkdown` skips it; core `./markdown-structure` gains `htmlCommentEndAt`, which `findQuestionBlocks`, `resolveReferenceLinks` and `extractCandidateCodePaths` ask too, so a `:::question` in a comment is no question. One that never closes stays text. Only a document that printed such a comment changes, and one with `---` right under a comment (a rule again, not a heading) or a commented-out row right under a table (no row): its later `block-N` ids shift, stored comment positions there re-anchor through the text search, and a comment made on the printed words becomes unanchored (see the #923 note above for the same kind of caveat). A document whose comments were hidden already keeps every id, line and position. `linkLinesOf` (`LinkCardContext`) makes no card of a link inside a comment. New ui `utils/htmlComments` `withoutHtmlComments(text)`, for code that draws a document's text without `InlineMarkdown`.
- **Unreleased: ui (inline `<br>`).** Inline raw HTML now draws `<br>` as a real line break — a void element (`<br>`, `<br/>`, `<br />`, and HTML5's `</br>`), where the tag used to render as the four characters of text. It is the only new inline element, additive, and no attribute of the tag reaches the page. It is a DOM change after the tag: stored comment positions later in the same cell or paragraph shift; they re-anchor through the text search, but a comment whose quote included the literal `<br>` becomes unanchored (see the #923 note above for the same kind of caveat). Code spans and fences keep the literal text, as does a capitalised `<Br>` component name.
- **How to publish: `git fetch origin && bash <(git show origin/main:scripts/publish-by-hand.sh)`, never `npm publish` in a package folder.** One command from inside any clone, on any branch, even one without the script: it builds core, diagrams and ui (and the other hand-published packages) in a fresh checkout of origin's newest release tag (or `--ref`, e.g. `origin/main` once guides.show is deployed for it), skips versions npm has, runs the viewer pin `curl -I` check and `check:sibling-deps`, and publishes core before ui. The order notes below still say why. See "Publishing by hand" in `.agents/skills/release/SKILL.md`.
- **Unreleased: core (the old Plans page is gone). Breaking for a host that used it:** core removes two `exports` subpaths, `./plans` (`PlanRecord` and the plan library's shapes, `isPlanAssetPath`) and `./space-share` (`planSpaceShare`, `spaceCommentAnchor`, the hosted limits), with the Inbox's hidden Plans page and its share-to-hosted engine. One type loses a name: `InboxSidebarItem` (`./inbox-sidebar`) drops `"plans"`; `inboxSidebarCheck` still accepts it in a saved layout and leaves it out. Nothing else in core or ui changes. The space panel (`@plannotator/ui/components/space`) does not use either subpath.
- **Unreleased: ui (plan diff images, diagrams and badge).** Additive, nothing removed or renamed. `PlanCleanDiffView` draws `![alt](path)` as an image in every host: `ImageResolverContext` first, then the image URL seam (`setImageSrcResolver`) with the new optional `imageBaseDir` (also on `PlanDiffViewer`); before, without a resolver it drew `!` and a link. In the Rendered mode a changed image shows the old image dimmed with a red ring, then the new one with a green ring; Classic stacks them in its removed and added blocks. `PlanDiffViewer` draws an unchanged mermaid fence as its diagram in the Rendered mode (read-only `MermaidBlock`, lazy, through the exported `PlanDiffDiagramContext`); `PlanCleanDiffView` alone keeps fences as source. New opt-in `PlanDiffViewer` `hideExperimentalBadge` leaves the "exp" badge off the Rendered tab. New opt-in `PlanDiffViewer` `hideExit`, for a host that leaves compare mode from its own bar: no Exit Diff button, and the +N/−N badge shows as a label, not a button (`PlanDiffBadge` `onToggle` is now optional). No core change.
- **Unreleased: ui (directive cards that take comments, #4844).** Additive, nothing removed or renamed. `Viewer` gains **`directiveBlockTextComments?: (block: Block) => boolean`**: with `textComments`, a host card from `renderDirectiveBlock` for which it returns true is drawn without the `annotation-exclude` wrapper, so its words take comments like the rest of the document; the card marks its own chrome `annotation-exclude`. The Inbox's plan card (`:::plan`) uses it for its steps. Absent, or false: every host card is excluded, exactly as before. No core change this PR needs published (`./inbox-actions` re-exports the new `inbox-plan-block` names).
- **Unreleased: ui (code review draft context, #2588).** Hosts can pass `contextNotes` to `useCodeAnnotationDraft`, including an empty list before live notes arrive. Pass the active target's notes with `role: "context"`. The draft transport stores them in a separate optional `contextNotes` field. `onRestoreContextNotes` receives the saved notes and `patchChanged` on initial load and after a target switch. The recovery dialog and autosave pause apply to the reviewer's saved comments and viewed state.
- **Unreleased: ui and core (skills by harness, #6770).** Additive, nothing removed or renamed. `SkillRootId` gains `pi` (menu label Pi; Pi's own skill folder), so a host with an exhaustive `switch` or root-to-label map on it must add it. `SkillCatalogEntry` gains optional `roots?: SkillRootId[]`: every root a skill was found under, when more than one; `normalizeEntry` keeps the known ids. The Inbox's `inboxSkillFilter(reviewed, canvas, hosts?)` takes the thread agents' hosts; without them it filters as before.
- **Unreleased: ui and core (plugin skills).** Additive, nothing removed or renamed. `SkillRootId` (core `skill-references-render`, ui `skillCatalog`) gains `opencode`, `gemini` and `qwen` beside `claude`, `codex`, `universal` and `plannotator`, with the menu labels OpenCode, Gemini and Qwen. An unknown root still normalizes to `universal`, so a host with an exhaustive `switch` or root-to-label map on `SkillRootId` must add the three. A skill name may now contain `:` (`writing:writing`): `findSkillTrigger` and `findSkillReferenceTokens` accept it inside a name and trim a trailing run of `.` and `:` as punctuation ("try /review:" still names `review`).
- **Unreleased: core (code-path fences).** No name added, removed or renamed; results change for ordinary input. `withoutCodeBlocksAndComments` and `extractCandidateCodePaths` (`./extract-code-paths`) now take a fenced code block out exactly where the document renderer ends it (`codeFenceCloseIndex` in `./markdown-structure`): a fence opened with N backticks closes only at a line starting with at least N backticks (any indent, words after it go too), a fence nobody closes runs to the end, and `~~~` blocks are kept as text. Before, any ``` line closed a fence, `~~~` blocks were taken out and an unclosed fence was kept. So a path after a four-backtick fence that holds a ``` line is a candidate again, and the result no longer starts with the line break a removed block left.
- **Unreleased: ui (composer plain words).** No name added, removed or renamed. `ComposerTokenTextarea` (and `CommentPopover`'s composer): when the mirror has nothing to paint (no skill or mention token in the words, no `mirrorPaint`), the textarea draws its own words, as during IME composition: it carries `pn-ref-composing` and the mirror `style="visibility: hidden"` (it still lays out). Once a token or a paint is in, the mirror draws again. The markup changes for every host: with nothing to highlight, the textarea gets the class and the mirror the style. A host whose CSS forces the textarea's text transparent (as the Inbox's `.ib-rtext.pn-ref-input` does) must give `.pn-ref-composing` a colour, or plain words are invisible. A host's mirror-only styling (`mirrorClassName`) shows only while the mirror draws: keep the two layers' colour and metrics the same. A host that hit-tests the mirror's text (`caretRangeFromPoint`) must show it for that reading: hit testing skips a hidden box. Fixes the caret sitting ahead of the words where an engine lays a textarea out narrower than a div (iOS).
- **ui 0.71.5 + core 0.25.44: not yet published. Publish core first, then ui.** ui pins `@plannotator/core` `0.25.44` and `@plannotator/diagrams` `0.1.0` exactly. The previous published pair is ui 0.71.4 + core 0.25.43. Additive, nothing removed or renamed. A consumer gets:
  - core `./inbox-action-runs`: the run rules for a command in an action item (the Inbox's Run button beside Copy).
  - core `./html-diff`: `htmlDiff(oldHtml, newHtml)`, the tag-aware HTML diff (the new page with `<ins>`/`<del class="plannotator-diff">`), so a host can compute what `HtmlViewer`'s `diffActive` shows. It moved from `@plannotator/shared/html-diff`, which re-exports it. core now depends on `diff` (`^8.0.4`, already a ui dependency).
  - ui `AnnotationCard` `parts.type: false` (also through `AnnotationPanel` `cardParts`): the card draws no type word ("Comment") at the start of its header.
  - ui `Viewer` `commentWithin`: the box both comment composers stay inside (`CommentPopover` `within`; #4946). README § "Comment composers in a pane".
  - ui `HtmlViewer` `markerStates` (`selected` / `resolved` markers in the host's `--pn-marker*` colours, a lasting ring on the selected element, `annotations` kept in step after load) and `onMarkerLayout` (marker centres and the selected box in frame pixels, cut to the frame, at most once a frame), with the types `HtmlMarkerState` and `HtmlMarkerLayout` from `components/html-viewer` (#4946). New optional bridge messages `set-marker-states`, `set-marker-layout` and `marker-layout`; the protocol version does not move, and an older bridge asset ignores them. README § "Markers a host draws its own cards by".
  - ui `./components/space` and `./space.css`: the space screen (`SpaceState`, `SpacePeople`, `SpaceTabs`, `SpaceOverview`, `SpaceThread`, `KindIcon` and `kindTone`), moved from the Spaces app so the Inbox draws the same one. README § "Space panel".
  - ui `components/space`: the people card's popover mounts after the first draw (faces are plain buttons until then; hover, press and focus carry over), and a step's status is its icon's accessible name (`role="img"`), so a space's first open does without the popover's mounting and three nodes per step. README § "Space panel".
  - ui `components/space` live parts: `SpaceTabs` `pulse`, `SpaceFile` `live`, `SpaceLiveIcon`, `SpaceLiveName`, `spaceLiveEffects`, moved from the Spaces app with the rules in `@plannotator/contract` 0.2.0 (`/activity`, `/activity-rules`). README § "Space panel", Live.
  - ui `CodeFileView` `lineWidgets` (the type `CodeLineWidget`, with an optional `key`) and `lineDecorations` (`CodeLineDecoration`, and `lineDecorationCss` from `components/CodeFilePopout`): host rows under a line, and bars and tints in a stylesheet of their own; neither redraws the file. One change a host sees without doing anything: the line-click and line-selection callbacks follow whether `onAddAnnotation` is set, not its identity, so a host's inline callback no longer makes Pierre run a full render pass on each render (#4946).
- **Published 2026-12-11: ui 0.71.4 + core 0.25.43** (npm: core at 13:16 UTC, ui at 13:17 UTC). The entry below was written at the bump. ui pins `@plannotator/core` `0.25.43` and `@plannotator/diagrams` `0.1.0` exactly. The previous published pair is ui 0.71.3 + core 0.25.42 (2026-12-11). Additive, nothing removed or renamed. A consumer gets:
  - core `./inbox-plan-block`: the plan card's block parser (`parseInboxPlanBlock`).
  - core `./inbox-plan-decisions`: the plan card's decision rules (`inboxPlanDecisionChanges`, `inboxPlanChangesLine`).
  - ui `./components/shell` and `./sidebar-shell.css`: the sidebar shell (#4898).
  - ui `./components/plan-card`, `./components/plan-card/planModel`, `./components/plan-card/planDecisionsModel` and `./plan-card.css`: the plan card (#4899).
  - ui `./styles.scoped.css`: the package sheet scoped for a host page (#4900).
  - ui `QuestionBlock` `compact` and `Viewer` `questionCompact` (#4901).
  - ui `Viewer` `hideDocumentActions`; `code-block.css` is now part of the package sheet (#4902).
- **Published 2026-12-11: ui 0.71.3 + core 0.25.42** (npm: core at 05:01 UTC, ui at 05:13 UTC). The entry below was written at the bump. ui pins `@plannotator/core` `0.25.42` and `@plannotator/diagrams` `0.1.0` exactly. core must move: ui imports names from core that 0.25.41 does not have. A ui published first fails to install with ETARGET.
  - **core 0.25.42 is a patch.** No `exports` subpath added, removed or renamed, and no exported name removed. `./inbox-cloud` gains the assistant fence helpers, `InboxCloudRole`, `inboxCloudPresetRole`, the `chatgpt-dot` preset and `relayed`. `./inbox-types` gains `isInboxAssistantRelay`, `coordinator_note.kind: "assistant"` and the `cloud-dot` host. `lastNonNote` no longer reads past a passed-on note.
- **Published 2026-12-08: ui 0.71.2 + core 0.25.41** (npm: core at 16:07 UTC, ui at 19:03 UTC). The entry below was written at the bump. ui pins `@plannotator/core` `0.25.41` and `@plannotator/diagrams` `0.1.0` exactly. This pair carries what merged after the v0.29.18 tag, the commit core 0.25.40 and ui 0.71.1 were packed from. core must move: main added the subpath `./inbox-scheduled-words`, so the package smoke (`bun run --cwd packages/ui smoke:package`) failed against the published core 0.25.40, and ui now imports names from `./inbox-format` that core 0.25.40 does not have. A ui published first fails to install with ETARGET. Nothing under `packages/diagrams` changed, so diagrams stays at 0.1.0. The guide viewer's pin: built at Bun 1.4.4 from main at this bump, core 0.25.41 pins `viewer.CoXCkR8Q.js` and `viewer.CF9rR6Bn.css`; read the pin from the packed core and check guides.show answers 200 for both before publishing (see "guides.show before a core publish" below).
  - **ui 0.71.2 is a patch.** No `exports` subpath added or removed; nothing removed or renamed. The dates and times drawn by `AnnotationCardParts`, `MenuVersionSection`, `RefHoverCard`, the frame's `Card` and `lib/formatTime`, and `VersionsPanel` now come from core's `./inbox-format` helpers (`dayDate`, `monthDayClock`, `monthDayYear`, `mediumDateTime`, `weekdayName`). One change a host sees without doing anything: the frame's `formatTime` ("Oct 26, 9:14 AM") was always en-US and now follows the person's locale; the others already used the person's locale. `dompurify` moves from `^3.4.17` to `^3.5.0`.
  - **core 0.25.41 is a patch.** One `exports` subpath added, none removed or renamed, and no exported name removed. `./inbox-scheduled-words` holds `inboxScheduleWords` (moved from `./inbox-scheduled`, which still re-exports it) and the new `inboxScheduleWordsForPerson(schedule, locale?)`. `./inbox-format` gains `AGENT_DATE_LOCALE`, the type `DateInput`, `dateFormat`, `isEnglishDateLocale`, `monthDayTime`, `agentWhenTime`, `agentClockTime`, `dayDate`, `monthDay`, `monthDayYear`, `monthDayClock`, `weekdayMonthDay`, `weekdayName`, `dayOfMonth`, `hourOfDay` and `mediumDateTime`. `shortTime`, `whenTime`, `fullTime`, `dayWords` and `dateTime` take an optional `locale`; `clockTime` now takes a string, number or `Date` and an optional `locale` and `timeZone`; `./inbox-ship`'s `shipRowWords` and `shipTimeWords` take an optional `locale`. Results change for ordinary input: without a `locale`, these functions format in the runtime's locale, where core 0.25.40 always used en-US; under an en-US runtime the words are the same. Text an agent reads uses `agentWhenTime` and `agentClockTime`, which stay en-US. `./inbox-types` gains the optional `InboxMessage.coordinator_note`, and `isInboxNote` is true for a coordinator's `tell` note.
- **Published 2026-12-04: ui 0.71.1 + core 0.25.40, packed from the v0.29.18 tag.** Their numbers were set for v0.29.11 and the "ui 0.71.1 + core 0.25.40" entry below was written then, but the pair was published only on 2026-12-04, from v0.29.18. So it carries everything merged up to v0.29.18: that entry, the four lines that follow this one (they were marked "Unreleased, after 0.25.40 / 0.71.1" until this publish), and five core subpaths that no entry named, all added between v0.29.11 and v0.29.18: `./usage-metrics` (the usage report's facts, buckets and `parseUsageReport`), `./inbox-last-sent` (`inboxLastSent`, `inboxLastSentText`, `isInboxPersonSend`, `inboxBeforeSendSections`), `./inbox-diagram-part-quote` (`inboxDiagramPartQuote`, `inboxDiagramPartQuoteShown`), `./inbox-start-place` (`startPlaceOf`, `startPlaceKey`, `startPlaceRuntime`, `startPlaceBranchOk`) and `./excalidraw-file` (`parseExcalidrawFile`, `isExcalidrawDrawable`, `excalidrawPartKey`, `excalidrawElementLine`; ui's `utils/excalidraw` imports it). None was removed or renamed.
- **In ui 0.71.1 as published (Swarm, piece 1; merged after v0.29.11).** Additive, a no-op for a host that never sets it; no `exports` subpath added or removed, nothing removed or renamed. `ReplyBoxRecipients.many` and `RecipientControlProps.many` (`components/inbox-thread/reply`, the new type `RecipientPicks`: `ticks(row)`, `can(row)`, `onRow(row)`, optional `head(phone)`): with more than one recipient allowed, a tap on a row that `ticks` ticks it in or out by the host's rules and the list stays open, that row's name button becomes the checkbox (`data-recipient-pick`) and its circle only mirrors it (`aria-hidden`, `tabIndex -1`); `head` is drawn over the rows (the Inbox's swarm "Select all"). A phone's control gets `many` through `parts.PhoneRecipient`.
- **In core 0.25.40 as published (Swarm, piece 1; merged after v0.29.11).** Two `exports` subpaths added, none removed or renamed; nothing is removed. `./inbox-swarm-types` (`packages/core/inbox-swarm-types.ts`: the swarm record, its plan and the thread read's `swarm`) and `./swarm-skill` (the `/swarm` built-in skill's text) are browser-safe: no `node:`, no new dependency. ui does not import them, but the package smoke compares every core subpath with the published pin, so core must publish with them before a ui that pins it. `./inbox-types` gains `INBOX_SWARM_AGENT_SWITCH_SHOWN` (false: Swarm ships hidden, so `INBOX_CAPABILITY_AGENT_SWITCHES` and `INBOX_CAPABILITY_AGENT_IDS` leave it out) and `INBOX_CAPABILITY_SWITCHES` gains a `swarm` entry.
- **In ui 0.71.1 and core 0.25.40 as published (`@pierre/diffs` 1.7.2; merged after v0.29.11).** ui's `@pierre/diffs` pin moves from the prerelease `1.7.0-beta.3` to `1.7.2`. A host that pins its own copy at another version gets two copies. Nothing exported is added, removed or renamed. `CodeFilePopout` passes `cutLongLines: false` (from the new core module `@plannotator/core/pierre-long-lines`), an option only Plannotator's patched Pierre reads: there a long line is drawn whole, as before 1.7.2; an unpatched 1.7.2 ignores it and cuts the line behind its "Show full line" button. `CodeFilePopout` also drops a `prerenderedHTML` that holds such a cut (a server with an unpatched Pierre, like Pi's) and draws the file itself; a prerender with no cut is used as before. The same core module exports `PIERRE_CUT_LENGTH`, `hasLineLongerThanPierreCut` (Pi's server skips the prerender for such a file) and `prerenderHasCutLine`.
- **In core 0.25.40 and ui 0.71.1 as published (profile hover cards; merged after v0.29.11). Additive.** core adds one `exports` subpath, `./forge-profile-card` (`parseForgeProfileUrl`, `isProfileRef`, `profileAsForgeRef`, `profileAsCardData`, `GITHUB_LOGIN`, `GITLAB_NAME`, `PROFILE_BIO_MAX`, the types `ForgeProfileRef` and `ForgeProfileCardData`; browser-safe). ui imports it (`utils/profileLinkCards`, `components/ProfileRefCardView`), so **publish core before the next ui** and move ui's core pin with it. core also adds `forgeLoginOk`, `X_HANDLE`, `parseXProfileUrl` and the types `XProfileRef` and `XProfileCardData` there. ui also gains `RefCardProvider.local` and `providedRefCardLocal` (a provider's answer made from the link, the transport never asked), `utils/xProfileCards` (`xProfileCardProvider`) and `components/XProfileCardView`. ui gains, additively, `Viewer`'s `refUserLink` prop (each bare `@name`'s link, decided by the host; wins over `refRepo.users`) and the `RefUserLinks` type (`components/InlineMarkdown`), `RefCardProvider.onlyWithData` and `providedRefCardOnlyWithData` (`utils/refCardProviders`), `utils/profileLinkCards` (`profileLinkCardProvider`) and `components/ProfileRefCardView`. Nothing removed or renamed; a host that registers no new provider is unchanged.
- **ui 0.71.1 + core 0.25.40 (written at v0.29.11; published from v0.29.18, see "Published 2026-12-04" above).** ui pins `@plannotator/core` `0.25.40` and `@plannotator/diagrams` `0.1.0` exactly. core 0.25.39 and ui 0.71.0 (the entries below) were tagged with v0.29.10 but are not on npm at the time of writing (2026-12-01: npm has core 0.25.38 and ui 0.70.1). Their numbers are taken, so this pair uses the next ones and ships everything since core 0.25.38 and ui 0.70.1, up to v0.29.11: the 0.25.39 and 0.71.0 entries plus the lines here. Publish core 0.25.40, then ui 0.71.1; 0.25.39 and 0.71.0 need not be published. A ui published first fails to install with ETARGET. Nothing under `packages/diagrams` changed since v0.29.10, so diagrams stays at 0.1.0 (the 0.1.1 noted under ui 0.70.0 is still owed). The guide viewer's pin does not move from 0.25.39: packed at Bun 1.4.4 from this commit, and built again after the changes merged for v0.29.11 once the version was set, core 0.25.40 pins `viewer.Cn08fQEV.js` and `viewer.B-9Dyzd1.css`, which v0.29.10's `guides-show-deploy.yml` run deployed, and guides.show answered 200 for both before the v0.29.11 tag, so core can be published as soon as the tag is out (still check with `curl -I`, see "guides.show before a core publish" below). That pin is the v0.29.11 build's; the published core was packed from v0.29.18 and pins what that checkout built.
  - **ui 0.71.1 is a patch**, as 0.70.1 was: additions only, each a no-op for a host that never uses it, and no change a host sees without doing anything. No `exports` subpath added or removed; nothing removed or renamed. New icons for the Inbox's New message "Starts in" (#4364): `OrcaIcon` (`components/icons/AgentIcons`), and a `rex` entry in `APP_ICON_DATA` (`components/icons/AppIcon`, so `AppIcon` draws `id="rex"`). `ImageResolution`'s `unavailable` (`components/ImageResolverContext`) gains an optional `plain?: true`: the picture's alt text is drawn as plain text in its place, or nothing when it has none, with no placeholder and no tooltip (markdown images, inline `<img>` tags, `<img>` in raw-HTML blocks, a question card's `Shows:` and inline choice pictures). A renderer that does not read it (the plan diff's clean view) draws the placeholder, which fetches nothing either. A host that never sets it renders exactly as before (#4345). On core 0.25.40, ui's question cards draw the numbered list as the choices for the shape in the core entry below (#4344).
  - **core 0.25.40.** The entry below.
- **Core 0.25.40 (was "Unreleased: core, after 0.25.39", and the "after 0.25.40" entry merged before the v0.29.11 tag).** A patch, as every core change in 0.25.x. No `exports` subpath added, removed or renamed, and no exported name removed. Additive: `deriveInboxSubject` (`./inbox-questions`) takes an optional third argument `{ picturesAsWords?: boolean }`: a picture on the body's first line reads as its alt text, and a line of pictures without words is passed over. Absent, every subject is as before (#4345). `./inbox-types` gains New message's "Starts in" (#4364): the types `InboxStartIn` (`"inbox"` or an `InboxStartInPlace`), `InboxStartInPlace` (`"orca"`, `"rex"`, `"t3"`) and `InboxComposeStartIn`, the constant `INBOX_START_IN_PLACES`, the guard `isInboxStartIn`, and the optional `InboxDraft.start_in` and `InboxComposeLaunch.start_in`.
    Drafts under Inbox in the Inbox sidebar's default (#4359). `./inbox-sidebar` gains two exports, `INBOX_SIDEBAR_STORE_VERSION` (2) and `inboxSidebarReadStored(value)`, and `inboxSidebarForStore` now returns `v: 2` beside `top`, `bottom` and `hidden` (a reader of an earlier core ignores the key). `inboxSidebarReadStored` is `inboxSidebarRead` plus a one-time rule for config.json: a layout without `v: 2` whose top stack is exactly the old default's order (counting only the items it names) reads with Drafts under Inbox; any other order, and any marked layout, reads as saved. Results change: `INBOX_SIDEBAR_ITEMS` (`./inbox-sidebar`) lists `drafts` right after `inbox`, so `INBOX_SIDEBAR_DEFAULT.top` (and the Default and All at top presets, and Minimal's top) reads `search`, `new-message`, `inbox`, `drafts`, `grid`, `plans`, `board`, `scheduled`, `artifacts`, `reviews`, and `hidden` lists (kept in registry order by `inboxSidebarRead` and `inboxSidebarSetShown`) put `drafts` before `grid`. `inboxSidebarRead` keeps a saved layout's order as it was, Drafts last included (it now reads as Custom, not Default); a layout that does not name Drafts gets it under Inbox; an item a layout does not name is placed next to Drafts only where Drafts sits under Inbox, so a layout saved with Drafts last still gets Grid and Spaces under Inbox, as core 0.25.39 placed them. ui does not import `./inbox-sidebar`.
    Numbered choices when a bullet shares the label (#4344). One result changes for ordinary input: in a `:::question` or `:::question-multi` block with no `- [ ]` choices, when the `Recommended:` line names by its label an item of exactly one numbered list and a plain bullet has that same label too, `parseQuestionBlock` (`./question-block`) now takes the numbered list as the choices and keeps the bullets as context when every bullet's label (normalized) is one of the list's labels (a glossary of the choices); core 0.25.39 kept the bullets as the choices. The key stays and the choices change. A block with a bullet whose label the list does not hold (a list of steps that repeats one choice), a block whose label is only in the bullets, or one whose label is in two numbered lists, parses as before. ui's question cards parse through `./question-block`, so a ui on this core draws the numbered choices for that shape.
- **ui 0.71.0 + core 0.25.39 (tagged with v0.29.10; not on npm at v0.29.11, shipped by ui 0.71.1 + core 0.25.40 above).** ui pins `@plannotator/core` `0.25.39` and `@plannotator/diagrams` `0.1.0` exactly. ui 0.70.1 on core 0.25.38 are the newest on npm (ui 0.70.0 was never published; core 0.25.38's files match the v0.29.9 tag, ui 0.70.1's match `146ec33a94`), so both need these new numbers. This pair ships what merged after them, up to v0.29.10. A ui published first fails to install with ETARGET. Nothing under `packages/diagrams` changed since v0.29.9, so diagrams stays at 0.1.0 and the 0.1.1 noted under ui 0.70.0 is still owed. The guide viewer's pin moves: packed at Bun 1.4.4 from this commit, core 0.25.39 pins `viewer.Cn08fQEV.js` and `viewer.B-9Dyzd1.css` (0.25.38 pinned `viewer.DavhzFcH.js` and `viewer.CEDvPu6Z.css`), and guides.show answered 404 for both before the v0.29.10 tag. The tag's `guides-show-deploy.yml` run deploys them; publish core only after `curl -I` answers 200 for both (see "guides.show before a core publish" below).
  - **ui 0.71.0 is a minor.** No `exports` subpath added or removed; nothing is removed. A change a host sees without doing anything: the closed contents rail draws no annotation dots (#4249; see "Contents rail: no dots on the closed rail"). Opt-in, a no-op when absent: `MarkdownContentsRail` `fit` (the type `ContentsRailFit`, re-exported from `MarkdownContentsRail`; #4249; see "Contents rail: `fit`"). On core 0.25.39, ui's question cards draw a numbered list as the choices for the shape in the core entry below (#4318).
  - **core 0.25.39.** The entry below.
- **Core 0.25.39 (was "Unreleased: core, after 0.25.38").** No `exports` subpath added, removed or renamed, and nothing is removed. One type changes shape: `InboxQuestionToCheck` (`./inbox-questions`; the numbered-choices paragraph). Some results change for ordinary input (the last two paragraphs). Everything else is additive.
    Additive: `./inbox-artifact-pins` gains `inboxArtifactEditions` (a diagram's revisions, as `inboxDiagramRevisions` finds them, plus attached files with the same path, an image a message's text shows excepted; #4319). `./inbox-types` gains `isInboxRunDivider` (#4321), the optional `InboxListRow.guide_unanswered` and `guideHeldInNew` (#4322), and, through the files it re-exports, `inboxCardMessageBody`, `inboxCardAskBody`, `inboxCardStartBody` and `inboxCardMessageNotes` (`inbox-cards.ts`) and `PULLS_DETAILS_START` (`inbox-pulls.ts`) (#4324). `./inbox-cloud` gains `isInboxCloudAuthor`, and `./inbox-scheduled-types` gains `InboxScheduledBefore`, `InboxScheduledCloudChange` and the optional `InboxScheduledThread.approved_sha256` and `cloud_change` (#4324). `./inbox-wire-models` gains the optional `ListModel.whats_new_seen` (#4326).
    Numbered choices and the unmatched recommendation (#4132, #4318). Two changes a host may notice. First, `parseQuestionBlock` (`./question-block`) results change for ordinary input: in a `:::question` or `:::question-multi` block with no `- [ ]` choices, when the `Recommended:` line names no plain bullet by its label (at most by the start of one, or by its leading letter) but names by its label an item of exactly one numbered list at the block's indent (two items or more), that numbered list becomes the choices and the plain bullets stay context. A block with no bullets used to be a free-text question, so for that shape the question's `kind` and `key` change; with a bullet glossary the key stays and the choices change. Blocks with `- [ ]` choices, blocks with no `Recommended:` line and `:::question-text` blocks parse as before. Second, `InboxQuestionToCheck` (`./inbox-questions`) is now a union, not one interface: an entry has either `no_choices` (as before) or `recommended_unmatched` (a pick block whose `Recommended:` line names none of its choices: the line as read), and `inboxQuestionsToCheck` returns both kinds. A host that reads `.no_choices` must narrow first (`"no_choices" in entry`), or it stops type-checking and can print `undefined`. ui's question cards parse through `./question-block`, so a ui on this core draws the numbered choices for that shape.
    Other results that change for ordinary input: `INBOX_RECENT_ACTIVITY_HOURS` (`./inbox-types`) changes value from `3` to `8`: the Inbox list's Recent activity view reaches back 8 hours; no name or type changes, and a host that reads it gets the wider reach (#4320). `inboxThreadArtifactRefs` (`./inbox-artifact-pins`) folds a file attached again by later messages into one ref, as it folds a diagram's revisions: the newest send, keyed by the first send's id, every send in `revisionKeys`; a host that counts or pins a thread's artifacts gets fewer refs for a thread whose agent re-sent a file, and a pin under any send's id belongs to the folded ref (#4108, #4319). `isPersonLook` (`./inbox-folding`) is false for a routine's run divider, so a run starting no longer counts as the person looking (#4321).
- **ui 0.70.1: core 0.25.38 first, as for 0.70.0.** ui 0.70.1 pins `@plannotator/core` `0.25.38` and `@plannotator/diagrams` `0.1.0` exactly, the same pins as 0.70.0; core and diagrams do not change. One `exports` subpath is added, `./components/diagram/diagramMarks` (the light pin finder); none is removed or renamed. Four opt-in additions, each a no-op for a host that passes none of it (Plannotator's apps and the Inbox pass none); see their sections below:
  - A mark before the author's name on a comment card's "author · time" line: `configurePlannotatorUI({ commentCard: { bylineMark } })`, `AnnotationCardByline` `lead` and `AnnotationCard` `bylineLead`.
  - Native diagrams with the host's own comment cards: `Viewer` `onNativeDiagramPinsMove`, `nativeDiagramNotes`, `nativeDiagramMatch`, `nativeDiagramPopoutContainer`, `renderNativeDiagramAside` and `onNativeDiagramHostDraft`, and `nativeDiagramPinInContainer` and `nativeDiagramSpecId` from `@plannotator/ui/components/diagram` (the pin finder also from the light `@plannotator/ui/components/diagram/diagramMarks`). Every host gets one inert attribute: a comment pin also carries `data-native-comment`.
  - `Viewer` `commentsReadOnly`: a reader sees the page and its comments but cannot comment.
  - `configurePlannotatorUI({ globalCommentLabels })`: the host's words for a whole-page ("global") comment.
- **ui 0.70.0 + core 0.25.38: publish core first, then ui.** ui pins `@plannotator/core` `0.25.38` and `@plannotator/diagrams` `0.1.0` exactly. ui 0.69.0 on core 0.25.37 are the newest on npm, so both need these new numbers. This pair ships what merged after `b74c7695f3`, up to v0.29.9. A ui published first fails to install with ETARGET.
  - **diagrams stays at 0.1.0 for this pair; a 0.1.1 is owed.** npm has 0.1.0 (published 2026-11-24, from the source #3964 merged), and ui 0.70.0 pins it. That package lacks #3985's change to `src/routes.ts` (a link's caption moves along its route to clear group borders and arrowheads, and a caption that cannot fit names the parts) and the README sentence that says so; nothing else that ships differs. Plannotator, Pi and OpenCode bundle the workspace source, so they have the change; a host installing ui 0.70.0 from npm does not until diagrams 0.1.1 is published and a later ui pins it. The ui package smoke installs diagrams from the registry, so ui cannot pin a diagrams version that is not on npm yet: publish diagrams first, or teach the smoke to pack it locally as it does core.
  - **ui 0.70.0 is a minor.** Three `exports` subpaths are added: `./components/inbox-thread/reply` (the reply box, #4239, #4244), `./components/diagram/nativeDiagramDrawing` and `./components/diagram/nativeDiagramEnabled` (#3965). ui now depends on `@plannotator/diagrams` `0.1.0` (#3965). New opt-in API, a no-op for a host that passes none of it: `refRepo.users` (#4297), `resetCommentDrafts()` and `configurePlannotatorUI({ commentDraftStore })` (#4301), `Viewer` `imageRegionCreate` (#4301), `commentCard.bounds` (#4306), `ReplyBoxRecipients.rename` (#4260); see their sections below. The large picture view names a picture by its written file name before a hashed address (#4309).
  - **core 0.25.38.** The entry below.
- **Core 0.25.38 (was "Unreleased: core, after 0.25.37").** No `exports` subpath added, removed or renamed. One type loses names: `InboxSidebarItem` (`./inbox-sidebar`) drops `"feedback"` and `"shortcuts"` and gains `"help"`, so a host that names either old item must use `"help"`. One argument is stricter: `inboxThreadArtifactRefs` now takes messages whose `author` is an `InboxAuthor`, not just `{ kind: string }`, so a host passing a looser author no longer typechecks. Everything else is additive, but some results change for ordinary input (the last paragraph).
    `parseDiffToFiles` (`./diff-files`) starts a file only at a `diff --git ` that opens the patch or follows a `\n`, so a changed line holding a lone `\r`, U+2028 or U+2029 before the text `diff --git a/x b/y` no longer splits off a phantom file. `parseQuestionBlock` (`./question-block`) reads U+2028 and U+2029 as a space, so a choice, bullet or recommendation line holding one is no longer lost to the context (#4214). `InboxDeliveryReason` (`./inbox-types`) gains `"link"` (an agy CLI conversation not linked yet: a host with an exhaustive `switch` on it must add it), and `inboxDeliveryState` answers `saved` with that reason while the optional `InboxDeliveryConnection.link_command` is set; `./inbox-delivery-line` gains `inboxAntigravityLinkText`, `INBOX_LINK_COMMAND_COPY` and `deliveryLinePlainText` (a line as one sentence, its command inline), the optional `RecipientConnection.link_command` and `DeliveryLine.command` (a command the line ends with, drawn as code with Copy); `./inbox-types` gains `INBOX_ANTIGRAVITY_PRINT_META_KEY` and `antigravityPrintRun` (#4228).
    Native diagrams (#3965; see "Native diagram review"): `DiagramRenderKind` (`./annotatable`), `InboxAttachmentKind` (`./inbox-types`), `DiagramFamily` (`./diagram-anchor`) and `AnnotateContext.renderAs` (`./ai-context`) gain `"plannotator-diagram"` (a host with an exhaustive `switch` on any of them must add it). `diagramRenderKindForPath` returns it for a `.diagram.json` path, and `isDiagramRenderKind` accepts it. `./diagram-anchor` gains `NativeDiagramPoint`, the optional `DiagramAnchor.point` (`parseDiagramAnchor` refuses an anchor of that family without an id and a point) and `DIAGRAM_ANCHOR_EXPECTATION`; `spaceCommentAnchor` (`./space-share`) carries the point. `./inbox-types` gains `readInboxDiagramId`, the optional `InboxAttachment.diagram_id` and `diagram_file_id`, the label "Diagram" in `inboxAttachmentKindLabel`, and `inboxOpenInPolicy` treats the kind as it treats `mermaid`. `./inbox-artifact-pins` gains `inboxDiagramRevisions` and the optional `InboxArtifactRef.revisionKeys`: `inboxThreadArtifactRefs` folds a drawing's revisions into one ref keyed by its first attachment, and its message type's `author` is now `InboxAuthor`. `./inbox-skills-compose` re-exports `DIAGRAM_SKILL`.
    The canvas (#3963) and thread rename (#4247): `INBOX_LINKED_MARKS` gains `"canvas"` and `"thread-name"` (so `InboxLinkedMark` gains both; a host with an exhaustive `switch` on it must add them). `INBOX_CAPABILITY_SWITCHES` and `INBOX_CAPABILITY_SET_KEYS` gain `"canvas"` (so do `InboxCapabilitySwitchKey` and `InboxCapabilitySetKey`). `./inbox-types` gains `InboxReplySketch` and the optional `InboxMessage.sketch`. `./inbox-skills-compose` re-exports `CANVAS_SKILL`, `canvasSkill` and `canvasSkillBody`, and `inboxBuiltinSkillContent` takes an optional third argument, `threadId`, and gives the text of `diagram` and `canvas` too.
    Orca as a place new agents start (#4203): `./inbox-launch-choice` re-exports the new file `inbox-orca.ts`: `INBOX_ORCA_HOST`, `INBOX_ORCA_NAME`, `INBOX_ORCA_AGENTS`, `INBOX_ORCA_MIN_VERSION`, the `INBOX_ORCA_*` and `INBOX_RUN_IN_ORCA_*` words, `inboxOrcaStartingWords`, `inboxOrcaInTerminalWords`, `inboxOrcaNotPassedWords` and `inboxOrcaFallbackWords`. `./inbox-types` gains `InboxLaunchOrca`, `inboxLaunchInOrca`, and the optional `InboxLaunchRecord.orca`, `InboxRun.orca` and `InboxAgent.launch.orca`; `./inbox-run-line` gains the optional `InboxRunEvidence.orca`.
    An older Claude Code (#4266, #4272, #4273, #4283): `./inbox-types` gains `CLAUDE_CODE_MOD_MIN_VERSION` (`"2.1.287"`) and `claudeCodeTooOldForMod`, the optional `InboxAgentsModel.old_claude_code` and `old_claude_code_in_ms`, `InboxLaunchHeld` and the optional `held` on an `InboxComposeLaunch.not_ready` entry. `InboxAgentRow.tool.mod_off` is now also true when the `claude` on PATH is older than that version.
    The sidebar (#3970, #4253, #4280): `INBOX_SIDEBAR_ITEMS` puts `help` (the "?" menu) in place of `feedback` and `shortcuts`, and `copy-prompt`'s label is "Connect agent". `./inbox-sidebar` gains `FOLDED_INTO_HELP`, `inboxSidebarForStore` (the layout as config.json keeps it: with Help hidden, both old names hidden too), `inboxSidebarCapability` and the optional `InboxSidebarItemSpec.capability` (Reviews is `code_review`). `inboxSidebarCheck` still accepts the two old names.
    Reviews (#4250, #4268): `InboxLocalDiffAnswer.kind` gains `"last"`, and `inboxLocalWorkLabel` and `inboxLocalSameAsBase` take a wider argument that may hold it. `InboxReviewStart.ask` gains `"comments"`, which `inboxReviewStartOf` reads. Also new: `inboxStillOpenRevise` in `./inbox-questions` (#4251) and the optional `InboxIconSet.get.unreachable` (#4204).
    Results that change for ordinary input: `inboxStillOpenLine` and `inboxOtherStillOpenLine` end with one more sentence (`inboxStillOpenRevise`), and `INBOX_STILL_OPEN_LINE` matches a line with or without it (#4251). `inboxSidebarRead` never keeps Reviews hidden, and reads a layout that hid both Feedback and Keyboard shortcuts as Help hidden; `inboxSidebarSetShown` leaves the layout unchanged for Reviews; `INBOX_SIDEBAR_PRESETS.minimal` hides `help` in place of the two. `diagramRenderKindForPath` returns `"plannotator-diagram"` for a `.diagram.json` path, where it returned null. `transformPlanInput` (`./external-annotation`) refuses a bad `diagramAnchor` with new words (`DIAGRAM_ANCHOR_EXPECTATION`). `inboxReviewRows` puts a local thread whose ask is `comments`, with no review back yet, in With your agents (`feedback_sent`).
- **ui 0.69.0 + core 0.25.37: publish core first, then ui.** ui pins `@plannotator/core` `0.25.37` exactly. ui 0.68.0 on core 0.25.36 are the newest on npm (both published 2026-11-28 from `7af2947e27`), so both need these new numbers. This pair ships what merged after that publish, up to `b74c7695f3`. ui uses nothing new from core 0.25.37; the pin moves so that a host which also depends on core 0.25.37 gets one copy of core. A ui published first fails to install with ETARGET.
  - **core 0.25.37.** No `exports` subpath added, removed or renamed; nothing is removed. The root (`@plannotator/core`) gains the link tail helpers from the new file `link-tail.ts`: `LINK_TAIL`, `LINK_ULID_ID`, `LINK_PULL_KEY`, `LINK_BASE64URL`, `withoutLinkTail`, `routeIdWithoutLinkTail` and `linkEnd` (#3949).
    Text patterns that could take a very long time on unusual input now run in one forward pass, with the same results for ordinary text: `buildEmbedDocument` (`./html-embed`), `planPictureTypeOf` (`./plans`), `parseJsonc` (`./theme-import`) and `extractCandidateCodePaths` (`./extract-code-paths`, which also exports `withoutCodeBlocksAndComments`, the text its path scan reads). `parseJsonc` no longer drops a comma that has a value after it when a block comment sits on either side of that value. The new internal file `leading-comments.ts` has no subpath of its own.
    The `./inbox-*` subpaths gain, all additive: `InboxQuestionState` gains `"answered_in_reply"` and `INBOX_LINKED_MARKS` gains `"answered-in-reply"` (so `InboxLinkedMark` gains it; a host with an exhaustive `switch` on either must add it), with the types `InboxAnsweredInReply` and `InboxAnsweredInReplyRequest` in `./inbox-types`, `INBOX_LIVE_SITE_FEEDBACK_TITLE` and `INBOX_PULL_FEEDBACK_TITLE_LINE` in `./inbox-review`, and `QUESTION_AUTHORING_GUIDE` (`./question-block`) no longer tells agents to withdraw a question the person's reply settled in words (#4161). `./inbox-delivery-line` gains `INBOX_OFF_REPLY_TEXT` and `INBOX_OFF_LABEL`, and `InboxDeliveryReason` (`./inbox-types`) gains `"inbox_off"` (#4172). `./inbox-launch-choice` gains `OPENCODE_LIST_RUN_MS` (#4194). T3 Code launches (#3595): `InboxLaunchT3`, `InboxLaunchInner`, `inboxLaunchInT3` and `inboxRunInT3` in `./inbox-types`, where `inboxLaunchStops` takes a fourth argument `t3` (default `false`) and `isT3ThreadId` refuses a `launch:` placeholder; `INBOX_T3_DRIVERS`, `t3AgentName`, `t3NewestModelOf`, `t3ListedModelOf`, `launchInnerWords` and the type `T3ModelPick` in `./inbox-launch-choice`; the `INBOX_T3_*` and `INBOX_RUN_*T3*` words and `inboxT3RefusedWords` in `./inbox-run-line`. `./inbox-types` also gains `inboxSavedResume` (#4186); `"oh-my-pi"` in `InboxAgentId`, `INBOX_AGENT_IDS` and `INBOX_AGENT_LABELS` (an exhaustive `switch` on `InboxAgentId` must add it), `OMP_LOCAL_BUILD_REASON`, `inboxInstalledText` and `inboxInstallingText` (#3676); and the optional `InboxAgentsModel.note_texts` and `InboxPromptsSettings.rules.unsent` with the new type `InboxRulesUnsent` (#3598).
  - **ui 0.69.0 is a minor.** Two `exports` subpaths are added, `./components/comments` and `./comments.css` (the comments layout: `CommentsBeside`, `CommentsViewControl`, `useCommentsView`, `BESIDE_HOLD` and the helpers beside them; `onRoomChange` gets `{ gutter, tight }`, `BesideThread.placeAtTop` places a thread with no words at the top and opens a link to it beside the text, `keepsEscape` keeps Escape for a host element, `rail.overruled` may be a function read at each measure, and `list` puts the tight mark on the content's frame and sends `resize` as `beside` does; no Plannotator app hosts it, see "Comments beside the text" in `README.md`); none is removed or renamed; two unused exports are removed (next line). Also new: `components/AnnotationCard` (`AnnotationCard`, `AnnotationCardProps`, `AnnotationCardShownParts`, `RegionCardContext`), the panel's plan comment card exported for a host that places cards itself; `AnnotationPanel` draws its cards with it and its markup is unchanged, so Plannotator's own app does not change (#4185; see "The comment card on its own"). `useSharing` and the new `shareFragmentValue` in `utils/sharing` drop the punctuation a sentence put after a share link (`…#key=abc).`) before reading its payload, key or paste origin (#3949).
    `InlineMarkdown` finds the closers of comments, autolinks, wiki links, images, links, underscore emphasis, `\(` math and hard line breaks, and where inline HTML tags (`<img>` included) end, with the new `utils/inlineScan` (reachable through the `./utils/*` wildcard), so a paragraph renders in time that grows with its length; what it draws is unchanged. `matchInlineHtml` (`utils/inlineHtmlTags`) takes an optional second argument, the tag match when the caller already has it. A host's `BarePathContext.find` is now given at most 1024 characters past a place in a run with no white space, where before it got the whole run.
  - **Removed in ui 0.69.0, because nothing used them:** `components/diagramSourceAccept` (`DiagramSourceAcceptContext` and the type `DiagramSourceAccept`, also gone from the `components/diagram` barrel) and `DIAGRAM_REFUSED_RESULT` in `utils/diagram-render`, both added in 0.67.0 (#4146). The module had no `exports` subpath of its own (the `./components/*` wildcard reached it), so no subpath goes, but an import of either name now fails. An `accept` refusal still shows the fence as code, as before.
  - Check the guides.show viewer pin in the packed core (`curl -I`, see "guides.show before a core publish" below) before you publish core. #3949 changed the viewer (`apps/guides-show/viewer/hosted.tsx`) and no release tag has deployed it yet, so the packed `js` is expected to answer 404 until `guides-show-deploy.yml` runs on this commit.
- **Published: ui 0.68.0 + core 0.25.36.** ui pins `@plannotator/core` `0.25.36` exactly. ui 0.67.0 on core 0.25.35 are the newest on npm (both published 2026-11-28; their package files match the v0.29.6 tag, `c21f65e37b`), so both need these new numbers. This pair ships what merged after v0.29.6, up to v0.29.7 (`02d6d13412`). ui uses nothing new from core 0.25.36; the pin moves so that a host which also depends on core 0.25.36 gets one copy of core. A ui published first fails to install with ETARGET.
  - **core 0.25.36.** No `exports` subpath added, removed or renamed; nothing is removed. `./inbox-types`: the linked mark `decisions` in `INBOX_LINKED_MARKS` (so `InboxLinkedMark` gains it; a host with an exhaustive `switch` on it must add it) and the optional `InboxDecision.machine` (#4066). `./inbox-reply-draft`: the optional `DraftFileUploader.previewUrl(uploadId)`, the host's address for a held image, drawn in its tile when no local file is at hand (a reloaded draft, another window); without it the tile shows its kind's icon, as before (#4165). `./inbox-folding`: `holdingsOf` no longer counts as open a question that Mark read closed (it now asks `inboxQuestionWaitsForList`; #4160).
  - **ui 0.68.0 is a minor.** No `exports` subpath added or removed; nothing is removed. Changes a host sees without doing anything:
    1. **Input methods (#3689, #4162).** While an input method (Japanese, Chinese and others) is composing, Escape only ends the composition. It no longer closes or discards `CommentPopover`, the `AnnotationPanel` edit box and code comment card, `CodeFilePopout`'s comment, `ImageAnnotator`'s label, `DecisionControl`'s note, `DiagramComposer`, `DiagramSourcePane`, `Settings` and its Quick Labels tab, `AttachmentsButton`, a `RefHoverCard` card or `OptionPicker`. Enter where it saves or adds does nothing mid-composition. A key counts as composing when `isComposing` is true or `keyCode` is 229; `useMentionAutocomplete` and `useSkillReferenceAutocomplete` now also check `keyCode` 229. `dispatchShortcutEvent` (`shortcuts`) runs no shortcut on such a key, so a host's own scopes do not fire mid-composition. New: `holdsImeEscape(event)` in `utils/commentSubmitKey` (true, and the event's propagation stopped, for an Escape an input method holds).
    2. **`HtmlViewer` (#4152).** When a page removes or re-attaches a highlighted text node (the live Range collapses onto its parent), the bridge treats the highlight as lost. It comes back only on the same text nodes, inside its anchor; otherwise it is reported unanchored. `BRIDGE_PROTOCOL_VERSION` stays 2. The fix is in the bridge script, so a host that serves `bridge-script.asset.js` itself gets it only when it serves this version's file.
    3. **Compact panels (#2861).** A compact `SidebarContainer` slides in from the left over 180 ms (no motion under reduced motion); it slides out only when the host passes `closing` (below). `PlanHeaderMenu` with `compactTouchLayout` opens its Options menu as a dialog named "Options" that holds the page's scroll while open and closes with a swipe to the right.
    4. **`useLaunchAnnouncement` (#4067)** opens its dialog only while `ready` is still true: a gate that closed after the claim holds it.
    5. **Styles.** `theme.css`, and so `styles.css`, gains rules for `[data-pn-panel-side]`, `[data-pn-panel-state]`, `[data-pn-panel-drag]` and `html[data-pn-panel-scroll-lock="true"]`; they style only elements that carry those attributes (the panels in 3). `inbox-thread.css` gains the held look of the draft's Discard button while a Send is out (`.ib-draft-discard:disabled`, #4169), `.ib-dm-held` (#4066) and the code review Inbox welcome's `.ib-rwel-*` rules (#4067).
  - **Opt-in, a no-op when absent (#2861):** `OverlayScrollArea` `scrollMemory` (type `ScrollMemory`: a `Map` of scroll positions the host owns, and a key, so a list keeps its place when its panel closes and reopens); `SidebarContainer` `closing` and `scrollPositions`; `ActionMenu` `compactEdgeSwipe`. New modules under `./hooks/*`, used by Plannotator's own shells and not on the supported list above: `useEdgeSwipe`, `usePanelDrag`, `usePanelPresence` (with `PANEL_TRANSITION_MS`) and `usePanelScrollLock`.
  - Check the guides.show viewer pin in the packed core (`curl -I`, see "guides.show before a core publish" below) before you publish core.
- **Published: ui 0.67.0 + core 0.25.35.** ui pins `@plannotator/core` `0.25.35` exactly. ui 0.66.0 on core 0.25.34 are the newest on npm (both published 2026-11-26, after #4101), so both need these new numbers. This pair ships what merged after that publish. ui's `useExternalAnnotations` handles the `agent-gone` event that only core 0.25.35's `ExternalAnnotationEvent` has, so a ui published first fails to install with ETARGET.
  - **core 0.25.35.** No `exports` subpath added, removed or renamed. `./inbox-search`: words in double quotes are an exact phrase (`parseInboxSearchQuery`, `inboxSearchQuoted`, `inboxSearchPhraseOf`, `inboxSearchPhrasesHold`, `inboxSearchMarksFound`, the types `InboxSearchPhrase` and `InboxSearchParsedQuery`; #4117, #4124). `./external-annotation`: `ExternalAnnotationEvent` gains `{ type: "agent-gone"; gone: boolean }` (#3698); a host with an exhaustive `switch` on its `type` must add it. As published, core 0.25.35 also holds #4114: `fileNotFoundShort`, `fileNotFoundWords` and `fileNotFoundSentence` in `./inbox-types` (from the new file `inbox-file-missing-words.ts`), and `inboxQuestionMedia` in `./inbox-questions`.
  - **ui 0.67.0 is a minor.** No `exports` subpath added or removed; nothing is removed. New: `components/diagramSourceAccept` (`DiagramSourceAcceptContext`, a host's check of a fence's source before any engine runs; also in the `components/diagram` barrel) and `DIAGRAM_REFUSED_RESULT` in `utils/diagram-render` (#4146). Pele 1.13.0 (was 1.3.0), inline Pele diagrams fitted at most at their own size, the inline box growing by the zoom strip's band, and a sankey's header row dropped before Pele draws (#4113; see "What changed for hosts" under the Pele section). `useExternalAnnotations`' `onAgentGone`, `utils/sendFailure`'s agent-gone codes and `sendErrorAfterAgentGone`, `dismissSendFailureToast(kind)` and `CopyFeedbackButton` (#3698). `ViewerHandle`'s `openGlobalComment` and `copyDocument`, and its `reopenComment`'s `globalAnchor`, and `RailSheet`'s controlled `open` / `onOpenChange` / `trigger` (#3905). As published, ui 0.67.0 also holds #4151: `Viewer` and `DiagramBlock` read `onRestoreReport` through a ref, so a host that passes a new function on each render no longer re-runs the restore report on every render.
  - Check the guides.show viewer pin in the packed core (`curl -I`, see "guides.show before a core publish" below) before you publish core.
- **Published: ui 0.66.0 + core 0.25.34.** ui pins `@plannotator/core` `0.25.34` exactly. ui 0.65.0 on core 0.25.33 are the newest on npm (both published 2026-11-25 from `main` at `a45507c58a`), so both need these new numbers. This pair ships what merged after that publish. ui imports `BARE_MR_REF` from `@plannotator/core/forge-refs`, which 0.25.33 does not have, so a ui published first fails to install with ETARGET.
  - **core 0.25.34.** No `exports` subpath added, removed or renamed. `./inbox-types`: the list section `tagged` ("Tagged you", #4068; `InboxSectionId` gains it, `INBOX_LOCAL_SECTIONS` is the list without it, which this Inbox draws), `inboxSectionWaitsOnPerson`, `inboxGroupWaitsOnPerson` and `inboxEverySection`; the Oh My Pi runtime names (#4075); `inboxScriptAuthor` and `INBOX_SCRIPT_AUTHOR_NAME` (#3959); the linked marks `linked-reads` and `reply-drafts` (#3976, #3977); `skillReactionText` and `skillReactionShownBody`, re-exported from the new file `inbox-skill-reaction.ts` (no subpath of its own; #4097). **Removed:** `INBOX_RECENT_ACTIVITY_DAYS` (30) is gone; `INBOX_RECENT_ACTIVITY_HOURS` (3) and `INBOX_ACTED_KEPT_DAYS` (30) replace it (#4098). A host with an exhaustive `switch` on `InboxSectionId` must add `tagged`. `./inbox-permission`: an allow no longer carries `updatedInput` (#4048). `./forge-refs`: GitLab `!123` and `group/project!45` merge request refs (`BARE_MR_REF`, `readGitlabShortMr`, a `withoutRepo` option; `CROSS_REPO_REF_PATTERN` changed; #4096). `./inbox-reply-draft`: the linked machine's held draft rules (#3977). `./config-types`: `DiffOptions.powerUp` and `powerUpMotion` (#4057, #4070), `DisplayOptions.htmlAnnotateOnStartup` (#3874). `./diff-paths`: a binary path containing ` b/` stays whole (#3969).
  - **ui 0.66.0 is a minor.** One `exports` subpath is added, `./components/settings/reviewSettingsWords`. Nothing is removed: the names that moved into it are re-exported where they were. Changes a host may see: code review's Settings has one Reviews page (#4062, #4070), a launch dialog (#4076), GitLab merge request links in `InlineMarkdown` (#4096), the Annotate startup setting (#3874), the Code Font menu's web fonts (#4095), `QuestionOtherToolsContext` (#3731), `SkillsLine` `onOpen` (#4054).
  - Check the guides.show viewer pin in the packed core (`curl -I`, see "guides.show before a core publish" below) before you publish core.
- **Published: ui 0.65.0 + core 0.25.33.** ui pins `@plannotator/core` `0.25.33` exactly. ui 0.64.0 on core 0.25.32 are the newest on npm, so both need these new numbers. This pair ships what merged after the 0.64.0 / 0.25.32 publish, among them Shape removed from both packages (not additive: `exports` subpaths are gone in each), the decision shape in core (`./inbox-decisions`), ui's `pele` dependency, and `PopoverContent`'s `anchor`, `collisionPadding` and `container`. Check the guides.show viewer pin in the packed core (`curl -I`, see "guides.show before a core publish" below) before you publish core.
- **Published: ui 0.64.0 + core 0.25.32.** ui pins `@plannotator/core` `0.25.32` exactly. ui 0.63.0 (cut from `main` at `9cfbaf9b9c`) and core 0.25.22 are the newest on npm. core 0.25.32 was never published, so it is a new number and stays. This pair ships every section added to this file since `9cfbaf9b9c` that is still headed "unreleased", and the "Unreleased: core 0.25.23" to "0.25.32" bullets below. Sections headed "unreleased" that were already in this file at `9cfbaf9b9c` shipped in ui 0.63.0 or earlier. ui imports seven core subpaths that 0.25.22 does not have (`./html-block-anchor`, `./theme-file`, `./skill-references-render`, `./linear-ref-card`, `./inbox-reask`, `./problem`, `./problem-words`), so a ui published first fails to install with ETARGET. The packed core pins the guides.show viewer built from the checkout, so check that its `js` and `css` answer 200 on `https://guides.show/v1/` before you publish core (see "guides.show before a core publish" below).
  - **ui 0.64.0 is a minor, and not additive.** These change something for a host that does nothing:
    1. **Removed exports (#3383).** From `components/Settings`: `DIFF_STYLE_OPTIONS`, `OVERFLOW_OPTIONS`, `INDICATOR_OPTIONS`, `LINE_DIFF_OPTIONS`, `LINE_BG_INTENSITY_OPTIONS`. From `hooks/useAgentSettings`: `DEFAULT_TOUR_CLAUDE_MODEL`, `DEFAULT_TOUR_CLAUDE_EFFORT`, `DEFAULT_TOUR_CODEX_MODEL`, `DEFAULT_TOUR_CODEX_REASONING`, `DEFAULT_TOUR_CODEX_FAST`. From `components/AgentsTab`: `modelSupportsFast`. From `shortcuts`: `useReviewFileTreeShortcuts`, `reviewTourDialogShortcuts` and `useReviewTourDialogShortcuts` (the file `shortcuts/code-review/tourDialog.shortcuts.ts` is gone). `AgentsTab` props changed too (see "Agents tab: one launch pad").
    2. **`@pierre/diffs` is pinned to the prerelease `1.7.0-beta.3`** (was `1.5.2` in 0.60.0 to 0.63.0; #2990 moved it to `1.6.4`, then #3383 to the beta). A host that pins its own copy gets two copies.
    3. **Diagrams.** A failed Mermaid render stays inside its block. Math labels in Mermaid draw again (#3836), and they stay in place in Safari (#3864). A diagram label can no longer navigate, submit or press a control of the app by its id (#3842): Mermaid's label pass and the post-pass drop image maps, forms and their controls, `base`, and the `action`, `formaction`, `ping`, `target` and `usemap` attributes. Gantt labels draw outside their bars in the page's text colour (#3837). The wheel over a diagram, fence colours, image rows and raw HTML changed (see "Reading fixes").
    4. **Markdown.** Footnotes, `www.` and e-mail autolinks, character references and long-word wrapping (#3690). An author's text colour (`<span style="color: …">`, `<font color="…">`) is kept (#3378). A table indented under a list item keeps its header in place (#3314). Pictures, media and `<img>` tags inside a line are handled differently (see `InlineImageTagsContext` and "Reading fixes").
    5. **Questions:** the Other field takes several lines, a question card can show a proposed change (Where, Now and After; #3714).
    6. **`HtmlViewer`: `BRIDGE_PROTOCOL_VERSION` is 2.** A host that serves the bridge itself must follow "What a host must change for bridge protocol 2".
    7. **Look:** text contrast in the built-in themes is fixed (#3706). Nightfox (#3592) and Tritanopia (#3363) are new palettes. A host that renders `Settings` gets a "Source line numbers" row (#3373; off by default).
  - **Opt-in, a no-op when absent:** `configurePlannotatorUI({ diagramRemoteLoads: false })` (#3847; see "Diagrams that load nothing from another host"; a page CSP is still required for a guarantee); `ImageRetryContext` (#3867); `InlineImageTagsContext`; `RenderedMarkdown` `renderParagraph`; `Viewer` `questionTextComments`; the contents rail's `minHeadings` and annotation marks; the comment card's files, tool slot and host-kept draft; `acceptBehavior`; `utils/refCardProviders`; and the page frame (`./components/frame`, `./frame.css`).
  - **core 0.25.32** adds a runtime dependency, `croner` 11.0.0, which only `./inbox-scheduled` imports. No core subpath is removed or renamed. Some type fields are removed, and limits and caps changed: see the core bullets below.
- **Unreleased: core (the decision shape). Additive:** core adds one `exports` subpath, `./inbox-decisions` (`packages/core/inbox-decisions.ts`): the `plannotator.decisions` v1 shape of a thread's question cards and their answers, as the Inbox's Export decisions writes it, and its pure builder, nothing else: the types `DecisionExportV1`, `DecisionExportItem`, `DecisionExportChoice`, `DecisionExportPicture`, `DecisionExportState`, `DecisionExportInput`, `DecisionExportOptions` and `DecisionExportPictureSource`, the constant `DECISION_EXPORT_FORMAT`, and `buildDecisionExport` (stored records in, `{ doc: DecisionExportV1, pictures }` out). Names, fields and the `v: 1` marker are the ones `@plannotator/shared/inbox/decision-export` had, which now re-exports them, so the route's and the CLI's output is unchanged. The rules the builder runs on (a question's fate, the privacy scrub, the zone) are in `inbox-decision-rules.ts`, which ships in the package but is not in `exports`. Browser-safe: no `node:`, no new dependency. Nothing removed or renamed, and no other core export changes. ui does not import it, so ui's core pin does not move. The next core publish (0.25.33) carries it.
- **Unreleased: ui (Shape removed). Not additive:** the `exports` subpaths `./components/shape`, `./components/shape/scene/frame` and `./shape.css` are gone, with everything in `components/shape/` (`ShapeSurface`, `ShapeDiagram`, `ShapeDrawn`, `ShapeGrid`, `Pebble`, the scene player). A host that imported them must drop those imports. Nothing else is removed or renamed; `CommentPopover`'s and `CodeFilePopout`'s opt-in seams stay. ui 0.64.0 is already on npm with these subpaths, so the next publish of ui must carry a new version.
- **Unreleased: core (Shape removed). Not additive:** the `exports` subpaths `./shape-scene`, `./shape-animate`, `./shape-skill` and `./shape-kit.mjs` are gone (and `shape-kit.mjs` leaves the package's `files`). `./shape` keeps only the drawing rules an html diagram is checked by and the path and line parsers: `ShapeDrawnView`, `checkShapeDrawnView`, `ShapeCheck`, `SHAPE_LIMITS`, `shapeHtmlProblems`, `shapeCssProblems`, `shapeHtmlTags`, `shapeHtmlHasEventHandler`, `shapeHtmlDataCodes`, `shapeUrlAllowed`, `shapePaintAllowed`, `SHAPE_FORBIDDEN_TAGS`, `SHAPE_DROPPED_ATTRS`, `SHAPE_TOP_LAYER_ATTRS`, `SHAPE_URL_ATTRS`, `isShapeProjectPath`, `ShapeCodeTarget` and `parseShapeCodeTarget`; its other 66 exports (the board, version, note, stack and scene types and their checks) are removed. `./inbox-review` loses `inboxShowMeRequest`, `inboxDrawnViewOf`, `inboxReviewChapterDiagramDoc` (the constant `INBOX_REVIEW_CHAPTER_DIAGRAM_DOC` holds its Mermaid-only words), `INBOX_REVIEW_SKILL_TEXTS_WITH_SHAPE`, `INBOX_REVIEW_CURATE_DRAWING_LINE_NO_SHAPE` and `INBOX_REVIEW_DRAW_GONE`; the types `InboxShowMeTarget` and `InboxShowMePart` stay, for Ask turns an older Inbox stored. A host that imported a removed name must drop it. core 0.25.32 is already on npm, so the next publish of core must carry a new version.
- **Unreleased: ui (the page frame).** Minor: two `exports` subpaths are added, `./components/frame` and `./frame.css` (see `components/frame/README.md`). `useResizablePanel` gains `resizeTo(px)`, additive (keyboard resizing; clamped, applied and saved like a finished drag; a value that is not a finite number is ignored). Nothing is removed or renamed. `smoke:package` imports both new subpaths, and the strict-consumer gate checks `components/frame/index.ts`, `test-consumer/frame-example.tsx` and `test-consumer/frame-card-example.tsx`. Additive since: `VersionAuthor` gains `{ kind: "none" }` (no author line, no author in the row's name; a host that switches over `kind` exhaustively adds a branch), and the frame exports a card for a home of plans (`Card`, `CardRow`, `CardRows`, `CardFaceDocument`, `CardGrid`, `CardGroup`, `CardGroups`, `CardUpdatesPill`, `CardArrival`, `arrive`, `settleBatch`, `CARD_MOTIONS`), styled by `frame.css` with its motions in `card/motions.css`, which `frame.css` imports. Keyboard focus on a `CardRow` fills it with `--primary` at 16% (was 12%) and underlines its title; a pinned `CardRow` draws its own pin after the title and its action shows only on hover or keyboard focus; `CardRows` passes list props through and takes `actionAtRest` (`"touch"` by default, or `"never"`); `CardRow` gains `empty`; `CardUpdatesPill` is 20 px tall; a `CardRow`'s title keeps at least 40% of the row, and a `CardRows` under 713 px wide (its own width) shows no project rather than a cut-short one, and its grey line keeps 180 px in every row; a wide list is unchanged. No core change.
- **Unreleased: ui (Plan Width: Wide fills the space between the panels; #3952).** `PLAN_WIDTH_OPTIONS` (`utils/uiPreferences`) keeps three options; Wide gains an optional `fills?: true` and its `px` stays `1280`, so a host that reads `px` keeps compiling. New `getPlanMaxWidth(width): number | null` (null for Wide: no cap). `PlanDiffViewer`'s `maxWidth` accepts `null` (no cap, like the Viewer); with no `maxWidth` it still draws the 832 px card. A host that turns the option into a width should use `getPlanMaxWidth()` or read `fills`, or its Wide stays at 1280 px. Not opt-in: `Settings`' Plan Width preview, for every host that renders it, now fills its middle card for Wide, and the line under it no longer says "1280px" (the hint words are unchanged). Nothing removed or renamed. No core change.
- **Unreleased: core 0.25.32 (#3093, why gh or glab could not answer; shares the unreleased 0.25.32 with the Linear entry below).** Core adds two `exports` subpaths: `./problem` (the `Problem` shape a server sends for something that failed, with an optional `retry` flag that adds Try again after its action, and `problemOf`, which reads one off the wire and drops anything it cannot draw) and `./problem-words` (the one table of words for gh / glab states: `TOOL_WORDS`, `toolProblem`, `cardProblem`, `refUnsupportedLine`, and `commandHostTrusted`, the one rule for which hosts a sign-in command may name). `ForgeRefCardResult`'s failure gains an optional `problem`. Browser-safe, no runtime dependencies; nothing removed or renamed. ui, additive only: `components/ProblemNotice` and `forgetRefCard` (utils/refCard); no new seam. A host whose server sends no `problem` draws as before, except the link card's failure line, whose words now come from the shared table. ui pins core `0.25.32` exactly; bun.lock changes only the two core version lines. Publish core first.
- **Unreleased: core 0.25.32 (#3063 and #3146, Linear hover cards and the Linear key setting; on top of 0.25.31).** Core adds one `exports` subpath, `./linear-ref-card` (the Linear issue link parser, `findLinearIdentifiers`, `linearIssueUrl`, the card's `LinearCardFields`; browser-safe), and the type `InboxLinearKeyState` in `./inbox-types`; `forgeRefKey` (`./forge-ref-card`) no longer throws for a platform with no forge spec (a provider's ref, such as a Linear issue). Nothing removed or renamed. ui imports the subpath (`components/LinearRefCardView`), so **publish core 0.25.32 before the next ui**; ui pins `0.25.32` exactly and bun.lock changes only the two core version lines. ui gains, additively, `utils/refCardProviders` (`registerRefCardProvider`, `registerPlainTextLinker`), `utils/linearLinkCards` (`linearLinkCardProvider`, a `RefCardProvider` for Linear issue links), `components/LinearRefCardView` (optional `noKeyText`; `htmlAsText`) and four card parts exported from `components/RefHoverCard`; with nothing registered every host is unchanged (README "Hover-card providers and plain-text linkers").
- **Unreleased: core 0.25.31 (over Tailscale, only the owner; on top of 0.25.30).** No `exports` subpath added, removed or renamed; no function export removed. Three optional or wire-only type fields are gone: `InboxMessage.by_guest`, `InboxVoiceSettings.guest` and `InboxPromptsSettings.reminder.editable` (the Inbox no longer has a tailnet guest, so nothing set or read them). A host that read them treats every page as the owner's. ui pins core `0.25.31` exactly; bun.lock changes only the two core version lines. Publish core first.
- **Unreleased: core 0.25.30 (cloud agents; 0.25.29 is reserved by another branch).** New `exports` subpath `./inbox-cloud` (cloud agent presets, the wake's words and body, the setup Settings shows). `./inbox-types` gains `cloud_wake` on a message. No export removed or renamed. ui pins core `0.25.30` exactly; bun.lock changes only the two core version lines. Publish core first.
- **Unreleased: core 0.25.28 (limits removed; 0.25.24–0.25.27 are taken or reserved by other branches).** No `exports` subpath added, removed or renamed; no export removed. Behaviour changes a host may notice: `parseQuestionAnswer` keeps `text`, `other` and `note` whole and no longer cuts `selected` labels or their count; `parseQuestionBlock` takes a block of any length and keeps every choice (no 20 cap). `MAX_QUESTION_BODY_CHARS`, `MAX_QUESTION_CHOICES`, `MAX_QUESTION_SELECTED_CHARS`, `MAX_QUESTION_OTHER_CHARS`, `MAX_QUESTION_TEXT_CHARS` and `MAX_QUESTION_NOTE_CHARS` keep their values but are `@deprecated` and no longer applied. `inboxStoredAgentName` keeps a name whole. `INBOX_TAGS_MAX`, `INBOX_ACTION_NOTE_MAX`, `INBOX_CARD_NOTES_MAX` and `INBOX_CARD_REASON_MAX` are now `Infinity`. `GUIDE_EXTRA_INSTRUCTIONS_MAX_CHARS` is 12,000 (was 2,000). New: `isSecretEnvPath` in `./annotatable`, and `documentRenderKindForPath` answers `"code"` for a `.env` file. A host that checks answers or picks against these caps itself must stop cutting at them. ui pins core `0.25.28` exactly; bun.lock changes only the two core version lines. Publish core first.
- **Unreleased: core 0.25.23 (#3086, the Call tree).** Core adds one `exports` subpath, `./call-tree` (`plannotator.callTree/1`: the Call tree document, re-rooting at a hunk's function, its rows and search; browser-safe, no imports). Additive: nothing removed or renamed. ui does not import it; ui pins core `0.25.23` exactly only so `smoke:package` matches the source manifest. bun.lock changes only the two core version lines. Publish core 0.25.23 before the next ui.
- **Published: ui 0.63.0 + core 0.25.22 (2026-11-10, ui cut from `main` at `9cfbaf9b9c`).** ui pins `@plannotator/core` `0.25.22` exactly. Versions only: both are what `main` already holds since ui 0.62.0 and core 0.25.21 went to npm (2026-11-10). No `exports` subpath is added, removed or renamed in either package, and no export is removed. The only `package.json` edits are the two versions and the core pin. Every section below still headed "unreleased" and not marked ui 0.63.0 shipped in ui 0.62.0 or earlier.
  - **ui 0.63.0 is a minor, and not additive**: a host that does nothing gets new behaviour (1 to 4 below).
    1. **Click a word is ON by default.** In every `Viewer` that can annotate, in the Select input method, one click on a word highlights it 300 ms later (the toolbar, the composer or the label picker opens, as after a drag). Before, a click on text made nothing. **To keep the old behaviour**: `configurePlannotatorUI({ clickAWord: false })` for every Viewer, or the `Viewer` prop `clickAWord={false}` for one (the prop wins). Both are read when the Viewer mounts. See "Click a word".
    2. **`useAnnotationHighlighter` selection fixes, for every host of the hook, no option.** A drag let go outside the document now commits the last selection made inside it (a host that relied on "released outside makes nothing" gets its toolbar, composer or, in redline, the deletion); a drag the browser leaves as a caret is repaired; a press that moves under 4px with one or two characters selected is a click and makes nothing; a selection ending in skipped chrome ends at the last paintable text; a selection carrying words from outside the container makes no highlight. See "`useAnnotationHighlighter`: selection fixes".
    3. **`AnnotationToolbar` `closeOnScrollOut`** closes only when the whole selection (`touchAnchorRect`) is out of the window, and in `center-above` the toolbar's top is held at 8px or more, so it pins at the window's edge. A host that passes no `touchAnchorRect` closes by `element`, as before.
    4. **Plannotator Modern, dark, is a new palette** (PaulMillr's colours with the light half's blue; `themes/plannotator-modern.css`, `utils/themeRegistry`), and its dark syntax theme is the Pierre default (`utils/syntaxTheme`). Light draws as before. A host that offers this theme sees the new dark; nothing to do.
    5. **Opt-in, a no-op when absent:** `CommentPopover`'s card (only with `commentCard` on) shows its skill list outside the scrolling field and drags by its quoted words; `useDraggable(ref, { keepInside })`; `useSkillReferenceAutocomplete` `commands` / `onCommand` / `hostRowsFirst`; `SkillReferenceMenu` `groupHostRows` / `rowIcon`. New modules: `hooks/useClickWord`, `utils/clickAWordPolicy`, `utils/wordAtPoint`, `utils/caretAtPoint`. A stored input method `word` reads as `drag`; `InputMethod` is unchanged.
  - **core 0.25.22 is a patch**, as every core change in 0.25.x: additive, and ui imports none of it (ui pins `0.25.22` only so `smoke:package` matches the source manifest). `inbox-types` re-exports the new file `inbox-rows-words.ts` (the words and rules of `plannotator inbox rows`, `INBOX_ROWS_ASK_BLOCK`; no subpath of its own) and gains `InboxMessage.rows_ask`, `follows` on the Inbox's registry record, `continues` on a listed agent, and the row option `hidePulls` in `INBOX_ROWS_OPTIONS`. `inbox-sidebar`: `INBOX_SIDEBAR_ITEMS` gains `agents`, and `InboxSidebarPlace` gains `'middle'`; **a host with an exhaustive `switch` on `InboxSidebarPlace` or on the item ids must add the case**.
  - Re-run the `curl -I` check on the guides.show viewer pin in the packed `guide-viewer-manifest.ts` before publishing core.
- **Published: ui 0.62.0 on core 0.25.21 (2026-11-10, from `main`).** They carry the five bullets below. **core 0.25.20 was never published**: 0.25.21 carries its `./stack-layers` subpath.
- **Published: core 0.25.21 (launch-agents stack, #2376 to #2407).** Core adds three `exports` subpaths: `./inbox-run-line` (a launched thread's run line), `./inbox-permission` (a launched session's permission question; ui imports it in `components/inbox-thread/reask.ts`) and `./inbox-scratch` (scratch folders). ui pins core `0.25.21` exactly so `smoke:package` matches the source manifest. Core 0.25.19 went out from `main` (#2582) and core 0.25.20 is on `main` (#2612), both without these subpaths, so the stack takes 0.25.21. Core 0.25.21 is published from `main` after the stack merges there, never from a stack branch; publish core before the next ui.
- **Never published, shipped in core 0.25.21: core 0.25.20 (#2612).** Core adds one `exports` subpath, `./stack-layers` (which layer of a stack wrote each line: `mapStackLines`, `lineOrigin` and their types). ui does not import it; ui pins core `0.25.20` exactly only so `smoke:package` matches the source manifest. Publish core 0.25.20 before the next ui.
- **Published in ui 0.62.0, ui only: the Shape board at the top, a sign that it pans, Follow tags in free space.** Additive: `ShapeDrawn` `top` is new and opt-in, `pan` gains its fades and track, and `followPainter` exports `bestSpot` and `besideOf`. Where a Follow tag lands changes for every host (see "Shape: the board at the top, a sign that it pans, Follow tags in free space" below). No core change.
- **Published in ui 0.62.0 and core 0.25.21: What to know and What's changed are gone (#2703).** Not additive for a Shape host, with no seam: see "The bar" under "What changes with no seam" in "Shape: What to know (ui 0.62.0; not additive)" and the note at the top of "Shape: What's changed, and a board without its Code view" below. ui removes the export `ShapeChanged` (and `ShapeChangedProps`) from `./components/shape`, the file `ShapeChanged.tsx` and the `.shp-chg*` classes; none of them shipped in a published ui. Core: `shapeParts` lists no `know` or `changed` parts, and `diffShapeVersions` skips the ones a saved version carries and never lists either in `views`; `checkShapeBoard` still takes `views.know` and `views.changed`. Core adds or removes no export.
- **Published in ui 0.62.0 and core 0.25.21 (#2660).** Not additive for a Shape host: see "Shape: What to know (ui 0.62.0; not additive)" below. A new opt-in prop, `readFirst`, holds the behaviour; the Requirements view is gone with no seam. The UI imports `shapeViewContent` and `shapeViewNow` from core. If either version publishes before #2660 merges, it needs its own bump.
- **Published: ui 0.62.0 (#2596), on core 0.25.21 (#2596 itself changed no core).** Minor, and **not additive**: the Shape board's header changed (approval `shape-board-look`, q-a9a1bf61). See "Shape: the board header (ui 0.62.0)" below before you upgrade a host that styles or queries the board's header. No `exports` subpath is added, removed or renamed, and no export is removed. Three opt-in seams, each a no-op when absent: `CommentPopover`'s `errorText` (a `role="alert"` line under the header, `data-comment-popover-error`), `DocumentAIChatPanel`'s `hideProviderBar`, and `ShapeHost.sessionless` (no session line in the board's Ask panel). Not opt-in, for every host of `ShapeSurface`: a Change it the host did not take opens the composer again with the person's words and Shape's own line, `SHAPE_CHANGE_NOT_SENT`; an Ask the host did not take stays in the Ask panel with `SHAPE_ASK_NOT_SENT` (fixed English; a host cannot pass its own). Both are exported from `@plannotator/ui/components/shape`.
- **Published: ui 0.61.0 (#2585), after core 0.25.19.** Minor: two `exports` subpaths are added, `./components/shape` and `./shape.css` (see "Shape" below), and core 0.25.19 gains `./shape`. Nothing is removed or renamed. `smoke:package` imports both new subpaths.
- **Published: core 0.25.19 (#2582).** Core adds one `exports` subpath, `./inbox-review` (the Inbox's code review: the review skills' texts, the verdict words, `inboxThreadHadReview`, `inboxReviewTitleLine`); `inbox-types` gains `InboxMessage.review_verdict`, `review_comments_of`, `guide_viewed` and `InboxGuideRef.review` / `chapters`. ui does not import it; ui pins core `0.25.19` exactly only so `smoke:package` matches the source manifest. Additive ui changes in the same PR, for the next ui's notes: `DecisionControl` takes optional host-held notes (`drafts`, `onDraftsChange`; absent, unchanged), and `utils/skillCatalog` adds `reloadSkillCatalog()` and `onSkillCatalogReload(listener)` (`useSkillReferenceAutocomplete` reads the catalog again on a reload).
- **ui 0.60.0 + core 0.25.18: publish core first, then ui.** ui pins `@plannotator/core` `0.25.18` exactly. **Minor, not patch** (0.59.0 → 0.60.0): a host gains one new prop. Additive: no `exports` subpath is added, removed or renamed in either package, and no export is removed. The only `package.json` edits are the two versions and the core pin; no dependency or peer range changed. Cut from `main` plus this change. Against the npm tarballs, ui 0.59.0 differs from `main` only in this change, and core 0.25.17 only in the three files below.
  - **core 0.25.18** carries the data side of the Inbox's reply recipient (#2557) and two smaller changes; ui imports none of them and pins `0.25.18` only so `smoke:package` matches the source manifest.
    - `@plannotator/core/inbox-reply-draft`: `ReplyDraftSaveInput.recipients?: readonly string[]` (session ids, the first the one the reply answers, the rest tags; `[]` none chosen; absent, the draft keeps its recipients).
    - `@plannotator/core/inbox-types`: `InboxReplyDraft.recipients?: string[]`, `INBOX_REPLY_DRAFT_RECIPIENTS_MAX` (`INBOX_TAGS_MAX + 1`), `INBOX_SESSION_ID_PATTERN`, `InboxMessage.from_project?: { name; root } | null` (#2557); `INBOX_REPO_TTL_MS` (#2549); the DeepSeek Harness host `dsh` in `INBOX_HOST_NAMES`, `INBOX_WAKING_HOSTS`, `InboxAgentId`, `InboxToolHostId` and `InboxToolCostHost` (#2529).
    - `@plannotator/core/question-block`: `forEachTopLevelLine`, marked `@internal` (#2542).
  - Re-run the `curl -I` check on the guides.show viewer pin in the packed `guide-viewer-manifest.ts` before publishing core.

  What is new for a host since ui 0.59.0:
  1. **The person's chat text as typed.** `ChatTranscript` `keepUserBlankLines` (also on `ChatMessageView`, and `ChatMarkdown` `keepBlankLines` with `literalHtml`): each line break in the person's messages stays a line break, and a paragraph after 2 or more blank lines keeps them (up to 10), as the Inbox draws a person's reply (`keepBlankLines` with `SoftLineBreaksContext`). The gap is drawn as one `<br>` per blank line past the first, before the paragraph, so nothing new reaches the sanitizer. Off by default: the person's text renders as before, and the agent's text is never affected. See README "Floating chat window", "The person's text as typed".
- **ui 0.59.0 + core 0.25.17: core first (published), then ui.** ui pins `@plannotator/core` `0.25.17` exactly. **Minor, not patch** (0.58.0 → 0.59.0): a host gains new API (a parse option, a `Block` field, a setting, a `Settings` prop, theme switch exports and new modules, listed below). Additive: no `exports` subpath is removed or renamed, and no export is removed. The only `package.json` dependency edits are the core pin and `@plannotator/web-highlighter` `^0.8.2`; no peer range changed. Cut from `main` plus the version bump.
  - **core 0.25.17 is on npm** (published 2026-11-03; the npm tarball matches `packages/core` on `main` file for file, apart from the generated `guide-viewer-manifest.ts`). It adds two `exports` subpaths: `./inbox-project-labels` (#2526, the project label naming the Inbox window uses) and `./inbox-reply-draft` (#2525, the reply draft's file rules, `mapAnchor` for a long paste's place, and the `ReplyDraftStore` / `DraftFileUploader` seam the Inbox window's reply box uses). `inbox-types` gains the Customize rows names (#2516: `INBOX_ROWS_OPTIONS`, `InboxRowsOption`, `inboxRowsCanonical`, `inboxRowsList`, `inboxRowsRead`), and the Board's card helpers in `inbox-cards` changed (#2522, #2530, #2540). ui imports none of these; it pins `0.25.17` only so `smoke:package` matches the source manifest. **core 0.25.16 was never published**: 0.25.17 carries its subpath.
  - core 0.25.17's guides.show viewer pin (`viewer.BfflE3Ru.js`, `viewer.b_pZ_mPX.css`) answered 200 on `https://guides.show/v1/` and matched the manifest's SRI hashes when this was written.

  What is new for a host since ui 0.58.0:
  1. **The person's own line breaks** (#2527). `parseMarkdownToBlocks(text, { keepBlankLines: true })` records the blank lines (2 or more, capped at 10) typed before a paragraph as `Block.blankLinesBefore`, and `BlockRenderer` keeps that gap. With `SoftLineBreaksContext` (already exported in 0.58.0), text shows as typed. Opt-in: without the option, blocks and DOM are unchanged. See "`keepBlankLines` and `SoftLineBreaksContext`".
  2. **Hide the repository owner** (#2391). A new `hideRepoOwner` setting (cookie-only, default off), `utils/repoLabel`, and the repository chip in `DocBadges` and `PlanDiffViewer` reads it. **A host that renders `Settings` gets a new row in General by default**; pass `hideRepoOwnerSetting` to hide it. See "Hide the repository owner".
  3. **Theme switches are instant** (#2545). `ThemeProvider` holds `pn-theme-switching` (`THEME_SWITCHING_CLASS`) on `<html>` for 2 to 3 frames after each light/dark or palette switch, and a `theme.css` rule zeroes every transition on the page under it. New exports from `components/ThemeProvider`: `THEME_SWITCHING_CLASS`, `holdThemeSwitch()` (call it just before a host swaps the theme classes on `<html>` itself) and `extendThemeSwitch()`. A host that renders `ThemeProvider` has nothing to do, but **its own transitions are also zeroed for those frames** (an animated sun/moon toggle jumps). See "Instant theme switch".
  4. **`@plannotator/web-highlighter` `^0.8.2`** (#2544), the dispose leak fix. `dispose()` now removes the highlighter's handler from the module-wide error emitter, so a closed document's highlighter and the DOM it held can be garbage collected. Before, every open of a document leaked its DOM tree. No API change and nothing to do. The floor makes 0.8.2 certain; `^0.8.1` already allowed it.
  5. **Smaller, no action:** `SnoozeTimes` `onBack` is optional (#2523; absent, "Snooze until" is the menu's title, for a host that opens the times straight from a button); new `components/StartCutPath` (#2392, a path cut from its start with the last name whole); new `utils/uuid` `newUuid()` (#2509, a v4 UUID outside a secure context; `ImageAnnotator` uses it, so drawing no longer throws over plain http on another address); `inbox-thread/icons` gains `arrowRight`, `mailOpen` and `mail`. The contents rail did not change since 0.56.0.
- **ui 0.58.0 + core 0.25.15: publish core first, then ui.** Core 0.25.15 adds one `exports` subpath, `./inbox-snooze`, and ui 0.58.0 imports it, so ui pins `@plannotator/core` `0.25.15` exactly; `smoke:package` fails on a ui that names a core subpath its pinned published core lacks. Additive: no `exports` subpath is removed or renamed, no export is removed, and no dependency or peer range changed (the only `package.json` dependency edit is the core pin). Cut from `main` plus the version bump; 0.57.0 was cut from `f049d1088` on core 0.25.14 and is superseded by this release. Core 0.25.15's guides.show viewer pin (`viewer.D8s5nXA_.js`, `viewer.CfyK-nt_.css`) was served by guides.show when this was written; re-run the `curl -I` check on the pin you pack before publishing. What is new for a host:
  1. **Snooze menu** (#2497), `@plannotator/ui/components/inbox-thread/SnoozeMenu`: `SnoozeTimes` and `SnoozePicker`, host-neutral (props only, no fetch). Render `SnoozeTimes` inside your own Base UI `Menu.Popup` and post the `until` it gives you to your own backend; its look is the `ib-z*` rules in the generated `inbox-thread.css`. The presets, the Pick a time lists and the return rule come from the new `@plannotator/core/inbox-snooze`. `inbox-types` gains optional row fields (`snoozed`, `snooze_back`) and the `InboxListGroupId` type.
  2. **HTML viewer touch fixes** (#2494, `bridge-script.ts`): a tap pins on WebKit's touch model (the bridge puts a no-op click listener and a transparent tap highlight on `<body>` while armed in pinpoint; every HTML frame gets this, a mouse is unchanged), plus the opt-in `HtmlViewer` `touchSelection` prop and `ViewerHandle.revealPin({ clearBottom })`. See the `HtmlViewer` `touchSelection` section below. A host that passes neither sees no other change.
  3. **Smaller, no action:** the Inbox paste and reply-draft PRs (#2499, #2500) and the accounts and session-label work changed no file in the ui package.
- **ui 0.57.0: ui only. `@plannotator/core` stays at 0.25.14, and ui keeps pinning it exactly.** Additive: no `exports` subpath is removed and no dependency or peer range changed. Core files under `packages/core` changed since 0.56.0 (`inbox-codex.ts`, `inbox-types.ts`), but only comments and the Inbox tool-cost constants, and every `@plannotator/core` subpath ui imports exists in 0.25.14. Cut from `main` at `f049d1088` plus the version bump. What is new:
  1. **Chat transcript parity** (#2492): `richMarkdown` on `ChatTranscript`, `ChatMessageView` and `ChatMarkdown`, with bounded images that the transcript follows as they load. See README "Floating chat window", "Rich markdown".
  2. **Plannotator Modern theme** (#2498): a new palette, with syntax themes mapped to its code ground, a calmer dark Approve green, and BoardUI's MIT notice and credit.
  3. **Smaller, no action:** the Inbox option card fix (#2476) and the ref preview card's single-newline line breaks (#2488).
- **ui 0.56.0: ui only. `@plannotator/core` stays at 0.25.14, and ui keeps pinning it exactly.** Additive: no `exports` subpath is removed, no dependency or peer range changed (`postcss` is a devDependency for the sheet generator). Core files under `packages/core` did change since v0.28.37 (Inbox voice, projects, `shortAgentName`), but every `@plannotator/core` subpath ui imports exists in the tag, and ui imports none of the names those changes added. Cut from `main` at `a5707a547` plus the version bump. What is new, and what a host does:
  1. **Floating chat window** (#2452), `@plannotator/ui/components/chat`: `ChatFrame`, `ChatFrameLauncher`, `ChatWindowStore`, `ChatTranscript`, `ChatMarkdown`, `ChatComposer`, `chatMarkdownHtml`, `personMarkdownHtml`, and the hooks and types beside them. Required of a host that uses it: define the nine theme tokens listed in `components/chat/index.ts`, and add `components/chat` and `components/ui/{button,textarea}.tsx` to Tailwind `@source`. See README "Floating chat window".
  2. **Inbox thread parts** (`components/inbox-thread/*`: `GuideCard`, `ReaskNote`, `SkillsLine`, `FileName`, `Tip`, `icons`, `reask`) and the generated **`@plannotator/ui/inbox-thread.css`**. Import the sheet outside any cascade layer, after the base reset, and wrap the parts in `<div className="pn-inbox" data-pn-tooltip-root="">`. See "Inbox thread stylesheet". The parts are unstable until the set is complete.
  3. **Contents rail** (`components/MarkdownContentsRail`, `DeferredMarkdownContentsRail`, `DocumentContents`, `hooks/useHeadingScrollSpy`) and **`@plannotator/ui/contents-rail.css`**, moved from Workspaces. A host that has its own copy of the rail switches to these and imports the sheet outside any layer.
  4. **Diagram comments** (#2469, no API change): with `Viewer` `textComments`, a Mermaid or Graphviz fence takes comments on its parts. A host that passes `textComments` must keep the `DiagramBlock` annotation row and pass it back in `annotations`.
  5. **Smaller, no action:** `Viewer` `#anchor` and badge fixes, Windows path names, Tokyo Night Moon palette, Ask AI output sanitizing, `CodeSnippetPreview` and `useHoverPreview` extracted from `InlineMarkdown`.
- **ui 0.55.0: ui only. `@plannotator/core` is unchanged at 0.25.14** (nothing under `packages/core` moved since v0.28.37), so ui publishes alone and keeps pinning core `0.25.14` exactly. No guides.show deploy is needed. It is cut from `main` at `f103b6703` plus the version bump, and packed with `bun pm pack` from a clean `bun install --frozen-lockfile` at Bun 1.4.4. **No export name is removed** (checked name by name against ui 0.54.0 on npm), and peer ranges are unchanged. Hosts must act on these:
  1. **KaTeX 0.19.** `katex` is `^0.19.0` (was `^0.18.11`, which npm marks deprecated). Rendering is unchanged, but a host that serves its own `katex.min.css` should move it to 0.19. Mermaid 12.2.0 still declares `katex ^0.18.0`, so without action the install holds two KaTeX copies. Add a root override `"katex": "^0.19.0"` (`pnpm.overrides`, `overrides` or `resolutions`), or point Mermaid's `katex` at `utils/mermaid-math-slot`. See "KaTeX 0.19".
  2. **`HtmlViewer` `sandbox?: string`, for Workspaces.** The srcdoc frame's whole `sandbox` attribute. Workspaces passes `sandbox="allow-scripts"` so a shared document's `alert` / `confirm` / `prompt` cannot draw over its origin, and can drop its pnpm patch. Absent, the default stays `"allow-scripts allow-modals"`. See "`HtmlViewer` `sandbox`".
  3. **Smaller changes with no action.** A `Viewer`'s `#anchor` link looks the id up inside its own container, so a matching id elsewhere on the page no longer hides the target (#2316). Additive and inert until a host passes it (#2315): `Viewer` `onQuestionPictureZoom` (`BlockRenderer` `onQuestionPictureZoom`, `QuestionBlock` `onZoomChoice`), `ImageLightbox` `swipe` and `LightboxImage.name`, `imageZoom`'s `canPanToward`, and the new `hooks/useSwipeStep`.
- **core 0.25.14 / ui 0.54.0: both change. Order: `core` 0.25.14, then `ui` 0.54.0. guides.show is already deployed.** Both are cut from the v0.28.37 release tag, `1722a14de`, and packed with `bun pm pack` from a clean `bun install --frozen-lockfile` at Bun 1.4.4. The previous pairs were ui 0.53.0 and ui 0.53.1 on core 0.25.13 (0.53.1 was published from `b68f0be02`). ui pins core `0.25.14` exactly and imports four core subpaths that 0.25.13 lacks: `agent-switch`, `forge-ref-card`, `html-embed` and `image-region`. So core goes first. core 0.25.14 moves the guides.show viewer pin from `viewer.DERExLls.js` + `viewer.BjyNeslq.css` (0.25.13) to `viewer.SgPt8W-S.js` + `viewer.DejL7_DK.css`. guides.show deployed on the v0.28.37 tag: both files and all 59 `langs` chunks answer 200 on `https://guides.show/v1/`, and the two viewer files match the manifest's SRI hashes, so no manual deploy is needed. **No export name is removed from either package** (checked name by name against core 0.25.13 and ui 0.53.1). Peer ranges are unchanged. Some defaults and outputs change, so Workspaces should check these before it upgrades:
  1. **KaTeX 0.18 (ui dependency).** A host that loads `katex.min.css` itself must move it to 0.18, or equations lay out wrong (21 classes were renamed). `@pierre/diffs` 1.5.2 now logs `console.error` for a miscounted hunk. `mermaid` is 12.2.0 and `motion` is `^14.4.0` (was `^12.38.0`). See "Dependency bumps: KaTeX 0.18, @pierre/diffs 1.5.2, Mermaid 12.2".
  2. **Plans open in the Clean look.** `gridEnabled` now defaults to `false`, and a stored value counts only with the v2 marker `plannotator-plan-look-v2 = 'resolved'`. A host that renders no chooser (Workspaces) opens every user in Clean. To keep stored values, call `markLookAndFeelChoiceResolved()` before the first settings read. A host that writes `gridEnabled` itself must also call it, or the value is lost on reload. See the README's "Upgrade note: the plan look defaults to Clean".
  3. **Wider types** (a compile error only where a host passes a narrower type). `DocumentRenderAs` gains `'asciidoc'`, and `useSharing`'s `setRenderAs` parameter widens with it, so a host whose own state is typed `'markdown' | 'html'` must widen its setter ("AsciiDoc documents"). core `inbox-types`' `InboxQuestionRecord.kind` and `InboxQuestion.kind` become `InboxQuestionKind` (`QuestionKind | "action"`), so code that passes a record's `kind` to `QuestionAnswer` must narrow it first. `computeCommentPopoverPosition` takes an optional third `placement` argument.
  4. **Visible changes with no prop.** `Tooltip` is a borderless float that opens after 150 ms (`--float-shadow`; a provider's own delays still win). `ImageLightbox` zooms and pans: its DOM changed, and a click beside the image closes it. `ImageZoomStage` shows a one-time "Use ⌘ + scroll to zoom" pill. `Settings` gains an "Enter saves a comment" row in General (`hideEnterSavesComment` hides it). `AnnotationPanel` no longer draws an empty quick-actions footer. With `onNavigateAnchor` set, `#Heading` in a card's text links to that section (#1419). `HtmlViewer`'s srcdoc frame is `sandbox="allow-scripts allow-modals"`, so an annotated page can open `alert` / `confirm` / `prompt` (#2063). A lazy block whose chunk fails to load shows its failure inside the block (`components/LazyBlockBoundary`, #1618), and `ThemeProvider` keeps an inline `color-scheme` it finds on `<html>`.
  5. **Question cards** (plan review, annotate and the Inbox change too). A recommendation that names no choice is now one more answer row tagged Recommended: the "Suggested" line and its **Use** button are gone. A `Recommended:` that begins a choice's label names that choice. A `Context:` line after the prompt is context. A choice's markdown image is taken out of its label (`QuestionChoice.image`), so the export prints the plain label. Contract lines (`Stakes:`, `Shows:`, `Why:`, `Reversible:`) parse by default but draw only with `Viewer` `questionContractLines`. Each card tag carries `data-question-tag="<tone>"`. See "Question cards: a recommendation names the choice it begins; …" and "Question cards: contract lines and picture choices".
  6. **core output changes for Inbox helpers.** `composeInboxReplyBody` adds an "other questions open" line and takes optional `messages` / `replyTo`; `inboxDefaultSkip` always returns false; `formatQuestionAnswersSection` prints a `by_reply` skip as "Skipped by the person" and drops the "treat them as skipped" sentence; `QUESTION_AUTHORING_GUIDE` changed. See "A Send never skips on its own; one reply per session".
  Everything else is additive and inert until a host passes it: `Viewer` `belowTitle`, `imageRegionComments`, `renderDirectiveBlock`, `questionContractLines` / `questionPictureChoices` / `questionPictureBadge`; `QuestionPictureTiles`; `AnnotationPanel` `imageRegionSrc`, `renderCardBody` and `cardParts`' `text`; `ImageAnnotator` `escapeCancels` / `hint`; `ImageZoomStage` seams (`fitAxis`, `padding`, `overlay`, `wheelHint`, drawing); `CommentPopover` `placement: 'side'`; `CodeFileView` `extraCss`, `revealLine`, `onTokenTarget`, `onTokenNavigate` and `CodeAnnotation.outsideDiff`; `DecisionControl` `menuFooter` and the plan arm of `utils/decisionSpec`; `useLinkedDoc` `scrollViewport` / `restoreScroll`; `useRefHoverCards` `onlyWithData`, `RefHoverCards`, `refCardRouteTransport`; `configurePlannotatorUI`'s `richCopy`, `digitHexIssueRefs` and `refCardTransport`; the `enterSavesComment`, `documentTextSize` and `documentFontFamily` settings (`Settings` `showDocumentTextSize` / `showDocumentFont`, `hooks/useDocumentTextSize`, `hooks/useDocumentFont`); `Settings` `onPermissionModeChange` and `cookieHostSetting`; `utils/asciidocParser`; the `shortcuts` barrel's `reviewExplorerShortcuts` and OS helpers; and the other new modules (`components/ImageRegions`, `RefHoverCard`, `SendFailureToast`, `PlanDecisionMenuExtras`, `utils/richClipboard`, `utils/notion`, `utils/sectionRefs`, `utils/scrollAnchor`, `utils/commentSubmitKey` and more). Core adds the subpaths `image-region`, `inbox-actions`, `inbox-folding`, `inbox-delivery-line`, `inbox-open-questions` and `inbox-format` (Experimental), plus `agent-switch`, `forge-ref-card`, `html-embed`, `guide-builder`, `guide-builder-tools`, `guide-links`, `package-changes`, `package-changes-npm`, `product-feedback` and `update-exit-codes`. It also adds `annotatable`'s `DocumentRenderKind` helpers, `forge-refs`' cross-repo refs, `question-block`'s `findDirectiveBlocks` / `blockKeyHash8` / contract-line types, and many `inbox-types` additions. Before core 0.25.14 is on npm, `bun run check:sibling-deps @plannotator/ui` fails and the package smoke cannot install ui outside the repo.
- **core 0.25.13 / ui 0.53.0: both change. Order: `core` 0.25.13, then `ui` 0.53.0. guides.show is already deployed.** Both were published on 2026-10-18, cut from `main` at `7aba0e9a5` (#1985): the npm tarballs match that tree file for file, apart from the generated `styles.css` and bridge assets. That is later than the publish prep (#1898), so the pair also carries what merged between the two; the notable changes are listed after item 5 below. ui pins core `0.25.13` exactly and imports one core subpath that 0.25.12 lacks, `@plannotator/core/skill-reference-block` (#1914, from `utils/skillReferences`), so core goes first. core 0.25.13 moves the guides.show viewer pin from `viewer.BYGvfCcj.js` + `viewer.CBpqTZpM.css` (0.25.12) to `viewer.DERExLls.js` + `viewer.BjyNeslq.css`. Both files, `chunks/index.DfozTB5d.js` and all 59 `langs` chunks answer 200 on `https://guides.show/v1/`, and the two viewer files match the manifest's SRI hashes, so no manual deploy is needed. The previous pairs were ui 0.52.0 and ui 0.52.1 on core 0.25.12. **No export name is removed from either package** (checked name by name against core 0.25.12 and ui 0.52.1), but core removes two Inbox fields from three types (item 6), and these behave differently, so Workspaces should check them:
  1. **Block quotes and headings (ui `utils/parser`).** `parseMarkdownToBlocks` returns ONE `blockquote` block per run of `>` lines, its `content` the quote's inner markdown, rendered by the new `BlockquoteBlock` (fences, lists, nested quotes, tables inside one `<blockquote>`). Block ids after a quote that used to split shift down (restore re-anchors by text), and a host that reads a quote's `block.content` now sees fence and list markers. A heading now needs a space (or the line's end) after its `#`s, at top level too: `#123 fixed`, `#hashtag` and `#!/bin/sh` are paragraph text, no longer `<h1>`. See "Block quotes render their content (ui 0.53.0; …)".
  2. **Long choice labels (core `question-block`).** `parseQuestionAnswer` caps `selected` labels at the new `MAX_QUESTION_SELECTED_CHARS` (20,000) instead of 200, `canonicalQuestionAnswer` maps an answer an older build cut at 200 back to its full label, and `questionExportItems` passes `choices` for labels over 200 (`questionChoicesNeedCanonicalLabels`). A host that checks picks against the choices itself must not cut picked labels shorter than the labels it compares them with. See "Long choice labels are picked whole (core 0.25.13; …)".
  3. **Wider unions** (a compile error only in an exhaustive `switch`): `AgentToolHost` gains `'oh-my-pi'`; core `external-annotation`'s `session-closed` event has `by: "agent" | "session"` (ui's `useExternalAnnotations` passes it on, `utils/agentClosed` adds `closedReviewCopy`); core `inbox-types` gains the `"superseded"` question state and more `InboxRecordKind` / `InboxIdPrefix` members, and `inbox-questions` reads a bare negative word (`Stopped: no`) as no stop.
  4. **Smaller visible changes.** Core `CODE_FILE_REGEX` also matches `.mjs`, `.cjs`, `.mts` and `.cts`, so those paths link as code files; the Pi provider icon is the three-colour pi.dev mark (no longer `currentColor`); the question card's eyebrow pills share one 18 px box and an off decision tag is fainter; `hooks/useUpdateCheck` (Plannotator-only, see "not for hosts") no longer asks GitHub from the browser and returns null unless the server's advert is passed.
  5. **Questions (core `question-block`).** (a) `QUESTION_AUTHORING_GUIDE` was rewritten (2,213 to 2,654 characters) and now ends with an Inbox-only bullet naming `read_thread`, `supersedes` and `Replaces:`. A host that pastes the guide into its own agent prompts now passes on Plannotator Inbox wording; filter that bullet out or write your own. (b) `parseQuestionBlock` reads a `Replaces:` line whose every token is id-shaped (`msg_…/q-…`, or a bare `q-…`) into the new optional `ParsedQuestion.replaces` instead of context, wherever it sits in the block. Any other `Replaces:` line is prose as before, and `questionKey` is unchanged. (c) `QuestionAnswer` gains optional `by_reply` (kept by `parseQuestionAnswer` only beside `skipped: true`). `formatQuestionAnswersSection` prints such a skip as "Skipped (not answered in this reply)" and adds a count line telling the agent to treat those as skipped.
  Everything else is additive and inert until a host passes it: on `Viewer` `answerOnly`, `resolveLocalLink`, `questionDecisionLocked`, `renderQuestionCard` / `renderQuestionBelowPrompt`, `refRepo` and `onHostDraft` (also on `HtmlViewer` and `DiagramViewer`, with `DiagramHostDraft`); `ViewerHandle.stepPin` / `revealPin` / `takeSelection`; `HtmlViewer` `hostNavigates`; `AnnotationToolstrip` `hideRedline`; `RenderedMarkdown` `resolveLocalLink` / `resolveImage` / `headingAnchors`; the `PlanCleanDiffView` seams and `foldUnchangedPlanDiff`; `CodeAnnotation.markdownPreview`; `AnnotationPanel` `emptyHint`; `CodeFileView` (the body of `CodeFilePopout`, exported); the Oh My Pi setup hint; Plannotator's own update modules (`Settings` `updateCheckSetting`, `hooks/useUpdateToast`, `hooks/useUpdateCheckSetting`, `utils/updateNotice`). Core adds `crypto`'s `encryptWithKey` / `decryptWithKey` / `deriveRelayKeys`, `diff-files`' `isLineRangeInPatch`, `source-save`'s decided and cross-origin responses, an optional error on `serverSessionMismatchBody`, Inbox wire types (`inbox-attachments.ts`, `inbox-surface-bridge.ts`, both re-exported by `inbox-types`), and `annotatable`'s `isDotenvFileName(name)` (#1568): the dotenv-family rule on a file NAME (`.env`, any name ending in `.env`, `.envrc`, and `.env.*` outside the annotatable docs, so `.env.example` stays). The Inbox attachment rule and Plannotator's HTML asset route both use it; the attachment rule is unchanged.
  Merged after the publish prep (#1898) and shipped in this pair:
  6. **Inbox decisions removed (core `inbox-types`, `inbox-questions`; #1985).** The wire types `InboxQuestionRecord` and `InboxQuestion` lose `decision_on_answer` and `decision_id`, and the parser's output `ParsedInboxQuestion` loses `decision_on_answer`: code that reads them no longer compiles. `parseInboxQuestionBlocks` parses with `{ decisionLines: false }`, so a `Decision:` line in an Inbox question is context. The Inbox decision types and helpers that were on `main` between the two publishes (`InboxDecision`, `inboxDecisionWords`, the search `decision` group and others) were never published.
  7. **Question behaviour in every host** (plan review and annotate too): a choice question whose `Recommended:` names no choice shows its Suggested line, and a read-only card draws no empty Other row (#1906); "Accept recommended" stays on a pick-any card until the picks match, and a `Recommended:` list that names a whole choice whose description holds the separator now matches it (#1913); an answer's prompt is cut between grapheme clusters (`capQuestionPrompt`, #1906). For Inbox helpers: `composeInboxReplyBody` adds the still-open line to a reply with no answer (#1903), and `deriveInboxSubject` no longer cuts inside an emoji (#1899). See "Grapheme-safe cuts on `inbox-questions`", "Question prompts are cut whole", "Question cards: the Suggested line, the read-only Other row, a host status label", "A reply with no answers leaves the questions open" and "Accept recommended on pick-any questions".
  8. **Smaller changes.** `Tooltip`'s popup draws at `z-[110]` (was `z-50`) and carries `data-pn-tooltip` (#1982). Four default wires send `serverSession` once a tab has adopted one (`adoptServerSession`), and do nothing new otherwise: `ExportModal`'s notes wire, `PlanDiffViewer`'s VS Code diff wire and `useAgentJobs` (#1921), and `OpenInAppButton` (#1915), whose server now refuses an `/api/open-in` without a catalog `appId`. All four are on the unsupported list.
  Additive and inert until a host passes it: `Viewer` `questionDecisionLines` with core's `ParseQuestionBlockOptions` (`decisionLines`) on `parseQuestionBlock` / `indexQuestionBlocks` (#1985; see "Questions without decision lines"), `questionReadOnly`, `questionStatusLabel` (`QuestionStatusLabel`), `imageLightboxStepping` and `onImageClick`; `AnnotationPanel` `compareAnnotations`, `title`, `titleNote` and `cardParts`, and the export-only `exportLocation` field the exporters print under an entry's heading (#1931; described in `README.md`); `components/ComposerTokenTextarea`, `HumanOnlySkillNotice` `destination`, `renderSkillReferencesBlock`, `normalizeSkillContent`, `setSkillCatalogExportRegistration` and `configurePlannotatorUI`'s `skillReferenceExport` / `skillInstructionsDestination` (#1914); `components/HostTitle`, `utils/textCut` and `configurePlannotatorUI`'s `componentTooltips` (#1982); `components/ImagePeek` and `ImageLightbox` `images` (#1944); `Tooltip` `shouldOpen`, `container` and `escapePassesThrough`; `CodeFileView` `overflow`; `hooks/useOpenInApps` and `utils/storage`'s `getStoredOpenInApp` (#1920); `utils/pasteInsert` (`installPlainTextPaste`, the Chrome 155-156 macOS paste workaround Plannotator installs, #1970); `SessionBridgeInfo.interruptible`, `hasNonInterruptibleSession` and `SessionAskNotice` `canInterrupt` (#1807: a bridge that advertises `interruptible: false` gets no "Interrupt and ask now", and its Stop reads "Stop listening"). Core adds the subpaths `file-kind` (#1916), `inbox-search` (#1902) and `skill-reference-block` (#1914), `open-in-apps`' `checkOpenInAppId` (#1915), `markdown-structure`'s `codeFenceFor` (#1914), `question-block`'s `capQuestionPrompt`, `inbox-questions`' `cutText` / `sliceText` / `inboxStillOpenLine` and the person-thread names (`derivePersonThreadSubject`, `suggestPersonThreadName`, #1956), and `inbox-types` now re-exports `inbox-open-in` (#1920). Also new in this pair, for hosts that read the Inbox's wire: `inbox-attachments`' video support (the `"video"` kind, `INBOX_VIDEO_BLOCK_ID`, `inboxVideoMeta`, `readInboxVideoTime`, `formatInboxVideoTime`; #1931) and `InboxInlineImage` (#1944); and in `inbox-types`, `InboxAck` / `INBOX_ACK_LABEL` (#1947, #1980), `InboxDraft*` / `InboxCompose*` / `InboxUpload` and the `upl` / `drf` id prefixes (#1917), `InboxNotifyReach` / `InboxWindowPermission` (#1967), `InboxThreadNaming` / `InboxThreadNamedBy` (#1956), `INBOX_TOOL_COST` / `inboxToolCostText` (#1962), `inboxRowOffersMarkRead` / `inboxRowWaitsOnPerson` (#1926) and `THREAD_NAME_BIDI` / `THREAD_NAME_CONTROL`. ui also adds `collectDocumentImages`, `LightboxImage` and `lightboxImageName` beside `ImageLightbox` (#1944), `COMPOSER_TEXT_CLASSES` and `ComposerMentionChips` on `components/ComposerTokenTextarea` (#1914), and `useRememberedOpenInApp` / `loadOpenInApps` in `hooks/useOpenInApps` (#1920).
- **core 0.25.11 / ui 0.51.0: both change. Order: guides.show deploy, then `core` 0.25.11, then `ui` 0.51.0.** ui imports `canonicalQuestionAnswer` and `PI_THINKING_LEVELS`, which no published core before 0.25.11 has, and pins core `0.25.11` exactly. core 0.25.11 pins a new guides.show viewer stylesheet (`viewer.DuqkfIUz.css`, from the gruvbox fix #1721; the viewer JS `viewer.BYGvfCcj.js` is unchanged), which guides.show serves only after a deploy, so run the deploy by hand first (next bullet). **ui 0.51.0 is BREAKING for 0.50.0 consumers of the "Ask this session" exports**: it removes `findUsableSessionBridge`, `resolveSessionBridgeFallback`, the `'fallback'` `SessionAskAction` member, `SessionAskActions`' `fallbackLabel` and `DocumentAIChatPanel`'s `sessionAskFallbackLabel`, and makes a listed bridge the only Ask AI selection. Release notes must say so. Everything else is additive or a fix (including #1725's agent tool switch and offer); see "Ask this session (shipped in 0.50.0; …)", "Comment composer trim (0.51.0; …)", "Ask AI from a diagram comment (0.51.0; …)" and "Questions, restore, drafts and the rest (ui 0.51.0, core 0.25.11)".
- **guides.show before a core publish that moves the viewer pin.** guides.show deploys on Plannotator release tags only. When a core publish carries a new `guide-viewer-manifest` hash (any change to the shared CSS or the guide chain) and no release tag has shipped it yet, run the deploy by hand first (`gh workflow run guides-show-deploy.yml --ref main`), then check that `curl -I https://guides.show/v1/<css>` and `<js>` from the manifest answer 200. Otherwise every host's guide pages load without that asset (core 0.25.9 hit this; fixed by a manual deploy). The deploy is add-only. The manifest is no longer committed: core's `prepack` runs `bun run build:viewer-pin`, which writes it from the viewer built from your checkout, so pack from a clean `bun install --frozen-lockfile` at the CI Bun (1.4.4) on the commit the deploy ran from, and read `<js>` and `<css>` from the packed `package/guide-viewer-manifest.ts` (`tar -xOf <tgz> package/guide-viewer-manifest.ts`) for the curl check.
- **core 0.25.9 / ui 0.49.0 (question host seams): both change. Publish `core` first**: ui imports the new `@plannotator/core/markdown-structure` subpath and the new `findQuestionBlocks` / decision fields, so a ui on a published core 0.25.8 fails to compile in a consumer. See "Question host seams (ui 0.49.0, core 0.25.9)".
- **core 0.25.8 / ui 0.48.0 (questions in documents): both change. Publish `core` 0.25.8 first, then `ui` 0.48.0**, which pins core `0.25.8` exactly and imports the new `@plannotator/core/question-block` subpath. Core is a patch bump because its change is additive and pre-1.0 caret ranges would not accept a minor. See "Questions in documents (0.48.0, core 0.25.8)".
- **core 0.25.7 / ui 0.47.0 (host link widgets + model source hint + `persistViewedFiles`): both packages change, and both need unpublished upstream packages first.** Order: `@plannotator/atomic-editor` 0.9.0, then `@plannotator/markdown-editor` 0.5.0, then `bun install` here to refresh `bun.lock`, then publish `core` 0.25.7, then `ui` 0.47.0. ui pins core `0.25.7` exactly, `@plannotator/atomic-editor` `^0.9.0` and `@plannotator/markdown-editor` `^0.5.0`. See "Host link widgets (0.47.0, core 0.25.7)".
- **ui 0.46.1 (fix, ui only, core pin unchanged at `0.25.6`):** `useVimSelection` (mounted by every `Viewer`) now only clears a page selection whose anchor or focus lies inside the viewer's own container; with vim off it used to clear the WHOLE page's selection on every mount and `contentVersion` change, so a selection in another host panel vanished whenever the document behind it loaded or changed.
- **ui 0.45.0 (annotation card header slot + mentions on the card's edit box): `@plannotator/ui` only — `@plannotator/core` is UNCHANGED at `0.25.5`, so this publishes alone** (core 0.25.5 must already be published). Purely additive over 0.44.0, both props on `AnnotationPanel`: `renderCardHeader` (the header-row twin of `renderCardFooter`, wrapper `[data-annotation-card-header]`, renders under `readOnly`, open-document cards only in the All-files view) and `mentionSource` (the 0.43.0 type, applied to the card's EDIT box, saving `onEdit(id, { text, mentions })` only when a source was supplied and a pick survived). Nothing is removed, no new supported imports (`components/MentionAutocomplete` is internal glue), no export-, share- or archive-visible change, and Plannotator passes neither — `packages/editor` and `packages/review-editor` have zero source diff, and the panel is byte-identical to 0.44.0. Known difference from `CommentPopover`: no chips in the card's edit box (follow-up named in the section). See "Annotation card header slot and mentions on the edit box (0.45.0)".
- **ui 0.44.0 (mention token chips in the composer): `@plannotator/ui` only — `@plannotator/core` is UNCHANGED at `0.25.5`, so this publishes alone** (core 0.25.5 must already be published). Purely additive over 0.43.2: the `@Label` tokens a `mentionSource` composer inserted render as chips in the composer's existing highlight overlay, `MentionSource.tokenClassName?` lets a host restyle them (under the metric rule), `useMentionAutocomplete` also returns the surviving `mentions`, and `utils/composerTokens` joins the supported-import list. Nothing is removed, no export-, share- or archive-visible change, and Plannotator passes none of it — with neither `mentionSource` nor `skillReferences` the composer is byte-identical to 0.43.2. See "Mention token chips in the composer (0.44.0)".
- **ui 0.43.1 (`mentionSource` on the viewers): `@plannotator/ui` only — `@plannotator/core` is UNCHANGED at `0.25.5`, so this publishes alone** (core 0.25.5 must already be published). Purely additive over 0.43.0: `mentionSource` on `Viewer` and `HtmlViewer` (forwarded to every comment composer each mounts) and the optional `Annotation.mentions` field the picked ids land on, set only when a source was supplied and a token survived. Nothing is removed, no new modules, no export-, share- or archive-visible change, and Plannotator passes none of it. See "`mentionSource` on the viewers (0.43.1)".
- **ui 0.43.0 (host toolbar seams): `@plannotator/ui` only — `@plannotator/core` is UNCHANGED at `0.25.5`, so this publishes alone** (core 0.25.5 must already be published). Purely additive: `selectionActions` + `quickLabels` on `AnnotationToolbar` (forwarded by `Viewer`; `selectionActions` also by `HtmlViewer`), `mentionSource` on `CommentPopover`, an optional third `mentions` argument on that component's `onSubmit`, and the new supported modules `utils/selectionActions`, `utils/mentions`, `components/SelectionActionsDropdown`, `components/MentionPicker`, `hooks/useMentionAutocomplete`. Nothing is removed and Plannotator passes none of it. See "Host toolbar seams (0.43.0)".
- **core 0.25.5 / ui 0.42.0 (diagram FILES, `.mmd`/`.mermaid`/`.dot`/`.gv`): additive on both packages, so the next publish is core-first.** `@plannotator/core/annotatable` gains `DiagramRenderKind`, `diagramRenderKindForPath`, `isDiagramRenderKind` and `annotateDiagramRenderKind`, and its built-in annotatable sets now include the four diagram extensions (`shouldStripFrontmatter` returns false for them — Mermaid's `--- … ---` config block is content — and they can no longer be registered through `markdownExtensions`). `@plannotator/ui` gains `diagramDocumentBlocks(text, kind)` on `utils/parser` (the ONE `code` block a whole-file diagram source renders as), `shareableDocumentMarkdown(markdown, renderAs)` on `utils/sharing`, the `DocumentRenderAs` type on `types` (`'markdown' | 'html' | DiagramRenderKind`, re-exporting core's kind), and an optional `Block.diagramSourceLineOffset` that `DiagramBlock` prefers over `Block.startLine` when resolving a diagram comment's `sourceLine` (unset on every parser-produced fence, so fences are byte-identical). `useLinkedDoc`'s `renderAs`/`setRenderAs`/`LinkedDocLoadData.renderAs` widen from `'markdown' | 'html'` to `DocumentRenderAs` — source-compatible for a host that only ever passes the old two, but a host whose own state is typed `'markdown' | 'html'` must widen its setter. Since core changes, **publish `core` first** and update UI's exact core dependency before packing ui.
- **The pair 0.41.2 shipped as was `@plannotator/ui` `0.41.2` on `@plannotator/core` `0.25.4`.** Core is UNCHANGED from 0.41.1, so 0.41.2 publishes alone (`ui` only; core 0.25.4 must already be published). 0.41.2 ships the palette-derived Mermaid node shadow at a default of 70% (`DEFAULT_MERMAID_SHADOW_AMOUNT`) and the Settings → Display "Diagram Shadow" control (0 / 40 / 70 / 100); see "Node shadow (the one thing that is not a colour)" under "Theme-aware Mermaid diagrams (0.40.0)" for the mapping — no API removal, only additive exports (`buildMermaidShadow`, `DEFAULT_MERMAID_SHADOW_AMOUNT`, `utils/diagramShadow`).
- The pair 0.41.1 shipped as was `@plannotator/ui` `0.41.1` on `@plannotator/core` `0.25.4`. Core is UNCHANGED from 0.41.0, so 0.41.1 published alone (`ui` only; core 0.25.4 must already be published). 0.41.1 is two fixes over 0.41.0 with no API change — the diagram engine is loaded lazily by the first diagram fence instead of riding every document read, and a press on the canvas's own controls no longer comments on the part behind them; see "0.41.1 — the engine is lazy, and the controls are not part of the diagram". The 0.41.0 notes below still describe the engine itself.
- **The pair 0.41.0 shipped as was `@plannotator/ui` `0.41.0` on `@plannotator/core` `0.25.4`. Publish `core` 0.25.4 first, then `ui` 0.41.0** (both by hand from `main` after merge; CI never publishes these packages). 0.41.0 is the diagram engine (see "Diagram engine (0.41.0)"): one renderer slot and one canvas behind `MermaidBlock` / `GraphvizBlock`, the `components/diagram` surface, the Graphviz runtime slot with `@viz-js/viz` pinned `3.30.0`, and `Annotation.diagramAnchor`; core 0.25.4 adds the `diagram-anchor` subpath ui imports, so a ui 0.41.0 on a published core 0.25.3 would fail to compile in a consumer.
- The previous pair was `@plannotator/ui` `0.40.0` on `@plannotator/core` `0.25.3` (publish order the same). Three things shipped in 0.40.0: (1) **Mermaid 12.0.0**, pinned exactly (was `^11.17.2`): ELK layout by default for flowchart/state/class/ER/requirement, Safari 17.4+ / ES2024 floor, SVG ids byte-identical to 11 but `g.edgePaths` children now in declaration order, and the plan editor no longer imports `utils/mermaid-eager` (the lazy path is the default for everyone; hosts that want startup registration import the eager entry themselves) — see "Mermaid 12 (0.40.0)"; (2) **theme-aware Mermaid diagrams**: New additive exports `utils/mermaidTheme` (`buildMermaidThemeVariables`, `readThemeTokens`, `applyMermaidTheme`, `mermaidThemeKey`, `buildMermaidConfig`, `ensureContrast`, `isDarkBackground`, `MERMAID_THEME_TOKEN_NAMES`) and `utils/cssColor` (parser + OKLab/contrast toolkit). `MermaidBlock` now calls `useTheme()` and `applyMermaidTheme` before each render; `MERMAID_CONFIG`, `loadMermaidRuntime`, `mermaid-eager` and `securityLevel: 'strict'` are unchanged. A host whose document carries no theme tokens renders diagrams byte-identically to 0.39.0; a host that mounts `ThemeProvider` with `theme.css` gets diagrams in its palette and mode with no configuration. No new peer dependencies; core unchanged. See "Theme-aware Mermaid diagrams (0.40.0)".; (3) **element context through the host seam (#1521, #1549), which is what moves `core` to 0.25.3:** `@plannotator/core/html-anchor` gains `parseHtmlElementContext`, `MAX_ELEMENT_CONTEXT_BYTES` and `MAX_PAGE_URL_LENGTH`; `PersistedHtmlAnchor.elementContext?` and `HtmlAnnotationTarget.context?` now round-trip through `buildPersistedHtmlAnchor` and `projectHostThreads`. **Core changes here, so bump and publish `core` first** and update UI's exact core dependency before packing ui — a ui build that imports these from an older published core fails to compile in a consumer, the 0.38.0 failure mode. `@plannotator/ui/components/html-viewer` re-exports the validator, so 0.39.0's import site is unchanged, and rows without context stay byte-identical on the wire. `utils/parser` gains `includeOutline` on `elementContextExportBlock` / `exportAnnotationEntry`, and `exportAnnotationEntry`'s `includeRoute` now defaults to true per field. See "Element context through the host seam".
- The previous pair was `@plannotator/ui` `0.39.0` on `@plannotator/core` `0.25.2` (core unchanged; nothing under `packages/core` moved). UI 0.39.0 adds **element context** to raw-HTML and live-app pinpoint annotations (#1517, #1520): a new optional `Annotation.elementContext` (`HtmlElementContext` in `@plannotator/ui/types`) and `HtmlAnnotationTarget.context`, captured by the bridge at click time (tag, id, author classes, ancestor `path`, `role`, accessible `name`, an allowlisted `attrs` set with href/src scrubbed of query and fragment, rendered `text`, an adaptive collapsed HTML `outline`, child count, viewport `rect`, nearest `landmark` and `heading`, a `component` hint, and in live-app sessions `page`), hard-capped at 2 KiB serialized per primary and 1 KiB per extra target, and re-validated at the parent trust boundary by the new `parseHtmlElementContext` export of `@plannotator/ui/components/html-viewer`. New helpers on `@plannotator/ui/utils/parser`: `elementContextExportBlock(ann, { includeRoute })` (the fenced skeleton plus selector/path/role/name/attrs/text/box/near lines the full export now prints under a context-bearing comment) and `exportAnnotationEntry(ann, { includeRoute })` (one annotation as a standalone feedback entry, a pure helper for hosts; `AnnotationPanel`'s card chrome is unchanged from 0.38.2). The field is purely descriptive: `HtmlElementAnchor` and restore are untouched, no `BRIDGE_PROTOCOL_VERSION` bump, share links drop it like anchors, annotations without it export byte-identically, and the repaint path posts only anchors to the bridge. **Host persistence gap in 0.39.0 itself, closed in the next publish (#1521, #1549)**: as shipped, 0.39.0's `@plannotator/core/html-anchor` (`buildPersistedHtmlAnchor`, `projectHostThreads`) does not carry `elementContext`, so a host pinned to 0.39.0 that persists through those helpers drops it on save and must persist and project the field itself. The next publish carries it end to end — see "Element context through the host seam". Peer ranges are unchanged from 0.38.2: `react` / `react-dom` `^19.2.3`, `tailwindcss` as before, and `@codemirror/state ^6.7.2` beside `@codemirror/view ^6.43.10`. Decision-control change in the same window (#1516): the header primary reads `Send Feedback` / `Post Comments` with no inline count (`DecisionPrimary.count` removed; internal, not host-supported surface).
- Before that, `@plannotator/ui` `0.38.2` on `@plannotator/core` `0.25.2`. UI 0.38.2 keeps the type word in a titled alert's accessible name through a visually hidden `sr-only` span before the title instead of an `aria-label` on the title row (naming a generic `div` is prohibited by ARIA and WebKit drops it, so VoiceOver on Safari read only the bold title in 0.38.1), and loosens the React peer back to `^19.2.3` (0.38.1 declared `^19.2.8` only because the dependency batch moved it; nothing in the package needs a newer API). **Do not consume ui 0.38.0**: it imports `@plannotator/core/token-hover` (the hover-card trigger settings, #1462) but pins core 0.25.1, which never exported that subpath, so it fails to compile in any consumer; 0.38.1 is the same UI pinning core 0.25.2, which publishes `./token-hover`, the rotated `guide-viewer-manifest` pin, and the `config-types` hover fields (core 0.25.2 is the first core publish since 0.25.1 even though those changes landed over several releases; the package smoke now diffs the UI's core imports against the registry so an unpublished core subpath fails preflight instead of the consumer). UI 0.38.1 also aligns `@codemirror/state` to `^6.7.2` beside `@codemirror/view ^6.43.10`, so a consumer can no longer resolve two state copies. UI 0.38.0 also renders a GitHub alert's bold-only first body line as its title on the icon row (an emoji on that line becomes the icon; `<!-- icon: name -->` is stripped and resolved through the new `alertIconRenderer` seam, null by default; grammar in `utils/alertTitle`, importable by a host editor so it writes the bytes the reader parses; a fenced code block inside an alert body still renders as text, deferred because nesting a `CodeBlock` inside a block interacts with the positional annotation anchors and needs its own design). UI 0.38.0 carries the whole unified decision-control stack: the internal primitives (`DecisionControl`, `utils/decisionSpec`, `hooks/useDismissablePopover` — not host-supported surface, see the unsupported list; `useDismissablePopover` also replaced the hand-rolled dismissal inside `ActionMenu`/`ApproveDropdown`, both likewise unsupported) plus one blessed-barrel addition: `decisionControlShortcuts` on `@plannotator/ui/shortcuts` (pure scope data, fetch-free, same contract as the other scopes). The removal of `ToolbarButtons`' platform-mode `muted` prop is internal — `ToolbarButtons` is not host-supported surface. UI 0.37.0 added the Viewer-owned document-header seam (a new public API, hence the minor bump; 0.36.1 was reserved for it but never published) while retaining the `hideQuickLabel` and `StickyHeaderLane` seams from the 0.35.x and 0.36.0 releases; core 0.25.1 publishes the `annotation-threads` subpath already used by `AnnotationPanel` and `utils/parser`, and UI pins that corrected core exactly.
- Recent pairs, for the consumer's install matrix: ui 0.32.0 on core 0.25.0 (lockstep, `html-anchor`), ui 0.33.0 and ui 0.34.0 on core 0.25.0 (ui only), and ui 0.35.2, ui 0.36.0, and ui 0.37.0 on core 0.25.1 (0.36.1 was never published), ui 0.38.1, ui 0.38.2, and ui 0.39.0 on core 0.25.2, and ui 0.40.0 on core 0.25.3 (lockstep, `html-anchor` element context). Since then, from the registry: ui 0.41.0, 0.41.1 and 0.41.2 on core 0.25.4; ui 0.42.0, 0.43.0 to 0.43.2, 0.44.0, 0.45.0 and 0.45.1 on core 0.25.5; ui 0.46.0 and 0.46.1 on core 0.25.6; ui 0.47.0 on core 0.25.7; ui 0.49.0 on core 0.25.9 (core 0.25.8 and ui 0.48.0 were never published; their changes first shipped in ui 0.49.0 / core 0.25.9); ui 0.50.0 on core 0.25.10; ui 0.51.0 on core 0.25.11; ui 0.52.0 and 0.52.1 on core 0.25.12; ui 0.53.0 and 0.53.1 on core 0.25.13; ui 0.54.0 and 0.55.0 on core 0.25.14 (ui 0.55.0 and core 0.25.14 are the current `latest` once published). Do not consume ui 0.35.0 externally because its published manifest contains `workspace:*`; do not consume ui 0.35.1 because its exact core 0.25.0 dependency lacks the `annotation-threads` export. Do not consume ui 0.38.0 because its exact core 0.25.1 dependency lacks the `token-hover` export.
- When both packages change, **publish `core` first**: ui 0.32.0 imports the `@plannotator/core/html-anchor` subpath, which no earlier published core (0.24.0 and before) has, just as ui 0.29.0 needed core 0.23.0 for `@plannotator/core/annotatable`. Bump core, update UI's exact core dependency to the same new version, and run `bun install` so `bun.lock` records the new workspace versions before packing either package.
- The HTML annotation seams also changed the guides.show viewer **stylesheet** (five utility rules from `HtmlSurfaceControls`; the viewer JS is unchanged), so `packages/core/guide-viewer-manifest.ts` now pins a CSS hash that exists on guides.show only after the deploy workflow has published this build's `/v1/` assets. A guide exported from this build before that deploy would pin a stylesheet the host does not serve yet: **deploy guides.show before any release that ships this manifest.**
- UI declares the already published core version exactly in its source manifest. Do not replace it with `workspace:*`: direct publication can preserve that protocol and make the package impossible to install outside this repository. Bun links the local core workspace whenever its version matches the exact dependency. Before publishing, run `bun run --cwd packages/ui smoke:package`; it checks the source and packed manifests, required tarball subpaths, local Bun linking, and a real pnpm install in an external temporary consumer. When both packages change, publish **`core` first, then `ui`**.
- **`--provenance` only works from a supported CI environment (GitHub Actions OIDC)** — a local publish fails with `Automatic provenance generation not supported for provider: null`. Until a CI publish job exists for these two packages, local publishes drop the flag. Publishing under `--tag next` first lets the consumer preflight before `npm dist-tag add <pkg>@<version> latest` promotes it.
- `styles.css` is built by the `prepack` script (`bun run build:css`) so the published tarball always carries fresh precompiled CSS; since 0.33.0 `prepack` also runs `build:bridge-assets`, which generates the gitignored `bridge-script.asset.js` and `bridge-script.lite.ts` beside their source, and it now runs `build:inbox-thread-css`, which generates the gitignored `inbox-thread.css` from `packages/inbox/inbox.css`. All of them are in `files`, so a tarball built without `prepack` (a hand-rolled `npm pack --ignore-scripts`) would ship export subpaths that resolve to nothing; always build with `bun pm pack`. `smoke:package` fails if the sheet is missing from the tarball or a consumer cannot import it.
- There is **no CI publish job for these two packages yet** — first publish is manual from `main` after merge. (Wiring a CI publish job is a follow-up.)

---

## `Settings` `annotateParity` (shipped in 0.46.0)

`<Settings mode="annotate">` takes a new optional `annotateParity?: boolean`,
default `false`. **A host that omits it sees exactly the annotate Settings it
had**: General, Theme, Vim, Shortcuts, Files, plus the OpenCode agent-switch
row when `origin="opencode"`. Plannotator's own annotate app passes `true`,
which adds the plan-review document tabs (Display, Saving, Labels, Obsidian,
Bear, Octarine) and hides the agent-switch row, which only ever applied to
plan approval.

Within those tabs the plan-decision rows stay plan-only: Save Plans and the
three "Auto-save on Plan Arrival" switches. The Obsidian / Bear / Octarine
enable switches are the SAME cookies plan review reads on approve, so turning
one on from annotate also makes plan review save every approved plan there;
the annotate description says so. `mode="plan"` and `mode="review"` are
unaffected by the prop. Purely additive: no export, share or archive change.

---

## Diff file tree (0.50.0; no core change)

Asked for by a host that shows a read-only per-file diff list (one Pierre
`FileDiff` per file) and wants Plannotator's file tree beside it. The tree used
to live only in `packages/review-editor`, tied to the review's pickers, search,
worktrees and annotations. Its shared parts moved into this package; nothing
was rebuilt.

**What moved, and where.**

| From `packages/review-editor` | To `@plannotator/ui` |
|---|---|
| `utils/buildFileTree.ts` (trie, folders-first sort, single-child merge, root unwrap, counts, `getAncestorPaths` / `getVisualFileOrder` / `getAllFolderPaths`) | `utils/diffFileTree.ts`, generic over the file type (`buildDiffFileTree<F>`). The review file is now a re-export shim keeping its old names, with `FileTreeNode = DiffFileTreeNode<DiffFile>`. |
| `FileTree.tsx`'s expanded-folder state (expand all on a new tree, keep the active file's ancestors open, toggle, toggle all) | `hooks/useDiffFileTreeExpansion.ts` |
| `FileTreeNode.tsx`'s folder button and the file row's letter / name / counts layout, the `4 + depth * 8` indent | `components/DiffFileTree.tsx`: `DiffFileTreeFolderRow`, `DiffFileTreeFileRowContent`, `diffFileTreeIndent` |
| `FileRowBits.tsx`'s `ChangeTypeLetter`, `DiffCounts` | `components/DiffFileTree.tsx` (re-exported from `FileRowBits` so `SectionsPanel` is untouched). `ChangeTypeLetter` gained a `'binary'` status (B); the review never produces it. |

The `file-tree-item` CSS was already in `theme.css`. The new pieces are the
`DiffFileTree` component itself and its ARIA/keyboard handling.

**Since the aligned sidebar (approved design record "review-sidebar-aligned"),
the review draws its own rows.** Its Changes tree has its own folder row and
file row (`FileTreeNode.tsx`: 12 px indent steps on the panel's edges, `+`/`−`
in two aligned columns, `CountColumns` in `FileRowBits.tsx`); it no longer
renders `DiffFileTreeFolderRow`, `DiffFileTreeFileRowContent` or `DiffCounts`.
It still shares `buildDiffFileTree`, `useDiffFileTreeExpansion`,
`ChangeTypeLetter`, and `diffFileTreeIndent` (All files keeps that indent).
The atoms below are unchanged and stay the host's starting point for a custom
row; they no longer show what the review's rows look like.

**Review-only, and why.** The review's `FileTree` keeps its own wrapper and
rows, adding: the viewed checkbox and the
hide-viewed filter, stage controls and the staged/committed/untracked marks,
the annotation badge and `has-annotations` tint, the scroll-highlight row, the
"Copy path" context menu, the double-click handler, the panel header, view toggle,
diff-type / base / worktree / evolog pickers, search results, the nav rows
(PR overview, artifacts, call flow, semantic diff, all files), and its
**window-wide** j/k/arrow/Home/End shortcut (an app shortcut, gated on inputs,
menus and dialogs). None of those is a host concern, so `DiffFileTree` takes no
props for them; a host that needs any of them builds its own row from the atoms
(the review now goes further and draws its own rows, above). The review rows also keep their current DOM: no ARIA tree
roles were added there (that would be a behavior change to Plannotator's app,
out of scope here).

**Keyboard in `DiffFileTree`.** Handled on the tree element only. The file keys
match the review (ArrowDown/`j`, ArrowUp/`k`, Home, End select files in tree
order; nothing selected + Down picks the first file); focus follows the
selection, opening folders as needed. ArrowRight/ArrowLeft follow the WAI-ARIA
tree pattern for folders. Modifier chords pass through.

**Parity evidence.** Plannotator's code review was screenshotted on main and on
this branch with the same static patch (merged chains, A/D/R/M marks, nested
folders), at rest, after two `j` presses and after collapsing a folder: the
sidebar screenshots and its `outerHTML` were byte-identical.

## Comment composer trim (0.51.0; not breaking)

The visible submit hint added noise and is gone from `components/CommentPopover`.
The composer's one-click thumbs-up was removed in the same change and then
brought back before any release, so hosts see no API change for it.

- **Submit hint text removed** from both composer footers (popover and
  dialog): the `⌘↵` / `Ctrl+Enter` label no longer renders. The keyboard
  behavior is unchanged: `Mod+Enter` still saves.
- **`onQuickLookGood` stays** on `CommentPopover` (published in 0.32.0), with
  the same contract: optional, absent renders nothing, the parent owns
  creation and closing, disabled once anything is typed or attached. Only its
  look changed: it is now an emoji-only 👍 button beside Save (no "Looks
  good" text), named "Looks good" through `aria-label` and its tooltip, marked
  `data-quick-look-good`. It takes no key; `Mod+Enter` still saves. Like
  Save, a click clears the `draftKey` draft and returns focus to the opener.
  Its classes are all ones the pinned guides.show viewer CSS already has (the
  disabled grey-out is an inline filter), so it does not change that bundle.
  Why it is
  needed: a pinpoint click on an HTML / live-app element opens this composer
  directly and never shows the selection toolbar, so without it an element
  cannot get a one-click thumbs-up.
- **`handleCommentLooksGood` stays** on the `useHtmlAnnotation` return value
  (`components/html-viewer`), and `HtmlViewer` still passes it, so hosts that
  render `HtmlViewer` keep the button exactly as in 0.32.0 to 0.50.0. It now
  shares one commit path with `handleCommentSubmit` (`commitComposerDraft`),
  so the 👍 carries the same anchor, element context and shift-click extra
  targets as a typed comment.

`THUMBS_UP_LABEL` (`utils/quickLabels`) stays exported; the toolbar path,
the composer path and `HtmlViewer`'s id filter use it. The trust-boundary
clamp is untouched.

---

## Ask AI from a diagram comment (0.51.0; additive, no core change)

The diagram composer can offer the same "Ask AI" the markdown and HTML
composers offer. All new props are optional; a host that passes none of them
renders the composer it had (Cancel + Comment, no Ask AI).

- **`DiagramViewer` / `DiagramPopout` `onAskAI?: DiagramAskAI`** —
  `(question, anchor, additionalTargets) => boolean | void | Promise<boolean | void>`.
  `anchor` is the `DiagramAnchor` a comment on that part would carry
  (`sourceLine` already in document lines). Resolve `false` (or throw) to keep
  the draft open; anything else closes the composer. The button is disabled
  until text is typed and has no key binding: Enter stays Comment.
- **`MermaidBlock` / `GraphvizBlock` (`DiagramBlockProps`) `onAskAI?: CommentAskAIHandler`**
  and **`askAISourcePath?: string`** — the same handler `Viewer` /
  `CommentPopover` take. The block builds the `CommentAskAIContext` with
  `utils/diagramAskAI`'s `diagramAskAIContext`: `kind: 'selection'`, label
  `"Mermaid diagram node D"`, `text` = the part's label, and `detail` = the
  export's location line (`diagramAnchorLocationLine`), the engine and family,
  and the diagram source (bounded to 40 lines / 4000 chars, grown outward
  from the part's line so the part is always in it; a single line over the
  budget is cut with `…`) in document lines. `detail` is the #1694 field that
  `buildDefaultPrompt` puts on the user message before the question. Ignored
  when `readOnly`. A question asked in the popout closes the popout, since it
  covers the panel the answer streams into.
- **`Viewer`** forwards its existing `onAskAI` to its diagram fences (and the
  `sourcePath` it already sends from the markdown composer), so a host that
  passes `onAskAI` to `Viewer` gets Ask AI on diagram comments too. A host
  that wants Ask AI on text but not on diagrams has no switch for that yet.

Pinned by `components/DiagramBlock.askAI.test.tsx` and
`utils/diagramAskAI.test.ts`.

---

## Ask AI names a text selection's source lines (ui 0.52.0; additive, no core change)

An Ask AI question asked from a markdown text selection now says which
source lines the selection is on, so a phrase that occurs more than once in
the document is no longer ambiguous (#1731). Nothing to pass; a host that
ignores the new fields keeps working.

- **`CommentAskAIContext.lineStart?` / `lineEnd?`** and
  **`AIQuestion.scope.lineStart?` / `lineEnd?`** (1-based, additive). `Viewer`
  fills them on the context its text-selection composer and its code-block
  composer hand to `onAskAI`: the span of the enclosing block, which for a
  selection within one block is the same span the exported annotation from
  that selection prints as `(line 41)` / `(lines 41–44)`. A selection over
  several blocks gives a range from the first block's start line to the last
  block's end line, while the export names only the first block. The global
  composer, HTML / live-app
  pinpoints and diagram comments carry none (diagrams already send their line
  in `detail`).
- **`buildDefaultPrompt`** appends them to the `Source:` line:
  `Source: /docs/plan.md, line 41` or `Source: /docs/plan.md, lines 41–44`
  (`Source: line 41` with no `sourcePath`). A scope without them, or with a
  value that is not a positive integer, prints exactly what it printed before.
  A host that maps `CommentAskAIContext` onto `AIQuestion.scope` field by
  field must copy the two fields to get the line into the question.
- **New pure helper `selectionSourceLines(blocks, blockIds)`** (`utils/parser`)
  returns `{ lineStart, lineEnd }` or `null`.
- **`CommentPopoverState.blockIds?`** (`hooks/useAnnotationHighlighter`,
  additive): the `data-block-id`s the pending selection covers, which is what
  `Viewer` maps to lines.

Lines are document lines of the markdown the `Viewer` was given (frontmatter
counted). Plannotator drops them for a converted HTML / URL source, whose
converted markdown lines do not exist in the original file (its mapping is
`packages/editor/askScope.ts`, pinned by `askScope.test.ts`). Pinned by
`components/Viewer.askAISelectionLine.test.tsx` (DOM-gated),
`utils/parser.selectionLines.test.ts` (including parity with the export
heading for single-block selections) and `utils/aiPrompt.test.ts`.

---

## `CompletionOverlay` `done` state (ui 0.52.0; additive)

`submitted` accepts a new value, `'done'`: the session finished with nothing
sent (Plannotator uses it for an annotate Done with nothing to send). It
renders a neutral check icon; the host still supplies the title and subtitle.
`ComponentProps<typeof CompletionOverlay>['submitted']` therefore now includes
`'done'`, so a host that switches exhaustively over that type gets one more
case to handle.

Neither `'done'` nor `'exited'` (Close) renders the footer's "Your response
has been sent." line any more, since neither sends anything. That line only
appears in the auto-close `closed` phase (an immediate auto-close whose close
request went to a host window such as Glimpse or the VS Code panel's parent),
so this is a visible change for `'exited'` only there. Every other value
renders exactly as before. The overlay root now carries
`data-completion-state={submitted}`.

## Quick Labels: reorder and editable emoji (ui 0.52.0; additive, no core change)

Settings → Labels (#1736) lets a person move a label up or down (per-row
buttons, `aria-label="Move <text> up|down"`, a polite live region announces
the new position and key) and change its emoji (a one-emoji field; anything
that is not exactly one emoji is shown invalid, never saved, and reverts on
blur). The tab now lives in `components/settings/QuickLabelsTab` and
`Settings` renders it; nothing about `Settings`' props changed.

**The persisted shape is unchanged.** Labels are still saved as
`QuickLabel[]` under `plannotator-quick-labels` through the storage backend,
with the same fields (since then the list is the `quickLabels` registry
setting, so the same array is also sent to config.json's `quickLabels`
through the server sync); a reorder is just a different array order and an emoji
edit a different `emoji` value. Rows get a stable identity for the editing
session only (it is never written, so an older reader sees nothing new and the
cookie does not grow). `QuickLabel.id` keeps its old meaning (derived from the
text when the text is edited; `custom-<ts>` for new labels) and is still not
unique: the list renderer `QuickLabelDropdown` now keys rows by position, so
two labels with the same text no longer collide.

What a host should know:

- **Position is the key binding.** Alt/⌥1…9, 0 apply the label at positions
  1…10 (`quickLabelShortcutDigit` / `quickLabelIndexForDigit`); moving a label
  in Settings is what remaps its key. Lists are read once when a toolbar or
  picker mounts, so a change applies to the next selection.
- **An annotation keeps the emoji it was created with.** The label is copied
  into the annotation as `${emoji} ${text}`; editing the emoji (like editing
  the text) affects only annotations created afterwards.
- New pure exports in `utils/quickLabels`: `quickLabelShortcutDigit`,
  `quickLabelIndexForDigit`, `moveQuickLabel`, `parseQuickLabelEmoji` (one
  emoji grapheme, including ZWJ sequences, flags, keycaps and skin tones, or
  null) and `emojiFromFieldInput`. Nothing was removed or renamed.

## Question decision toggle and status tag (ui 0.52.0; additive, no core change)

What Workspaces asked for: the reviewer can switch a `Decision: when answered`
question's recording off and on from the card itself, and the host can draw
its own status tag. Three optional props on `Viewer`, forwarded through
`BlockRenderer` to `QuestionBlock` the way `renderQuestionFooter` is.
Plannotator passes none of them, so its cards render exactly as before.

| `Viewer` | `BlockRenderer` | `QuestionBlock` |
| --- | --- | --- |
| `questionDecisionRecording?: (question: IndexedQuestion) => boolean \| undefined` | `questionDecisionRecording?: boolean` | `decisionRecording?: boolean` |
| `onToggleQuestionDecisionRecording?: (key, next) => void` | same | `onToggleDecisionRecording?: (key, next) => void` |
| `questionStatusTag?: 'card' \| 'none'` | same | `statusTag?: 'card' \| 'none'` |

- **Recording state** (`decisionRecording`, default `true`; on `Viewer` a
  function of the question, called per question card, so it can read your
  store by `question.question.key`). It applies only to a question carrying
  `Decision: when answered` (`decisionOnAnswer`) whose decision is not
  already recorded. Off draws the same "Records a decision" tag dimmed (since
  the eyebrow fix below: `--muted-foreground` mixed 55% with transparent, so
  it reads as off beside the "Open" tag, which is plain `--muted-foreground`)
  with a dotted outline and no fill (never different
  words), and hides the "Answering this
  records a decision" row (`[data-question-decision-row]`). A recorded
  decision (`Decision: [statement](url)`) and a question with no decision line
  are never affected.
- **The toggle** (`onToggleDecisionRecording`): the tag becomes
  `<button type="button" aria-pressed>` with `[data-question-decision-toggle]`,
  keyboard operable, a focus ring (a ring, not an outline: the dotted outline
  draws the off state). A click calls the handler with the question's key and
  the NEXT state; the card does not keep the state itself, so pass it back
  through `decisionRecording` / `questionDecisionRecording`.
- **Read-only cards never offer the toggle.** A card is read-only when it has
  no answer handler (`Viewer`: `readOnly`, or neither `onAnswerQuestion` nor
  `onSaveQuestionAnswer`); it draws the tag in its current state as a plain
  tag. `Viewer` also drops `onToggleQuestionDecisionRecording` under
  `readOnly`, like the answer handlers.
- **`decisionRecording: false` without a handler** is honored: the static tag
  is drawn off and the row is hidden. Use it to show a state the reviewer may
  not change.
- **Attributes.** `data-question-decision` keeps its values (`on-answer`,
  `recorded`) whatever the toggle says, so a selector keyed on the question's
  kind does not move. A separate `data-question-decision-recording="on" | "off"`
  appears on the card only for a `decisionOnAnswer` question when the host
  passed `decisionRecording` or the handler; a card with neither carries no
  new attribute.
- **`statusTag: 'none'`** hides the card's own Open / Answered / Settled /
  Skipped tag; the decision tags ("Decision", "Records a decision") stay, and
  `data-question-status` still carries the status for your own tag.
- **No stylesheet change.** The toggle reuses utility classes the package
  already ships, and the off state is an inline style, so `styles.css` and
  the guides.show viewer manifest are unchanged (no guides.show deploy needed
  for this).

Pinned by `components/blocks/QuestionBlock.decisionToggle.test.tsx`
(DOM-gated): the toggle's button, `aria-pressed` and handler arguments, the
row hidden when off, recorded and plain questions untouched, read-only cards
static, `statusTag: 'none'`, the `Viewer` threading, and a card with none of
the props rendering the same markup.

## Decision toggle on any question, and an opener for the host's decision card (ui 0.52.1; additive, no core change)

Two gaps Workspaces found in 0.52.0 against its approved Inbox design
("the tag is the switch" on every question, off by default; "clicking the
tag's words opens the decision card"). Plannotator passes none of this, and a
card without the new props renders byte-identically to 0.52.0 (checked by
rendering main and the branch through `BlockRenderer` and `Viewer`,
interactive and read-only, with no props, with a 0.52.0-shaped host, and with
a 0.52.0 host returning a boolean for every question).

| `Viewer` | `BlockRenderer` | `QuestionBlock` |
| --- | --- | --- |
| `questionDecisionScope?: 'when-answered' \| 'any'` | same | `decisionScope?: 'when-answered' \| 'any'` |
| `onOpenQuestionDecision?: (key, anchor: HTMLElement) => void` | same | `onOpenDecision?: (key, anchor: HTMLElement) => void` |

1. **Any question can record a decision, opt-in.** With
   `questionDecisionScope="any"` (`decisionScope: 'any'`),
   `decisionRecording` / `questionDecisionRecording` also reaches a question
   WITHOUT a decision line: a boolean adds the "◇ Records a decision" tag in
   that state (and, with `onToggleDecisionRecording`, makes it the toggle),
   `undefined` leaves the question as it was (no tag). The default,
   `'when-answered'`, is the 0.52.0 behaviour: only `Decision: when answered`
   questions carry the tag, and a boolean returned for a plain question is
   ignored, as 0.52.0 documented. It is an explicit opt-in rather than
   "a boolean means show it" so that a 0.52.0 host that returns a boolean for
   every question does not grow tags on its plain questions in a patch
   release. On shows the same "Answering this records
   a decision" row a `Decision: when answered` question shows; off hides it.
   The default for such a question is whatever you return: start it `false`
   for "off by default". A question with a recorded decision
   (`Decision: [statement](url)`) is still never affected, and
   `data-question-decision` still describes the question's own line (absent
   for a plain question); `data-question-decision-recording="on" | "off"`
   appears once you supply a state.
2. **A separate opener (`onOpenDecision` / `onOpenQuestionDecision`).** Given,
   the tag is drawn as two adjacent targets inside one visual tag
   (`[data-question-decision-tag]`), siblings, never nested:
   - the diamond is the switch: `<button aria-pressed aria-label="Record as a
     decision" data-question-decision-toggle>` calling
     `onToggleDecisionRecording(key, next)`. Without a toggle handler the
     diamond is decoration, not a control.
   - the words "Records a decision" are `<button aria-haspopup="dialog"
     data-question-decision-open>`, calling `onOpenDecision(key, element)`
     with the words' own button as the popover anchor. The card keeps no
     open state; your popover owns focus and returns it to the anchor.
   The opener is offered whether recording is on or off: what an off
   question's card does (switch it on as it opens, or open a card that says
   it is off) is the host's call. Tab order is switch, then words, both with
   the `ring-2 ring-primary` focus ring the 0.52.0 toggle uses (a ring, not
   an outline, because the dotted outline draws the off state, which is now
   on the wrapping tag). The off look was unchanged here: muted-foreground
   text and a dotted outline (#1744's contrast fix); see "Question card
   eyebrow" below for the fade it has since. Without `onOpenDecision` the
   whole tag is the toggle exactly as in 0.52.0.
3. **Read-only cards are never interactive.** No answer handler (or
   `Viewer` `readOnly`, which also drops `onOpenQuestionDecision`) draws the
   tag as a plain tag in its current state.

Measured in headless Chromium with the default theme: switch and words are
7.37:1 (dark) / 8.98:1 (light) off, 5.84:1 / 5.15:1 on; the focus ring is
7.53:1 / 6.53:1 against the card. The split tag draws exactly the 0.52.0 tag
(127.66 × 17.75 px, the same 4 px between diamond and words). Target size
(WCAG 2.5.8) is met without changing that look: the diamond (18 × 17.75 px
drawn) carries an invisible `before:` box 6 px past it on every side, so it
clicks as 24 × 29.75 px; the words, positioned and later in the tree, paint
over the box's right-hand part, so a click on the words is always the words,
and the words (110 px wide) meet the spacing exception.

**No stylesheet change**: only utility classes the package already ships
(the hit box is the `before:absolute before:-inset-1.5 before:content-['']`
pattern of the annotation panel's icon buttons), so `styles.css` and the
guides.show viewer manifest are unchanged (`check:manifest` in sync).

Pinned by `components/blocks/QuestionBlock.decisionAnyQuestion.test.tsx`
(DOM-gated): the tag on a plain question only with the `'any'` scope and a
supplied state (a boolean without the scope changes nothing), the
toggle's arguments and the row on/off, the switch and the opener as sibling
buttons with the anchor element, tab order, the opener without a toggle
handler, 0.52.0 behavior without `onOpenDecision`, read-only cards, `Viewer`
threading, and no-prop markup.

## Question card eyebrow: the off decision tag reads as off; the pills align (ui 0.53.0; styling only)

No prop, attribute or markup change; a host that passes nothing renders the
same elements with new classes on the eyebrow's pills.

- **The off tag fades.** `muted-foreground` alone was exactly the color of
  the "Open" tag beside it (8.98:1 light, 7.37:1 dark against the card in
  the default theme), so an off tag read as barely dimmer than an on one.
  The off color is now `color-mix(in oklab, var(--muted-foreground) 55%,
  transparent)`: text, icon and dotted outline (all `currentColor`) at the
  strength `opacity: 0.55` would give, measured at 2.76:1 (light) and
  3.06:1 (dark). It is deliberately not `opacity`, which would also fade
  the `ring-primary` focus ring on the switch and the words; the ring stays
  at full strength. Still inline, still on `[data-question-decision-tag]`
  (split tag) or the toggle / static tag.
- **One pill box.** Every pill in the eyebrow (Open / Answered / Settled /
  Skipped, "Decision", "Records a decision" in all three forms) is 18 px
  tall (`h-[18px]`, `leading-4`) with a 1 px border, transparent except on
  "Open", so the dashed tag is no longer 2 px taller. The pill group is an
  `inline-flex items-center gap-1` row, so the split tag (whose inline-flex
  baseline came from its icon-only switch) no longer sits higher than the
  status tag. Measured in Chromium in the Inbox: every pair now shares
  height (18 px) and centre in every state, where "Open" and "Skipped" were
  1.6 px lower and "Open" 2 px taller.
- **guides.show viewer unchanged.** The viewer's stylesheet scans
  `packages/ui/components`, so only classes it already ships are used, and
  `align-[1px]` (now inert inside the flex row) is kept because it is its
  only use; `check:manifest` stays in sync, no deploy.

---

## Ask AI setup hint for Oh My Pi (ui 0.53.0; additive, no core change)

New module `utils/askSessionSetupHint` (`askSessionSetupHint(origin, providers)`, `OMP_EXTENSION_INSTALL_COMMAND`) returns a one-line note when origin is `oh-my-pi` and no session-bridge provider is offered (#1814): the `plannotator` CLI run from OMP's shell has no "Ask this session", while the Plannotator extension loaded into OMP does. `AIProviderBar` gains an optional `setupHint` prop and `DocumentAIChatPanel` an optional `askSessionSetupHint` prop, rendered by the new `components/ai/AskSessionSetupHint` as a muted line under the provider bar (also under "No AI providers available"). Both are absent by default, so a host that passes neither renders exactly as before.

---

## Agent tool host `oh-my-pi` (ui 0.53.0; additive)

`utils/agentToolSetting`'s `AgentToolHost` gains `'oh-my-pi'` (the Plannotator Pi extension running inside Oh My Pi, where the `plannotator` tool is on by default): `parseAgentToolSetting` accepts it, `agentToolHostName` answers "Oh My Pi", `agentToolAppliesWhen` "the next time Oh My Pi starts", and `agentToolCostNote` names OMP's one-line listing instead of Pi's per-request cost. `agentToolOfferApplies` / `agentToolOfferHostOf` never offer it (the offer is for hosts whose tool is off by default). A host that never sends `agentToolHost: 'oh-my-pi'` sees no change; code that switches exhaustively over `AgentToolHost` needs the new case.

---

## `Viewer` `refRepo` (ui 0.53.0; additive; needs no new core subpath)

New optional `refRepo?: { display: string; host?: string } | null` on `Viewer`: the repository bare `#123` / `@user` refs link into (#1840), without the repo badge `repoInfo` also draws. It wins over `repoInfo` for links only; `null` and absent both fall back to `repoInfo`, so links follow `repoInfo?.display` / `repoInfo?.host` exactly as before, so Plannotator's plan and review apps are unchanged. The Inbox passes it per message (a badge on every message would be noise).

**`users` (next ui release after 0.69.0; additive, no core change).** `refRepo` also takes `users?: boolean`. `users: false` leaves every `@name` in that Viewer unlinked, for a host app where `@name` means a person, not a forge account: it draws exactly as it does with no repository known (the same `<span>`, no link), while bare `#123`, GitLab `!45` and `owner/repo#7` still link into the repository. It covers every block that draws inline text (paragraphs, headings, lists, quotes, tables, callouts, question cards); e-mail addresses and `@` inside code are unaffected. Absent or `true` links `@name` to the host's user page, as before, and `repoInfo` alone (no `refRepo`) is unchanged. The Viewer provides it to `InlineMarkdown` through `RefUserLinksContext` (default `true`).

---

## Block quotes render their content (ui 0.53.0; parser output change, no API change)

`parseMarkdownToBlocks` now returns ONE `blockquote` block per run of consecutive `>` lines (blank `>` lines included), where it used to split the run whenever a line started with a list marker, a heading, a code fence or a nested `>`. The block's `content` is the quote's own markdown: each line with its `>` and one following space or tab removed, deeper indentation kept, trailing whitespace trimmed, one content line per source line; blank lines at the quote's edges are dropped and `startLine` moves past leading ones. So `exportAnnotations` labels a quote with its real span (`lines 3–7`).

The renderer is `components/blocks/BlockquoteBlock` (BlockRenderer's non-alert `blockquote` case; also the plan diff view): a quote whose inner blocks are only paragraphs renders exactly as before (same DOM, one `<p>` per paragraph). Anything else renders inside the one `<blockquote>`: a code fence as a real `CodeBlock` (no literal backticks, no mention/issue linking inside code), lists, nested quotes, tables, headings. Inner blocks carry no `data-block-id`, so selections, restores, exports and pinpoint all resolve to the quote block. Spacing comes from a hoisted `<style href="plannotator-quote-body">` (the QuestionContext pattern), scoped to `.pn-quote-body`. A `:::question` written inside a quote renders as a plain callout, never a question card (`findQuestionBlocks` already ignores it). `utils/blockTargeting` treats a `<blockquote>` block as one text block, never a code, table or display-math target (inline math keeps the paragraph rule).

**Nesting cap.** `MAX_QUOTE_DEPTH` (12, exported from `BlockquoteBlock`): each nested level is a component and a parse of its own, so a quote nested thousands deep (`>>>>…`, possible in any third-party text) would overflow the stack and unmount the tree. Past the cap the rest of the quote renders as prose text, its remaining `>` markers included. Code review's `MarkdownBody` applies the same cap.

**Heading rule (also changes top-level parsing).** A heading is now 1 to 6 `#` followed by a space or the end of the line (CommonMark ATX). Before, any line starting with `#` was a heading, so `#123 fixed`, `#hashtag` and `#!/bin/sh` rendered as `<h1>` (an issue ref at the start of a line lost its link). They are now paragraph text, at top level and inside quotes; `####### seven` is text too. `# Title`, `###` and `###### Six` are unchanged.

**What a quoted line now renders as.** Inside a quote, a line is parsed the way the same line is parsed at top level, so these quoted lines render as their block type where they used to render as literal text in a quote of their own: `- `, `* `, `1. ` (list items, nesting by indentation), `# ` headings, ```` ``` ```` fences, `|` tables, `---` / `***` rules, `$$` / `\[` display math, `:::kind` directives (a `:::question` as a plain callout), block-level HTML tags (`<details>` …), and `>` (a nested quote).

Unchanged: GitHub alerts (`> [!NOTE]` … keep their old body text and `AlertBlock`), single-line and wrapped prose quotes, the `Block` type, every prop. What a host may notice: block ids after a quote that used to split shift down (ids are positional; restore re-anchors by text as for any edit), and a host that reads `block.content` of a quote sees the inner markdown (fences, list markers) where it used to see one line.

**Plan diff.** `utils/planDiffEngine` treats a quote run that holds a code fence as one atomic diff unit (like an unquoted fence), so an edit inside a quoted fence is one modified quote instead of chunks that open a fence and never close it. Quotes without a fence still diff line by line.

**Known limitation (same as a top-level fence).** A partial text highlight inside a quoted code block is lost from the page when the fence re-highlights (a theme or palette change): the swap replaces the `<code>` element's children, and the swap listener re-paints only whole-block code marks. The annotation itself stays in the panel and the export, and comes back on reload.

---

## Stale-tab guard: `serverSession` (ui 0.52.0, core 0.25.12; additive)

Plannotator's servers issue one random `serverSession` nonce per process (new `@plannotator/core/server-session`) and refuse a decision that echoes a different one with `409 { code: "session_mismatch" }`, so a tab left open on a reused port cannot decide a new session. The client half is `utils/serverSession` (`adoptServerSession`, `withServerSession`, `withServerSessionQuery`, `noteServerSessionMismatch`, `useServerSessionReplaced`) plus `components/ServerSessionReplacedBanner`. Hosts that post decisions to their own backend need none of it: nothing in the shared components sends the field on its own, and a request without it is always accepted.

## `RenderedMarkdown` `resolveLocalLink`, `resolveImage` and `headingAnchors` (ui 0.53.0; additive, no core change)

- **`resolveLocalLink?: LocalLinkResolver`** on `RenderedMarkdown`: the same contract as Viewer's `resolveLocalLink` (see above), provided through `LocalLinkContext` to every block it renders. Plannotator's code review passes it for the Markdown preview so a relative link opens the linked file in the review, or renders inert ("Not in this review"), and never navigates the tab.
- **`resolveImage?: ImageResolver`** on `RenderedMarkdown` (`components/ImageResolverContext.tsx`): asked about every markdown image and raw-HTML `<img src>`, with the source as written. `{ kind: 'src', src }` loads that URL (with an optional `width`, the original's pixel width when `src` is a smaller copy of it: the `<img>`, and a raw-HTML `<img>` that sized itself in neither dimension, gets it as `width` so it lays out as the original would); `{ kind: 'unavailable', title }` draws an inert placeholder span (the alt text, `title` as its tooltip, `data-image-unavailable`) instead of an `<img>`, so nothing is fetched; `null` keeps the default resolution (`getImageSrc` / remote URLs as is).
- With `resolveImage`, the host speaks for every media URL, so nothing loads from the page origin unvetted. Raw-HTML blocks are rewritten on an inert `<template>` before insertion (no request goes out first): `<img srcset>` / `sizes` are dropped (the resolved `src` stays), `<picture><source>` is dropped (its `<img>` is the fallback), and `<video>` (with its `src`, `poster` and `<source>`s) becomes a placeholder, because the resolver answers for images only. An image the resolver chose that then fails to load (`error`) turns into the same placeholder instead of a broken-image icon, in markdown and raw HTML alike.
- **`headingAnchors?: boolean`**: headings get the plan Viewer's slug ids (`buildHeadingSlugMap`, GitHub's `-1` dedup), so a host can scroll `#section` links itself. Absent, headings carry no id.
- Each provider wraps the output only when its prop is passed, so an enclosing provider (a `Viewer`'s) still applies when a prop is absent. A host that passes none of these renders exactly as before (`RenderedMarkdown.hostSeams.test.tsx` compares the DOM with the pre-seam body).

## Plan diff line ranges, folding, and `PlanCleanDiffView` seams (ui 0.53.0; additive, no core change)

- **`PlanDiffBlock.oldStart/oldEnd/newStart/newEnd`** (`utils/planDiffEngine`): `computePlanDiff` now fills the 1-based inclusive source lines of each block on each side, trimmed of blank lines; a side with no non-blank line has none (added blocks have no old range, removed blocks no new range). Every other field is unchanged.
- **`foldUnchangedPlanDiff(blocks, { context = 1, minHidden = 2 })`** → `PlanDiffSegment[]`: pure. Changed blocks pass through; an unchanged block keeps `context` sections next to each neighbouring change and folds the rest into a `PlanDiffFold` (`pieces`, `sectionCount`, up to three plain `headings`, line span, stable `key`) when at least `minHidden` would be hidden.
- **`PlanCleanDiffView`** gains optional `renderBlock(block, orderedIndex, side)` (`side` is `'old'` for removed content and the old half of a modified block), `lineGutter` (a `data-plan-diff-gutter` column: "11–12", "old 15–16", both on a modified block; `annotation-exclude`, `aria-hidden`, unselectable), `foldUnchanged` (a `data-plan-diff-fold` row that expands in place) and `unchangedClassName`. Plannotator's code review uses them for its rendered Markdown diff. Plan review passes none and renders the same DOM as before (`PlanCleanDiffView.seams.test.tsx`). The gutter sits on the first line of text (baseline-aligned), past a heading's top margin.
- **`CodeAnnotation.markdownPreview?: MarkdownPreviewAnchor`** (`types`): additive. Code review sets it on a file comment made by selecting text in a Markdown preview (`originalText`, `view`, optional `diffContext` and web-highlighter positions). Hosts that never set it see no change.
- **`reviewMarkdownPreviewShortcuts`** (`shortcuts`, code-review scope `review-markdown-preview`, section "Markdown Files": `P`, the next Markdown view): additive.

## Long choice labels are picked whole (core 0.25.13; no API break)

`parseQuestionAnswer` used to cut every `selected` label to `MAX_QUESTION_CHOICE_LABEL_CHARS` (200). Task-list choices (`- [ ]`) are never cut by the parser, so a task-list label over 200 characters could never be picked: the card sent the whole label, the read-back answer held the first 200 characters, the card did not show it picked, and the Plannotator Inbox refused it (`422 "<first 200 chars>" is not one of the question's choices`). Now `selected` labels are capped at the new **`MAX_QUESTION_SELECTED_CHARS`** (= `MAX_QUESTION_BODY_CHARS`, 20,000: no label a block can hold is longer), so every label round-trips whole. `MAX_QUESTION_CHOICE_LABEL_CHARS` keeps its value and its one parse use (cutting a long plain-bullet label at a sentence end). **`canonicalQuestionAnswer`** also maps an answer an older build cut at 200 characters back to the one choice whose label (or alias) begins with it; two choices sharing their first 200 characters leave it as stored. That lookup is exact: a long label adds no case or punctuation matching (normalized matching still runs only for choices with `aliases`). `questionExportItems` now also passes `choices` when a label is over 200 characters (new **`questionChoicesNeedCanonicalLabels(choices)`** decides it), so the export prints the full label for such an answer; a host that builds its own `QuestionExportItem`s should use the same rule. The parser, labels and `questionKey` do not change. **A host that validates answers itself** (Workspaces' own check that a pick is one of the choices) must not cut picked labels shorter than the choice labels it compares them with.

## Grapheme-safe cuts on `inbox-questions` (core 0.25.13; additive, no new subpath)

`@plannotator/core/inbox-questions` gains two exports, **`cutText(text, max, ellipsis = "…")`** and **`sliceText(text, max)`** (source `packages/core/text-cut.ts`, which is deliberately NOT its own subpath, so core's export map stays the published one). Both count UTF-16 code units like `slice`, so a limit means what it did, but cut only between grapheme clusters (`Intl.Segmenter`, with a surrogate-pair fallback): an emoji, a flag, a family or a letter with its marks is kept whole or dropped whole, never drawn as "�". **`deriveInboxSubject`** now uses `cutText`, so a derived subject whose 120-character cut used to land inside an emoji ends before it instead; any other subject is byte-identical. The UI does not import them; they shipped in core 0.25.13, with no ui change needed. The question-prompt cut changed in the next section.

## Question prompts are cut whole (core 0.25.13; additive, no new subpath)

`@plannotator/core/question-block` gains **`capQuestionPrompt(prompt)`**: the prompt an answer keeps, cut at `MAX_QUESTION_PROMPT_CHARS` (400) between grapheme clusters (`sliceText`), never inside an emoji. `parseQuestionAnswer` and `emptyQuestionAnswer` use it, and so does `inbox-questions` wherever it compares or stores a prompt, so the two never disagree (`checkInboxAnswer` also takes the plain 400-unit cut an older client made). A prompt of 400 code units or fewer is byte-identical; a longer one whose 400th unit is half of an emoji now ends before the emoji instead of with a lone surrogate. **A host that cuts prompts itself** (Workspaces' own answer check) should call `capQuestionPrompt` rather than `slice(0, 400)`, or an answer whose prompt was cut across an emoji will read as a different question. The Pi extension vendors `text-cut.ts` beside `question-block.ts` for this.

## Question cards: the Suggested line, the read-only Other row, a host status label (ui 0.53.0; plan review and annotate change too)

Three changes to `components/blocks/QuestionBlock`, from the Plannotator Inbox stress test (rows 36 to 38). The first two are bug fixes that show in plan review and annotate exactly as in the Inbox (the owner chose "fix them for everyone"); the third is an optional seam.

- **The Suggested line on choice questions.** A choice question whose `Recommended:` names none of its choices kept the text in `suggestedText` and offered "Accept recommended", which fills Other with it, but never showed it, so the button did something the reader could not see. The card now draws the same "Suggested … Use" line a text question draws, above the choices, while unanswered, and adds it to the fieldset's `aria-describedby`. The line carries `data-question-suggested` (on text questions too). A choice question whose recommendation names a choice is unchanged (no `suggestedText`, no line).
- **The read-only Other row.** A read-only card (no `onAnswer`, a closed or sent question) drew an empty Other row, a bare dashed "+", when the answer had no Other text. The row is now drawn only when the card can be answered or the answer used Other. An editable card is unchanged.
- **`statusLabel?: (question, status) => { label, tone? } | undefined`** on `QuestionBlockProps`, passed through `BlockRenderer` and `Viewer` as **`questionStatusLabel`**, and exported type **`QuestionStatusLabel`** (`tone`: one of the card's own tag tones, `'ok' | 'open' | 'skip'`, default `'open'`). Return words for the card's status tag (Open / Answered / Settled / Skipped) to replace it, or undefined to keep it; ignored with `statusTag: 'none'`. The Inbox says "Not sent" for a pick it has saved but not sent, where the card said "Answered" next to the footer's "Picked …, not sent". Absent (Plannotator's plan review and annotate pass none): today's tags, same DOM.

## Guided review cards: one count, any heading level (guide-viewer; the guides.show viewer is regenerated)

`@plannotator/guide-viewer` is not published, but code review and the guides.show viewer use it, so for the record: **`GuideSectionCard`** gains **`numbered?: boolean`** (default true). `GuideView` passes `numbered={false}` to the "Everything else" card and numbers the sections against `guide.sections.length`, so the header's "14 sections" and the cards' "01 / 14" agree (the cards used to read "01 / 15"). A card with no position and no Reviewed control draws no empty row. **`renderMarkdownProse`** reads `#` to `######` as the card's one sub-heading style (an `h3`), where only `### ` was a heading and `## Heading` showed its hashes; a heading also ends the paragraph above it. Seven hashes, or none followed by a space, are prose. The pinned viewer manifest (`@plannotator/core/guide-viewer-manifest`) is regenerated: 399.7 KB gz of the 400 KB budget (it was 399.6). That was the figure for that build; the pin core 0.25.13 ships, `viewer.DERExLls.js`, is 335.1 KB gz by the same measure (gzip level 9, `apps/guides-show/build/check-budgets.ts`).

## `CodeFileView` `overflow` (ui 0.53.0; additive, no core change)

**`CodeFileView`** (`components/CodeFilePopout`) gains **`overflow?: 'scroll' | 'wrap'`**, handed to Pierre's `File`: `'scroll'` (the default, today's view) scrolls long lines sideways, `'wrap'` wraps them. `CodeFilePopout` passes nothing and is unchanged. The Inbox wraps a code file with a line over 1,000 characters (a minified bundle), with no toggle.

## A reply with no answers leaves the questions open (core 0.25.13; additive exports, one output change)

`@plannotator/core/inbox-questions` gains **`inboxStillOpenLine(questions)`** and **`INBOX_STILL_OPEN_LINE`** (a RegExp matching one line of it). **`composeInboxReplyBody`** changes output in one case only: when `sent` is empty (the reply carries no answer and no skip), it now puts the still-open line after the words: "No questions answered yet; all N are still open. Don't re-ask them; the person will answer in the Inbox." (N: the questions still open or picked and not sent, counted over the new optional `stillOpen` input, default `questions`; the Inbox passes every question the replied-to message's session asked in the thread; the singular and an "earlier answers" variant are in the source; nothing when none is open). A body with at least one answer or skip is byte-identical. A host that composes Inbox replies with it gets the new line; a host that strips the store's text from a reply (as the window's `replyWords` does) should cut at a line `INBOX_STILL_OPEN_LINE` matches. `question-block.ts` (plan review's `formatQuestionAnswersSection`) is unchanged. No ui change.

## Accept recommended on pick-any questions; a whole choice in a `Recommended:` list (ui 0.53.0 and core 0.25.13; plan review, annotate and the Inbox change too)

- **`QuestionBlock`**: on a `:::question-multi` card whose `Recommended:` names choices, "Accept recommended" now stays offered while the answer is not exactly those choices (`isRecommendedQuestionAnswer`), where it went away at the first tick. Accept still sets exactly `recommendedQuestionAnswer` (the recommended choices, extra ticks and Other cleared, the note kept), so after it the button goes away, and focus moves to the first checked choice (or the field holding the suggestion) instead of dropping to the page. Pick-any questions recommending only a suggestion, pick-one and text questions, settled questions and read-only cards are unchanged. No prop or DOM change otherwise.
- **`parseQuestionBlock`** (core): a multi `Recommended:` list that names a choice by its full text, `— description` included, whose description holds the list's separator (`Reply box, Comments on attached files — one line of work, could ship first`), now matches every choice instead of none (it was a Suggested line). After the plain split fails, neighbouring parts are joined back, but only into a span that is exactly a choice's full text, label or name, and only when every part is covered. It runs only where the plain split failed, so a recommendation that split cleanly is unchanged; one main matched only through the final lettered fallback can now match more (plain bullets `a. Alpha`, `b. Beta — slow, steady` with `Recommended: a. Alpha first, b. Beta — slow, steady` named only `a.` and now names both).
- **`Viewer` `questionReadOnly?: (question: IndexedQuestion) => boolean`** (additive): true draws that one question card read-only, exactly as under `readOnly` (no picks, Other, note, Skip or Accept recommended; its decision tag a plain tag), while the other questions in the document stay answerable. The Inbox passes it for every question whose state is not open or picked (sent, closed by a Mark read or the archive, superseded), so a sent card in a message whose other question is still open no longer offers to re-answer it (the store would take that pick and make the question picked again; the thread-state model says the window does not offer it, `adr/implementation/inbox-thread-state.md`, the Pick row). Absent (plan review, annotate): every question follows `readOnly`, unchanged.

## Skill references outside the comment popover (ui 0.53.0 + core 0.25.13; additive, Plannotator unchanged)

For the Plannotator Inbox's composers (approval "inbox-skill-references"). Every default reproduces today's markup and export byte for byte.

- **`components/ComposerTokenTextarea`** (new, exported): the comment composer's textarea with its token highlight mirror, moved out of `CommentPopover` (which renders it with every default). New optional props: **`textClassName`** (classes on both the textarea and the mirror; default `COMPOSER_TEXT_CLASSES`, also exported), **`inputClassName`** / **`mirrorClassName`** (extra classes on one side), **`inputProps`** (further textarea attributes; an `aria-label` there replaces the placeholder default). `CommentPopover` re-exports the `ComposerMentionChips` type.
- **`HumanOnlySkillNotice`** gains **`destination?: string`**; without it the line uses the host's word, **`setSkillInstructionsDestination`** / **`configurePlannotatorUI({ skillInstructionsDestination })`**, default `'your feedback'`. **`SkillReferenceMenu`** rows carry **`data-skill-item-part="name" | "description" | "root"`** on their three spans (a styling hook; no visual change). **`SkillReferenceMenu`** also takes optional **`boundary?: () => { top, bottom } | null`** (the box to stay inside, default the viewport), **`prefer?: 'above' | 'below'`** (default above) and **`maxListHeight?`** (default 256), and **`computeMenuPlacement`** is exported; **`useSkillReferenceAutocomplete`** takes **`bareEscapeDismisses?`** (default off: Escape on a bare trigger passes through). Without them nothing changes (the Inbox's compose dialog passes them).
- **`utils/skillReferences`**: **`renderSkillReferencesBlock(refs, { contentOf?, injectedNames?, external?, audience? })`**, the block for references a caller already resolved; `skillReferenceExportBlock` now calls it with the reviewer wording (output unchanged). `audience` is a `SkillBlockAudience` from the new **`@plannotator/core/skill-reference-block`** (`REVIEWER_SKILL_AUDIENCE`, `INBOX_REPLY_SKILL_AUDIENCE`, `INBOX_MESSAGE_SKILL_AUDIENCE`, `skillsReferencedHeading`, `skillInstructionsIncludedNote`, and the Inbox's reader `splitInboxSkillsBlock` / `withoutInboxSkillsBlock`). ui imports this new core subpath, so ui 0.53.0 needs core 0.25.13.
- **`@plannotator/core/markdown-structure`** gains **`codeFenceFor(code)`** (three backticks, or one more than the longest backtick run in the code). Code review's feedback export fences Highlighted text, Replaces and Suggested code with it: byte-identical unless the quoted code holds a ``` run.
- **`utils/skillCatalog`**: **`normalizeSkillContent`** is exported; **`setSkillCatalogExportRegistration(on)`** (host configuration: `resetSkillCatalogCache` leaves it alone), and **`configurePlannotatorUI({ skillReferenceExport })`** (default true): false keeps the fetched catalog out of the per-comment export, for a host that composes one block per message itself.

## The image peek, a stepping lightbox, and `Viewer` image seams (ui 0.53.0; additive, no core change)

For the Plannotator Inbox's one viewer (approval "inbox-image-viewer", 2026-10-15). A host that passes none of the new props sees no change.

- **`components/ImagePeek`** (new): the picture list a stepper opens ("A · Peek"). Props `rows: ImagePeekRow[]` (`{ key, label, items: ImagePeekItem[] }`; an item is `{ key, name, thumb?, tile?, count?, attached?, detail? }`), `current`, `onPick(key)`, `onClose(reason: 'key' | 'outside')`, `variant: 'popover' | 'sheet'` (a phone's bottom sheet, three across, with a backdrop), `label`, `id`, `className`. An ARIA `grid` (rows with a `rowheader`, `gridcell` items, `aria-selected` on the open one); focus starts on the open item; ← → along the items, ↑ ↓ between rows, Home / End, Enter / Space pick, Esc / Tab close. A press outside a popover closes it, except on an element marked `data-peek-opener`. `forwardRef` exposes **`ImagePeekHandle.handleKey(event)`** for a modal that intercepts keys before they reach it. Images are only `<img src>`. Also exported: `peekMove` (the key rule, pure).
- **`ImageLightbox`** gains **`images?: LightboxImage[]`** (`{ src, alt, section? }`): with two or more it is a full-screen stepping view ("2 of 4 · in “Options”", ← → and `]` `[`, the end note, Actual size, the pill and the peek); without it, the single-image overlay (byte for byte until the zoom below). Also exported: `collectDocumentImages(container)` and `lightboxImageName(image)`.
  - `lightboxImageName` order: `name`; else the file name of `writtenSrc` (the src as written; data:/blob: ignored), so a host that serves pictures at content-hashed addresses shows `shot.png`, not the hash; else the loaded src's `?path=` or last segment, except that a hashed segment (`name@` + 16+ hex, or 16+ hex alone, optional extension) yields to the alt text; else the alt text, else "Image". Pass the whole `LightboxImage`.
- **`Viewer`** gains **`imageLightboxStepping?: boolean`** (the lightbox steps through every zoomable image of the rendered document; Plannotator's plan review and annotate pass it) and **`onImageClick?: (src, alt) => void`** (the host takes image clicks and no lightbox opens; the Inbox opens a message's captured image in its own viewer). Both absent: unchanged.

## Zoom in `ImageLightbox` (#2067; published in ui 0.54.0; no prop change, no core change)

Both forms of **`ImageLightbox`** now zoom and pan (`components/ImageZoomStage`, with the pure math in `components/imageZoom.ts`): Ctrl/⌘ + wheel, trackpad pinch (Safari's gesture events too) and two fingers zoom about the pointer; a plain wheel scrolls an image larger than the stage and zooms one that fits; drag pans; a double click toggles Fit and 2× Fit; Fit to 800%. What a host notices:

- **The single overlay's DOM changed.** The image sits in a full-screen focusable stage (`role="group"`, `tabIndex=0`, `data-lightbox-stage`) and is placed with a transform; the alt caption is pinned near the bottom. `[data-image-lightbox] img` still finds the one image.
- **A tap or click beside the image closes it, from the click** (a press that moved, a cancelled touch, or a click on the image does not). Closing on the pointerup let a touch's synthesized click land on the page beneath.
- **Actual size pans instead of scrolling.** The stepping stage is no longer an `overflow: auto` scroller with scrollbars: the wheel, a drag, and the browser's scroll keys while the stage has focus move the image.
- **The page never zooms over the lightbox**: Ctrl + wheel and `gesturestart` / `gesturechange` / `gestureend` are prevented anywhere over it.

**`ImageZoomStage`** itself gains optional host seams (additive; the lightbox passes none, so it is unchanged): **`fitAxis?: 'contain' | 'width' | 'height'`** (Fit fills the width, a tall screenshot read from the top, or the height, a panorama read from the left; the smallest scale stays the whole image, and a gesture reports `fit` at that Fit scale), **`padding?: number`** (Fit leaves that many CSS pixels on every side, measured with the stage; wins over `inset`), **`overlay?: ReactNode`** (drawn over the image at its own size in the image's own transform, so a marked-up copy stays aligned at any zoom and pan; `data-zoom-overlay`), **`onImageLoad?: (size) => void`** and **`onImageError?: () => void`** (the host shows its own failure; the stage then shows none). `imageZoom.ts` adds `FitAxis`, `fitScale(…, axis)`, `fitViewport(…, axis)`, `paddingInset(stage, padding)`, and `atFit(view, limitsOrScale)`. The Plannotator Inbox's file viewer uses all five.

**`ImageZoomStage` `preview?: ZoomPreview`** (additive; unreleased): `{ src, width, size, ratio }`, a smaller copy of `src` drawn instead while it is sharp enough, laid out at `size` (the original's), so scales, Actual size and drawn boxes stay in the original's pixels; once a zoom needs more pixels than the copy has (`previewNeedsOriginal`), the original loads over it and replaces it only once decoded. A copy that fails to load, or loads in another shape than `size` (`previewFits`, within 1%), is dropped and `src` draws at its own size (no `onImageError` for the copy). Absent: unchanged.

## `Tooltip` `shouldOpen` (ui 0.53.0; additive, no core change)

**`Tooltip`** (`components/Tooltip`) gains **`shouldOpen?: (trigger: Element) => boolean`**, asked each time the tooltip would open; `false` keeps it closed that time (Base UI's `onOpenChange` with `cancel()`). Unset, it always opens, as before. The Inbox passes a check that the trigger's text is cut (`isTextCut` in `utils/textCut.ts`: any whole pixel of `scrollWidth` over `clientWidth`, or the text's Range width over the box's content width by a hundredth of a pixel, since Chrome draws an ellipsis for a 0.06 px overflow that the integer widths hide), so a cut label shows its whole text only while it is cut.

**`components/HostTitle`** (new) and **`configurePlannotatorUI({ componentTooltips })`** (default false): ui's own hover text (the annotation panel's and toolbar's buttons and labels, a question card's "Record as a decision" tag, a host-resolved local link's `LocalLinkResolution.title`) goes through `HostTitle`. Default: the child gets a native `title`, exactly as before. With `componentTooltips: true` (the Plannotator Inbox) it is ui's `Tooltip` instead (150 ms, Escape passes through, nothing under `hover: none`), a title that was a control's only name (`name`) becomes its `aria-label`, and any other title (not a `cut` label, not equal to the control's own label) stays readable as its description: a `hidden` element the child names with `aria-describedby`, since the tooltip tags nothing for a screen reader. Off, the child gets exactly the native title it had (an empty `title=""` included) and nothing else (`HostTitle.dom.test.tsx`). `utils/textCut`'s `isTextCut(el, partSelector?)` takes the selector of a first part that counts as the text (the Inbox passes its FileName's). `Tooltip`'s popup now draws at `z-[110]` (was `z-50`), above the annotation toolbar's `z-[100]`, and carries `data-pn-tooltip` (a host styles it). `HostTitle` portals its tooltip by `tooltipContainerOf(trigger)` (exported): the open native `<dialog>` the trigger sits in, else the nearest element marked `data-pn-tooltip-root` (the Inbox's window root, so its tokens reach the popup), else the body. `setComponentTooltips` / `resetComponentTooltips` / `getComponentTooltips` for tests. Not covered yet: the ImageAnnotator toolbar, CommentPopover and other ui titles keep native titles in every host.

**`Tooltip`** also gains **`container?: HTMLElement | null`**, where the popup is portaled (Base UI's `Portal` `container`). Unset or null: the document body, as before. The Inbox passes the open native `<dialog>` a trigger sits in (its search palette, compose and its modal dialogs), since a popup in the body is drawn under the dialog's top layer. And **`escapePassesThrough?: boolean`**: Escape closes the tooltip without using the key up (the close is canceled, so Base UI neither prevents nor stops it, and the tooltip closes through its own state), so a page's Escape still works while a tooltip is open. Unset: Base UI's default, unchanged.

## Questions without decision lines (ui 0.53.0, core 0.25.13; additive)

For a host that records no decisions; the Plannotator Inbox passes it since its Decisions were removed (#1985). Every decision seam above is unchanged.

- **Core:** `parseQuestionBlock(kind, body, options?)` and `indexQuestionBlocks(blocks, options?)` take an optional **`ParseQuestionBlockOptions`** with **`decisionLines?: boolean`** (default true, the old parse). False: a `Decision:` line is kept as context, and the result never carries `decisionOnAnswer` or `decision`. A line the default parse reads still ends the choice, bullet or recommendation above it, so the prompt, `questionKey`, numbering and choices are the default parse's, and an answer stored against one parse matches the other.
- **ui:** `Viewer` **`questionDecisionLines?: boolean`** (default true) passes that option to its question index, so with `false` no card gets a decision tag or row from a `Decision:` line. Absent: unchanged.

## Enter saves a comment (#1934; published in ui 0.54.0; additive, no core change)

An opt-in key for every comment composer. Default off, so a host that does nothing sees no change: comments save with Cmd/Ctrl+Enter, Enter adds a new line.

- **`utils/commentSubmitKey`** (new): **`isCommentSubmitKey(event, enterSaves)`**, the one check every comment composer asks. Cmd/Ctrl+Enter always saves; with `enterSaves` a plain Enter saves too (not with Shift or Alt); an Enter that belongs to an IME composition never saves (`isComposing`, or `keyCode` 229, read off the event or React's `nativeEvent`). Also **`isImeCompositionKey(event)`**. Callers offer the key to their skill / mention menu first, so an arrowed-to row still takes Enter.
- **Setting `enterSavesComment`** (`config/settings.ts`, cookie-only `plannotator-enter-saves-comment`, default false). Read with `useConfigValue('enterSavesComment')`. Each tab reads it at load (a change in another tab, or on another localhost port, applies after a reload). Composers that follow it: `CommentPopover`, `AnnotationPanel`'s two edit boxes, `CodeFilePopout`'s edit box. `DiagramComposer` saves on Enter whatever the setting says, as it always has.
- **`DecisionNoteField`** gains **`enterSubmits?: boolean`** (default false: only Mod+Enter submits, the decision control's note composer). True: `isCommentSubmitKey(event, true)`, for a field used as a comment (Plannotator's review sidebar passes the setting's value).
- **`Settings`**: General gets an **"Enter saves a comment"** switch row, so a host that renders `Settings` gets the row too. **`hideEnterSavesComment?: boolean`** (default false) hides it.

## A Send never skips on its own; one reply per session (published in core 0.25.14; additive exports, two output changes)

Approval "inbox-explicit-skip" (2026-10-21). `@plannotator/core/inbox-questions` gains **`inboxOtherStillOpenLine(questions)`** and the type **`InboxReplyMessageAnswers`**; **`INBOX_STILL_OPEN_LINE`** also matches the new line. **`composeInboxReplyBody`** gains two optional inputs, **`messages`** (every message a reply answers, each with its questions, sent and earlier answers) and **`replyTo`**; with answers on several messages, or on another message than `replyTo`, the answers section gets a `### Your message <id>` heading per message. Output changes: (1) a reply that sends answers or skips while questions stay open now carries "You have N other questions open in this thread. They stay open; the person will answer them in the Inbox. Don't re-ask them." after the words (before, no line); (2) the still-open count never counts the questions the reply sends. `@plannotator/core/inbox-delivery`'s **`inboxDefaultSkip`** keeps its signature and always returns false. `@plannotator/core/question-block`'s **`formatQuestionAnswersSection`** prints a `by_reply` skip as "Skipped by the person" (was "Skipped (not answered in this reply)") and no longer adds the "N were not answered in this reply; treat them as skipped…" sentence; nothing else in its output changes. A host that composes Inbox replies itself and wants the old body passes neither input and gets (1) anyway.

## Plan review's decision control (published in ui 0.54.0; additive, no core change)

Plan review now uses the same adaptive `DecisionControl` annotate and code review use (#1057). Everything below is optional; a host that passes none of it renders and posts exactly what it did before.

- **`utils/decisionSpec`**: `DecisionSpecInput.app` gains **`'plan'`**, and the input gains **`plan?: DecisionPlanInput`** (`{ answers, directEdits, answersOnly, agentName, approveTarget?, savedFilesOnly? }`). The plan arm: Approve (or `Approve → <agent>` for OpenCode's hand-off) with nothing to send, its caret holding "Approve with a note…" (only with `approvalNotesSupported`) and "Request changes…"; with feedback, Send Feedback (or "Send answers" when the only feedback is question answers), its caret holding "Send with a note…", "Approve with notes" (only with `approvalNotesSupported`) and "Approve, discard …" (always, with a confirm that names the agent when notes on approval would be lost). Ids are the existing `DecisionActionId`s; nothing new to handle.
- **`DecisionControl`** gains **`menuFooter?: ReactNode | ((api: { closeMenu }) => ReactNode)`**: rows under the decisions in the same menu. The arrow keys now also walk `role="menuitemradio"` rows. Absent: the menu is the decisions alone, as before.
- **`components/PlanDecisionMenuExtras`** (new, Plannotator chrome like `DecisionControl`): `AgentSwitchMenuSection({ agents })` (the "After approval, switch to" radio section; reads and writes the `agentSwitch` setting, the menu stays open on a pick) and `PermissionModeMenuLine({ agentName, modeLabel, onChange })` (one read-only line with a Change link).
- **`utils/agentSwitch`** gains **`agentSwitchTargetLabel(setting, agents)`** (the display name an approval hands off to; null when switching is off, or when it is `custom` with no name). `ApproveDropdown` uses it, which fixes one label: a `custom` switch with no name used to read "Approve → custom" (an agent that does not exist; approval sends no switch then) and now reads plain "Approve". Plannotator no longer renders `ApproveDropdown`.
- **`Settings`** gains **`onPermissionModeChange?: (mode) => void`**, called when its Permission Mode row changes. Absent: unchanged.

## Viewer `renderDirectiveBlock`; core `findDirectiveBlocks`, `blockKeyHash8` and `./inbox-actions` (published in ui 0.54.0 and core 0.25.14; additive, plan review unchanged)

Approval "inbox-next-actions" (2026-10-21): the Plannotator Inbox draws an agent's `:::action` block as a Action item card. Nothing below changes plan review, annotate or code review; a host that passes nothing renders exactly as before.

- **`Viewer` `renderDirectiveBlock?: (block: Block) => ReactNode | undefined`**: called for each `:::kind` directive block that is not a question; a returned node is drawn in place of the block's callout, inside a `<div data-block-id data-block-type="directive">` (wrapped `annotation-exclude` under `textComments`, as `renderQuestionCard`); `undefined` keeps the callout. Question blocks never reach it (they keep `renderQuestionCard`). Absent: every directive draws as today. Adds no classes to the shared stylesheet.
- **Core `question-block`** gains **`findDirectiveBlocks(markdown, { frontmatter? })`** → `{ directiveKind, startLine, endLine, inner, text }[]`: every top-level directive of any kind, found exactly as `findQuestionBlocks` finds question blocks (which now runs on it: its output is unchanged, tested), and **`blockKeyHash8(value)`**, the FNV-1a hash question keys use, for a host's own block keys. Question grammar is unchanged: `:::action` is not a question kind.
- **New core subpath `./inbox-actions`** (`packages/core/inbox-actions.ts`): the Inbox-only `:::action` reader (`parseInboxActionBlocks`, `parseInboxActionBlock`, `parseInboxActionWhere`, `inboxActionKey`, `INBOX_ACTION_KEY_RE`), the person's result check (`checkInboxActionResult`, `INBOX_ACTION_NOTE_MAX`), the reply section (`composeInboxActionsReply`, `INBOX_ACTIONS_HEADING`, `inboxActionTime`, `inboxActionResultLine`), `parseInboxDoneRef`, and the agent-facing texts (`INBOX_ACTION_GUIDE`, `INBOX_ACTION_EXAMPLE`, `INBOX_DONE_DESCRIPTION`). Pure, browser-safe.
- **Widened kinds in `inbox-types`**: `InboxQuestionRecord.kind` and `InboxQuestion.kind` are now **`InboxQuestionKind`** (`QuestionKind | "action"`); read a stored kind with **`readInboxQuestionKind(value)`** (`"unknown"` for a kind this build does not know: never answerable) or **`isInboxAction`**. Additive fields: `InboxActionFacts` / `InboxActionResult` on records and the wire (`action`, `action_result`), `InboxQuestionSummary.actions`, `InboxMessage.done` / `action_report`, `InboxMessageWire.actions` (window-side), `isInboxActionReport`. Code that passes a record's `kind` to `QuestionAnswer` must narrow it first (an action item has no `QuestionAnswer`). `inbox-questions`' `inboxQuestionState` reads an action item's `action_result`; `inboxSkipAnswer` takes a `QuestionKind`; `composeInboxReplyBody` leaves action items out; the set-aside and reopened notes list them as `- A1.`

## Tooltips: a borderless float at 150 ms (published in ui 0.54.0; visual change, no core change)

The owner's design-system ruling q4 (2026-10-22): the tooltip takes Soft's borderless float at 150 ms in every product. A host that renders ui's `Tooltip` sees two changes without passing anything:

- **No visible border.** The popup keeps a 1 px border, now `border-transparent` (so forced colors, Windows High Contrast, still paint its edge in the system colour), and its `shadow-md` is now **`--float-shadow`**, a new `theme.css` token: a faint 1 px ring inside the shadow plus a soft drop, defined in dark (`:root`, its ink the background taken toward black in its own hue where relative colours are supported, else the background) and in light (`.light`, ink the foreground). It is the formula of the Inbox's Soft float shadow. Override `--float-shadow` (and `--float-shadow-ink`) to restyle it; a host that wants the old outline back styles `[data-pn-tooltip]` (`border-color: var(--border)`).
- **150 ms to open, 400 ms to the next.** `TooltipProvider` without props now uses **`TOOLTIP_DELAY_MS`** (150) and **`TOOLTIP_SKIP_DELAY_MS`** (400), both exported from `components/Tooltip`; a `Tooltip` rendered outside any `TooltipProvider` opens after 150 ms too (Base UI's own default was 600). A provider's `delayDuration` / `skipDelayDuration`, or a trigger's `delayDuration`, still win, so a host that sets its own timing keeps it. `HostTitle` no longer passes its own 150 ms: it follows the provider (or the 150 ms default).

Plannotator's apps dropped their own timings (plan review and annotate 900 / 200, code review and the guides.show viewer 200 / 100, and the review app's per-trigger 200 to 300 ms) and use the defaults. The Inbox already drew its tooltips this way; its `[data-pn-tooltip]` rule now sets only the shadow (its Soft float, falling back to `--float-shadow`), and its sidebar edge tooltip (`.ib-edge-tip`) uses `--float-shadow` instead of a hard-coded shadow.

## Document text size (#2066; published in ui 0.54.0; additive, no core change)

Settings → Display can show a **Text size** row (13 / 15 / 17 / 19 / 21 px of body text, 15 = today). Everything is inert until a host opts in; a host that does nothing sees no change.

- **`utils/documentTextSize`** (new, import-free): `DOCUMENT_TEXT_SIZE_OPTIONS`, `DEFAULT_DOCUMENT_TEXT_SIZE` (15), `isDocumentTextSize`, `documentTextScale`, and **`applyDocumentTextSize(root, size)`**, which sets `data-doc-text-size` and `--doc-text-scale` (size / 15) on `root`, and removes both at the default.
- **`hooks/useDocumentTextSize()`** (new): applies the setting to the document element while mounted. Plannotator's plan / annotate app calls it; a host that wants the row to work calls it too.
- **Setting `documentTextSize`** (`config/settings.ts`, cookie-only `plannotator-document-text-size`, default 15).
- **`theme.css`**: rules gated on `[data-doc-text-size]` scale the blocks (`[data-block-id]`, `[data-diff-block-index]`, `[data-doc-text]`) inside a document container (`[data-doc-text-root]`: `Viewer`'s article and `PlanDiffViewer`'s), leaving out diagrams and the table / diagram popouts (`[data-popout]`): Tailwind's `--text-*` scale, the size a block root passes down (in the base layer, so a block's own size class wins), the renderers' fixed 12.5–15 px sizes, `pre code.pn-code`, the question context, and the controls beside the text (`ListMarker`'s `[data-list-numeral]` / `[data-list-check]`, `QuestionBlock`'s `[data-question-control]`). Without the attribute nothing applies. `Viewer`'s frontmatter card and `PlanRawDiffView` carry `data-doc-text`.
- **`Settings`** gains **`showDocumentTextSize?: boolean`** (default false): the row shows only when a host passes true, since it does nothing unless the page applies the setting.

## Back from a linked document keeps the reader's place (#2082; published in ui 0.54.0; additive, no core change)

- **`useLinkedDoc` option `scrollViewport?: HTMLElement | null`** (the element the documents scroll in, the host's `ScrollViewportContext` value). With it, opening a linked document from the root remembers where the reader was, and `back()` returns them there once the root has rendered. Without it nothing about scrolling changes.
- **`utils/scrollAnchor`** (new): `captureScrollAnchor(viewport)`, `restoreScrollAnchor(viewport, anchor)`, `scrollAnchorReady(viewport, anchor)`, `ScrollAnchor`. The anchor is the first `[data-block-id]` visible at the viewport's top plus its offset (the raw scrollTop is the fallback), so a reflowed column or a late image does not move the reader. `back()` re-anchors on the next frames until the block is in the DOM, then at about 150, 400 and 1000 ms. It ends early on the reader's own input (wheel, touchstart, keydown, pointerdown), on any scroll that is not its own, on the next navigation and on unmount. A raw-HTML root scrolls inside its own frame and is not restored.
- **`back(options?: { restoreScroll?: boolean })`** (was `back()`): `restoreScroll: false` skips the restore, for a caller that scrolls to a target itself; only an explicit false turns it off, so `back` handed to an onClick is unchanged. **`cancelScrollRestore()`** (new on the return): stops a restore still settling. Call it before a programmatic scroll (a jump to a comment, a Contents click, a reveal); assigning scrollTop during a smooth `scrollIntoView` cancels it in Chromium, so a live restore would otherwise undo the jump.
- **`open()` / `openLoaded()` option `restoreScroll?: boolean`** (#2128, additive): leaving a linked document for another one now also remembers where the reader was in it (per path), and reopening it with `restoreScroll: true` puts them back there with the same restore `back()` runs. For a host whose Back reopens a document that is not the root (Plannotator's review of several files reopens the bundle file a link was followed from). Without the flag nothing about scrolling changes.

## Image viewer: "Use ⌘ + scroll to zoom" (#2127; published in ui 0.54.0; visual change, additive prop, no core change)

The first time a plain wheel scrolls an image in **`ImageZoomStage`** (the lightbox, and any host stage), a pill in the middle of the stage says "Use ⌘ + scroll to zoom" ("Ctrl" off macOS), held while the wheel keeps scrolling and 2 s after (`WHEEL_HINT_HOLD_MS`), then faded (no fade under reduced motion). It is `aria-hidden` with `pointer-events: none`; a polite live region (`[data-wheel-hint-live]`, always in the stage) says "Scrolling moves the image. To zoom, hold Command (Control) and scroll." once, then empties. Never for a fitted image, Ctrl/⌘ + wheel, a pinch, or on a touch-only device. What a host notices:

- **Without a prop, once per stage mount** (so once per image, since hosts key the stage by image). To show it once per viewer instead, hold a **`WheelHintGate`** (`{ shown: boolean }`, exported from `components/ImageZoomStage`) for the viewer's life and pass it to every stage as **`wheelHint`**; `wheelHint={false}` turns it off. `ImageLightbox` does this itself (once per open).
- **`utils/platform`** adds `modKeySpoken` (`'Command'` / `'Control'`), the modifier as a screen reader says it in a sentence.

## Question cards: a recommendation names the choice it begins; an unmatched recommendation is an answer row; a `Context:` line is context (published in ui 0.54.0 and core 0.25.14; plan review, annotate and the Inbox change too)

From an Inbox card the owner saw: `Recommended: Unpin it` over `- Unpin it: the toast says …` drew a "Suggested · Unpin it" line with a **Use** button beside **Accept recommended** (two buttons doing the same thing), and a `Context:` line after the last bullet was read as that bullet's wrapped text.

- **core `parseQuestionBlock`: a recommendation that names the start of a choice.** When `Recommended:` matches no label exactly (or by any of the existing rules), it now names the ONE choice whose label (or full task-list text) begins with it followed by `:`, `—`, `–`, ` - ` or `(`, compared case-insensitively after the usual normalization (emphasis, whitespace, a trailing period). Zero or several such choices: unchanged, a suggested answer. Also per part of a pick-any list. Labels, descriptions and keys do not change (no "X: why" split of plain bullets: a stored answer quotes the label, and a stored Inbox record keeps the label it was parsed with, so splitting would make a new card's pick an unknown label to an older record).
- **core `parseQuestionBlock`: a `Context:` line** (any case, `**Context:**` too) after the prompt is context, never the continuation of the plain bullet, task-list choice or recommendation above it; the lines that wrap it stay context with it. It is kept as written (the `Context:` word included) and shows in the card's context. A `Context:` FIRST line is still the prompt, so no key moves; other `Word:` lines are unchanged. A plain bullet it used to swallow gains the old swallowed label as an alias, so an answer stored under it still selects the bullet (`canonicalQuestionAnswer`).
- **ui `QuestionBlock`: one concept, an answer row.** No "Suggested" line on a pick card any more (the owner: "What is the difference between suggested/recommended?", and "It should be inline as an answer, not an isolated thing"). A choice question whose recommendation names no choice draws it as one more row of the choice list, right after the agent's choices and before "Other…": the same radio (pick one) or checkbox (pick any), in the same group, the same row classes and `data-question-option`, the same **Recommended** tag a matched choice carries, so its accessible name is "<text> Recommended". The row carries `data-question-suggested`. Picking it stores exactly what **Accept recommended** stores, the text as the `other` answer (`{ selected: [], other }` on pick one; on pick any the ticks stay and `other` is set or cleared), so `question.choices`, their labels and order, keys and a host's check of picked labels (the Inbox's `checkInboxAnswer`) never see it, and the row never 422s. While the row holds the answer the "Other…" field shows empty (no second copy); typing there replaces it. The card knows the row holds it only when the row (its pick, or Accept recommended) set it while the card was open, or, for an answer it did not set (stored, from the host), when the Other answer is exactly the agent's text and the field does not have focus; typing in the field never becomes the row, so `Recommended: Yes` with "Yes, but slower" typed one key at a time stays in the field. On pick any, ticking the row while the field holds the reviewer's own text keeps that text, and unticking the row puts it back (in the card's memory only, for as long as it is open; a reload keeps the row's answer). The row stays after the card is answered (it is a choice), shows on read-only cards, checked when the answer was it, and the read-only Other row is then not drawn. Accept recommended moves focus to the row's control. A text question keeps its line above the field, now tagged **Recommended** instead of "Suggested" (still `data-question-suggested`, still in `aria-describedby`). The footer's Accept recommended is the one button (the line's **Use** button is gone). Settled cards are unchanged: no Accept on a settled card, and the row is pickable like any choice.
- **core: "(your recommendation)" for older answers.** `isRecommendedQuestionAnswer` takes an optional fourth argument, `RecommendedAnswerContext` (`recommendation`, `choiceLabels`, and `choiceAliases`, parallel to the labels and read with them), and `QuestionExportItem` the same three optional fields (`questionExportItems` and the Inbox fill them). With them, an answer that put the recommendation's own words in Other (a card through 0.28.26 read `Recommended: Unpin it` over `- Unpin it: …` as a suggestion and Accept filled Other) still exports as the recommendation, and so does a pick of the one choice an Inbox record's `suggested_text` begins (`recommendationHeadChoice`, exported: a record stored then has no recommended choice). Without the argument the function is unchanged.
- **core `QUESTION_AUTHORING_GUIDE`** (agent-facing; the `plannotator` skill and the Inbox's `send_message` description carry it): the Recommended bullet now teaches several recommendations on a pick-any question and says text naming no choice "shows as one more answer, tagged Recommended" (it said "a suggested answer"). Two phrases were shortened ("no jargon or internal names.", "(a plan, a mock)") so the `- [x]` rule still fits Claude Code's 2,048-character cut of `send_message`'s description. The `plannotator_inbox` tool entry does not carry the guide, so its size (`INBOX_TOOL_COST`) is unchanged.
- **core: pick any.** `Recommended: Search and replace` names a `Search and replace: both` choice whole before the text is split into `Search` and `replace`.
- **core: a `Context:` line inside a code fence** in a choice's continuation lines is the code's, not context.
- **core (Inbox): older records.** A stored plain-bullet label with a `Context:` line joined on (`Keep it pinned forever Context: …`, recorded by an Inbox through 0.28.26) also answers to the part before it (each ` Context:` in the label is tried, since the bullet's own words may hold the word), unless another choice has that name or another choice yields the same part, so two choices never share a name, so the card's pick of `Keep it pinned forever` is taken instead of `422 … is not one of the question's choices`.

## Question cards: contract lines and picture choices (published in ui 0.54.0 and core 0.25.14; additive; plan review, annotate and the Inbox show them)

Approval "inbox-decision-mode", agent contract lines (2026-10-24). All optional and additive to `:::question` blocks; a block without them parses and renders exactly as before.

- **core `ParsedQuestion`** gains optional `stakes`, `shows` (`QuestionShows { kind: 'image' | 'link', label, src }`), `why` and `reversible` (`QuestionIrreversible { value: false, why? }`; absent means reversible). They come from `Stakes:`, `Shows: ![alt](path)` / `Shows: [name](file)`, `Why:` and `Reversible: no — <why>` lines after the prompt at the block's own indent (an indented one under a choice is that choice's text), read with `Context:`'s leniency, never the prompt, never context, never changing the key. A value that does not fit stays prose. **New parse option `contractLines`** (default true, the `decisionLines` precedent): false keeps the lines as context and never sets the fields; prompt, key and choices are unchanged.
- **ui `Viewer` `questionContractLines`** (default **false**): the card draws the lines only when a host passes true (the Plannotator Inbox does). Plan review and annotate leave it off, so they show the lines as plain text, as approved. `BlockRenderer` gains `questionContractLines` (default false, for a question it parses alone) and `questionPictureChoices`; `Viewer` gains `questionPictureChoices` (default true) and passes both on.
- **core `QuestionChoice.image`** (`QuestionChoiceImage { alt, src }`): a choice's first markdown image (`- [ ] Label — ![alt](path) rest`, a plain bullet the same way, or an image inside the label). The label stays plain (an image in the label is taken out and the raw label kept in `aliases`, so `canonicalQuestionAnswer` maps an answer stored against it); `alt` falls back to the label; `src` is exactly as written. **A behaviour change for documents that already put an image in a choice**: their label no longer carries the markdown, so the export prints the plain label. Also exported: `questionLabelWithoutImage(label)`.
- **ui `QuestionBlock`** draws Stakes under the prompt (`data-question-part="stakes"`, part of the card's `aria-describedby`), Shows as a chip (an image chip calls `onImageClick` with the resolved URL; a file is an ordinary inline link, so a host's `LocalLinkContext` applies), Why under the choices ("Why <recommended>: …"), and Reversible: no as a "Can't be undone" tag (tone `warn`, `bg-warning/15 text-warning`). No confirm step.
- **Picture tiles.** With any picture choice, the choices are a grid of tiles (`[data-question-tiles]`, `[data-question-tile]`): a native `<label>` holds the picture (`img[data-question-picture][data-zoomable]`) and a real radio or checkbox, so the picture and the label pick and the keyboard works; a separate zoom button (`[data-question-zoom]`, outside the label) calls `onImageClick`. The picture's URL is resolved exactly as an inline markdown image (the `ImageResolverContext` resolver, else `getImageSrc(src, imageBaseDir)`). The extra Recommended row and Other stay text rows. New prop **`pictureChoices?: boolean`** (default true; `Viewer` / `BlockRenderer` `questionPictureChoices`): false draws text rows. The card also draws text rows when the resolver answers `unavailable` for every picture or every picture fails to load. A picture the resolver answers `unavailable` for is drawn as the same placeholder an inline image gets (`[data-image-unavailable]` carrying the resolver's `title`), in its tile or after its row's label, so a host that counts or loads held images by that placeholder sees these too. Also exported: `parseQuestionChoiceText(raw)` (a task-list choice's text read as this parser reads it). A host that wires its own click handling on document images should skip `img[data-question-picture]` (the Plannotator Inbox does), or one click picks and zooms.
- **`pictureBadge?: (choice) => string | null`** (`QuestionBlock`; `Viewer` / `BlockRenderer` `questionPictureBadge`): a small label over a picture tile's picture, top left (`[data-question-picture-badge]`). Drawn by `QuestionPictureTiles` (its `pictureBadge` prop, which the card passes through), so a host's own decision surface can label its tiles the same way; styled inline, so it adds no CSS class. Display only: never the answer, never parsed. Default absent, so every card draws as before. The Plannotator Inbox's onboarding tour labels its pictures ("Mockup · VS Code", "Screenshot · Inbox").
- **`collectDocumentImages`** (the lightbox's stepping) also counts `img[data-zoomable]`.
- New Tailwind classes in the card change the shared stylesheet (the guides.show viewer's pinned CSS was re-synced).

## `QuestionPictureTiles` (published in ui 0.54.0; additive, the card unchanged)

- **`QuestionPictureTiles`** (exported from `components/blocks/QuestionBlock`): the question card's picture-choice tile grid as a component of its own, so a host that draws its own decision surface draws the same tile (the Plannotator Inbox's decision mode does). Props: `choices` (`QuestionPictureTileChoice`: `label`, `description?`, `recommended?`, `image?`), `urls` (each choice's resolved picture URL, null for none), `selected`, `inputType` (`radio` / `checkbox`), `name`, `readOnly?`, `onPick(label, checked)` (the tile's input changed: the picture and the label pick through it), `onZoom?(url, alt)` (the separate zoom button; absent, no button; it never picks), `onPictureError?`, `heldTitle?`, `renderText(text)`, and host seams `labelProps?(label)`, `inputProps?(label)` (the card passes its drag guard; decision mode answers on a click or Enter) `renderBadges?(choice, index)` (default: the Recommended tag) and `pictureBadge?(choice)` (a label over the picture, see above). New hooks for host CSS: `[data-question-tile-recommended]`, `[data-question-tile-picture]`, `[data-question-tile-caption]`, `[data-question-tile-label]`, `[data-question-tile-description]`. The card draws exactly what it drew before (same classes and attributes, plus those hooks).
- **Picture choice layout facts (additive).** `QuestionBlock` takes an optional **`pictureSize?: (url) => { width, height } | null`** (`Viewer` / `BlockRenderer` `questionPictureSize`; `QuestionPictureTiles` `pictureSize?(index)`, asked loaded or not, so a picture that fails keeps its shape): a picture's size in pixels when the host knows it before the picture loads. Absent, or null, nothing changes. The tiles now also carry facts a host's CSS can lay them out from, and draw nothing differently without such CSS: on the grid `[data-question-tiles-count]`, `[data-question-tiles-shape]` (`tall` / `pano` / `wide` / `mixed`), `[data-question-tiles-words]` (`short` / `medium` / `long` / `essay`) and `[data-question-tiles-bare]`; on a tile `[data-question-tile-shape]` (`pano` / `wide` / `square` / `tall` / `scroll`, only with a known size, kept when the picture fails) and `[data-question-tile-no-picture]`; on the picture box the custom properties `--question-picture-ratio` and `--question-picture-width`; on a picture that failed to load (not a held one) `[data-question-picture-failed]`. The rules behind them are exported from `components/blocks/questionPictureLayout` (`questionPictureShape`, `questionPicturesShape`, `questionChoiceWords`, `drawnTextColumns`). The Plannotator Inbox passes the size it recorded at send time and draws its "Adaptive" layout from these hooks in `inbox.css` (shipped as `inbox-thread.css`), so a Workspaces thread that uses that stylesheet and passes `questionPictureSize` gets the same layout.

## Hover cards outside the Inbox: `onlyWithData`, `RefHoverCards`, `refCardRouteTransport` (published in ui 0.54.0; additive, no core change)

- **`useRefHoverCards(rootRef, { onlyWithData })`** (default false, so the Inbox's card is unchanged): true opens a card only once the transport answered `ok`, with no loading skeleton and no failure card; a hover or focus that leaves first shows nothing, and a tap on a touch screen follows the link (no sheet), unless click to pin is on (below). Plannotator's plan, annotate and review apps pass it, so a person without gh / glab sees links exactly as before.
- **`RefHoverCards`** (`components/RefHoverCard`): the hook as a component (`rootRef`, `delayMs?`, `onlyWithData?`), for a host whose root element is not mounted at its first render (behind a loading state): rendered inside that root, its listeners attach once the element exists.
- **`refCardRouteTransport(route)`** (`utils/refCard`): a `RefCardTransport` over a server route answering like Plannotator's `GET /api/ref` (`?url=` → `ForgeRefCardResult`); a `404` turns it off for the life of the page.

## Click to pin a ref card: `configurePlannotatorUI({ refCardClick })`, `refCardAction` (unreleased; needs the next published `@plannotator/ui`; additive, off unless a host opts in; no core change)

- **`refCardClick`** (default **false**; `utils/refCardClick`): off, every link behaves as in the published ui: a plain click follows it (on a touch screen the Inbox-style host still shows the sheet, as before). On, a plain click, tap, Enter or Space on an issue / PR / MR reference **written in prose** opens its card pinned instead of following the link; Cmd/Ctrl/Shift/Alt and middle clicks still follow it. Plannotator's Inbox, plan review, annotate and code review turn it on. Workspaces is unchanged until it passes `refCardClick: true`.
- **Which links:** only anchors `InlineMarkdown` marks with `data-ref-card-prose` (a `#12`, an `owner/repo#12`, a bare pasted URL or an `<https://…>` autolink; `REF_CARD_PROSE_ATTR`, `proseRefLinkProps(href)` for a host's own prose linker), and only when the URL is the page itself (`refUrlIsWhole`: no path after the number, no `#fragment`; a comment permalink or a PR's Files tab follows its href). A labelled Markdown link and every button-like "Open on GitHub" link follow their href, so a new one is safe by default. With it on, a marked ref also gets `aria-haspopup="dialog"` and `aria-expanded`, and the controller sets `aria-controls` while its card is open.
- **No dead click:** a ref known to have no card (its own answer, or its host's last answer: no gh / glab, signed out, a forge this computer does not read, rate limited, offline; `refCardKnownMissing`) follows the link at once. A press asks for the answer before the click lands; with none yet, the click shows the pinned loading card, whose "Open on GitHub" is the link itself, then the answer or the quiet failure with the same link. Nothing is ever followed later by a programmatic click.
- **Pinned stays pinned** (with it on): a hover or focus on another ref, in any region, opens nothing; a click on another ref moves the pin; a second click on the link closes it; a double-click or a held Space leaves it open. A pin by the keyboard moves the focus into the card; Escape or Close gives it back to the ref.
- **`refCardAction`** (default none): the host's own link left of "Open on GitHub" (the Inbox's "Open in Reviews"), asked when the card draws, again when the host calls `refreshRefCardAction()` (its list changed: the link goes when the host answers null), and again on the press; gone by then, the press opens the forge's page.

## Rich-text Copy (#1972, #2191; published in ui 0.54.0; additive, off unless a host opts in)

- **`configurePlannotatorUI({ richCopy })`** (default false; `utils/richCopyPolicy`): with it on, the selection toolbar's one Copy button (`Viewer`, `HtmlViewer`; the same copy icon and "Copy" tooltip) copies a text selection as rich text, `text/html` plus `text/plain` in one clipboard write, so a plain field still pastes plain text; Copy then shows also where `hideCopyButton` hid it (the Viewer on desktop). There is no second button. Off, Copy is exactly as before: plain text, nothing built. Plannotator's plan review, annotate, code review and Inbox window turn it on. No keyboard shortcut; Ctrl+C / Cmd+C and Vim `y` are unchanged.
- **`AnnotationToolbar` `getRichCopy`** (new, optional): a builder called only when Copy is pressed, returning `RichCopySource` (`{ html, text, truncated? }`, `{ tooLarge, text, truncated? }` or null), synchronously or as a promise. `ToolbarState.getRichCopy` carries it from `useAnnotationHighlighter` (a range over the pending highlight's marks) and from `useHtmlAnnotation` (a bridge round trip). After a rich copy the tooltip reads "Copied!"; a plain-text fallback says what went on the clipboard (`richCopyOutcomeLabel`).
- **`utils/richClipboard`** (new): `copyRichSelection`, `copyRichTextToClipboard`, `selectionRangeToHtml`, `richCopySourceFromRange`, `sanitizeRichHtml`, `plainTextClipboardHtml`, `isLoopbackHostname`, the caps `MAX_RICH_CLIPBOARD_HTML_LENGTH` (256 KiB, the bridge) and `MAX_RICH_CLIPBOARD_OUTPUT_LENGTH` (512 KiB, the clipboard), and `utils/richClipboardLists`. The copied HTML is rebuilt from an allowlist: structural and inline tags, `href` (http, https, mailto, tel; never one on the page's origin or a loopback host), list `start` / `value`, table spans and scope, `dir`; no `title`, script, style, handler, class or `data-*`.
- **Bridge** (additive, no `BRIDGE_PROTOCOL_VERSION` bump): the text-selection message gains `richCopy: true` and `textCut`; the parent posts `rich-copy-request` `{ id }` and the bridge answers `rich-copy` `{ id, html, text, truncated, tooLarge }`. An older bridge asset sends no `richCopy`, so its Copy stays plain text.
- **`BlockRenderer`** list items carry `data-rich-list-level`, `data-rich-list-kind`, `data-rich-list-index` and `data-rich-list-checked` (read by the list rebuild).

## The Inbox thread's rules in core: `./inbox-folding`, `./inbox-delivery-line`, `./inbox-open-questions`, `./inbox-format` (published in core 0.25.14; additive, no ui change)

Slice 1 of the Inbox thread extract (plan record, not in this repo). These pure modules moved from `packages/inbox` into core **unchanged**, so a host of the shared thread parts can use the Inbox's own rules. Only their import specifiers changed: `@plannotator/core/x` became `./x`, and `./format` became `./inbox-format`. Each is browser-safe and imports only core. The old paths (`packages/inbox/folding.ts`, `deliveryLine.ts`, `openQuestions.ts`, `format.ts`) are one-line `export *` shims, so every Inbox import and test runs unedited. No ui export changes yet. **Experimental** until Workspaces ships on them: the names and shapes follow the Inbox and may still change with it.

- **`./inbox-folding`**: what folds when a thread opens and what a folded line says (`lookBoundary`, `planFolds`, `foldSnippet`, `holdingsOf` …).
- **`./inbox-delivery-line`**: the words under the person's last reply (`deliveryLine`, `deliveryText`, `restartNote`, `RecipientConnection` …). It is not named `inbox-delivery` because `inbox-delivery.ts` already exists.
- **`./inbox-open-questions`**: the open questions list's rules (`threadOpenQuestions`, `openQuestionsLabel`, `skipSelection` …). It needs `./inbox-format`'s `formatCount`.
- **`./inbox-format`**: display helpers with fixed `en-US` `Intl` formats (`shortTime`, `whenTime`, `fullTime`, `formatCount`, `agentName` …).

Publish core first, then ui, as always. These subpaths need no ui bump until ui imports them.

## Inbox thread stylesheet: `@plannotator/ui/inbox-thread.css` (ui 0.56.0; additive, no core change)

The parts in `components/inbox-thread/` draw with the Inbox's `ib-` classes. `packages/inbox/inbox.css` stays their only source. `scripts/build-inbox-thread-css.ts` generates `inbox-thread.css` from it at `prepack`, the pattern of `bridge-script.asset.js`: gitignored, in `files`, exported as `./inbox-thread.css`. It is the whole sheet in the source's order, about 560 KB raw and 79 KB gzipped (511 KB and 78 KB after a host's bundler minifies it). A thread-only subset can come later.

**What generation changes.** The comments go, and whatever would reach a host page outside `.pn-inbox`. `tests/inbox-thread-css.test.ts` runs the generator over the real `inbox.css` and checks each of these from the outside:

| In `inbox.css` | Reach | In the sheet |
|---|---|---|
| `html, body, #root` (`@layer base`) | height and margin of the page | dropped |
| `html:has(.pn-inbox), body:has(.pn-inbox)` (phone block) | the page's background | dropped |
| `:root[data-ib-keyboard-pin]:has(.pn-inbox)` (phone block) | `overflow: hidden` on the page while the Inbox pins the keyboard | dropped |
| `body:has(.pn-inbox) :is(input…, textarea, select)` (phone block) | every field on the page at `16px !important` | scoped |
| `pre code.pn-code`, `[data-local-link="unavailable"]`, `kbd[data-keycap]::after`, `[data-open-in-menu] …`, `[data-comment-popover] …`, `[data-full-view-menu] …`, `[data-thread-owner] b` | ui's own elements and attributes, anywhere on the page | scoped |
| `.tp`, `.tp-*`, `.pm-*` | unprefixed classes a host may also use | scoped |
| `.ib-*`, `dialog.ib-*`, `::highlight(ib-*)` and the rest | prefixed, but matching outside the root | scoped |
| `@keyframes tp-draw` | a global name without the prefix | `ib-tp-draw`, with its use |
| `:root` and `:root.light` token blocks | `--ib-*` only, checked rule by rule | kept |

Scoping prefixes `:where(.pn-inbox)`, after any leading page element (`:root.light :where(.pn-inbox) .ib-linknote`). It adds no specificity, so the sheet's own cascade is the source's, rule for rule. The sheet has no `@font-face`, no `@import` and no `url()` but one inline `data:` mask. It names two layers, Tailwind's `base` and its own `ib-type`. A new at-rule in `inbox.css` that the generator does not know fails `prepack`, so someone decides what it does in a host first. So do nested CSS, `body > x`, and a renamed keyframe name held in a custom property, which the rename cannot follow. The generator reads the sheet with postcss, a devDependency of this package only: it runs at `prepack` and nothing at runtime needs it.

**What a host does.**

1. Import the sheet **outside any cascade layer, after the host's base reset**, as with `contents-rail.css`. In Workspaces that is next to `contents-rail.css` in `src/styles.css`, not in `src/plannotator/plannotator.css`: inside `layer(plannotator)` the sheet would lose to Tailwind's preflight in `base`.
2. Keep `styles.css`. The sheet reads the theme tokens (`--background`, `--card`, `--muted`, `--border`, `--primary`, `--ring`, `--font-sans`, `--font-mono` and the rest) and defines none of them.
3. Wrap the parts in one root: `<div className="pn-inbox" data-pn-tooltip-root="">`. Both on the same element, or a `Tip` portals outside the root and loses its look. The root sets `height: 100%`, `position: relative`, the type and `background: var(--ib-ground)`. The Inbox's pane paints `--card` over that, so a host matches it with `background: var(--card)` on its root, or uses its panel's own surface. In a scrolling panel `height: 100%` stops the background short of tall content: set `height: auto` on the root, or make the root the scroller.
4. Load the fonts, as for `styles.css`: Inter and Geist Mono, or your own under `--font-sans` and `--font-mono`. A Tailwind host sets both on its root: Tailwind's `theme` layer defines them too, and it beats `styles.css` in `layer(plannotator)`, so without this the parts draw in the system font.
5. Set the mode on `<html>` the way `ThemeProvider` does: the light half of the tokens reads `:root.light`. `styles.css` also holds every transition at 0 s until `<html>` has `.transitions-ready`, which `ThemeProvider` adds after mount. A theme switch lands in one frame: while `<html>` has `.pn-theme-switching` (`THEME_SWITCHING_CLASS`), `styles.css` sets every transition's duration and delay to 0 s. `ThemeProvider` holds it on every switch, from the class swap until two frames after the redraw commits. A host that swaps the theme classes on `<html>` itself calls `holdThemeSwitch()` (from `components/ThemeProvider`) just before its swap: it adds the class and removes it two frames later. A part that redraws in the new theme a frame later (it reads the new tokens in `requestAnimationFrame`, as the Pierre diff parts do) calls `extendThemeSwitch()` just before that redraw, which restarts the two frames while a switch is landing and does nothing otherwise. The rule covers the whole page with `!important`: for those 2 to 3 frames after each switch, every transition on the page lands at once, the host's own included (an animated sun/moon icon jumps instead of turning, and the host's colour fades are instant). A transition already running finishes normally. See "Instant theme switch".
6. Portal into the root. The `ib-` rules match only inside `.pn-inbox`, so a popup a part sends to `document.body` has no look.

**What the Inbox's window owns and a host does not get.** `--ib-vvh`, `--inbox-text-size`, `--sidebar-width`, `data-view`, `data-ib-keyboard` and `.ib-phone` come from the Inbox's own code. Their rules ship, inert, with fallbacks where the source has them. `@container ib-thread` needs the Inbox's `.ib-pbody` around the parts, and `@container ib-ask` its `.ib-askline`; without them those rules do not apply.

**Viewport queries.** The sheet keeps the Inbox's media queries, and they measure the window, not the panel. For the parts in the folder today the one that matters is the phone block, `@media (max-width: 767px), (max-height: 500px) and (max-width: 1023px) and (pointer: coarse)`. Under it `.ib-att-t` takes the full width and 56 px of height, and `.pn-inbox` paints `--card`. Most of its 712 selectors belong to the Inbox's window or to parts that have not moved yet.

## Document font (#1657; published in ui 0.54.0; additive, no core change)

Settings → Display can show a **Document font** row beside Text size. Inert until a host opts in, like Text size.

- **`utils/documentFont`** (new): `DOCUMENT_FONT_OPTIONS` (Theme Default, Serif, Sans Serif, Monospace), `documentFontStack(value)`, and **`applyDocumentFont(root, value)`**, which sets `data-doc-font` and `--doc-font-family` on `root`, and removes both at the default.
- **`hooks/useDocumentFont()`** (new): applies the setting to the document element while mounted.
- **Setting `documentFontFamily`** (`config/settings.ts`, cookie-only `plannotator-document-font-family`, default `''` = the theme's font).
- **`theme.css`**: one base-layer rule gated on `[data-doc-font]` sets the font on the blocks Text size scales; code keeps its monospace font, and figure captions keep the sans font. `PlanCleanDiffView`'s unchanged chunks now carry `data-doc-text`, so both Text size and the font reach them.
- **`Settings`** gains **`showDocumentFont?: boolean`** (default false). The Code Font row and the new row share one `FontFamilyField`; Code Font behaves as before (its select now has an `aria-label`).

## AsciiDoc documents (#1009; published in ui 0.54.0 and core 0.25.14; additive, one widened setter)

`@plannotator/core/annotatable` gains `DocumentRenderKind` (`DiagramRenderKind | "asciidoc"`), `documentRenderKindForPath`, `isDocumentRenderKind` and `annotateDocumentRenderKind`; `.adoc`/`.asciidoc` join the annotatable sets. `@plannotator/ui` gains `utils/asciidocParser` (`parseAsciidocToBlocks`, the same Block model as the markdown parser), `DocumentRenderAs` widens to include `'asciidoc'`, and share payloads may carry `r: 'asciidoc'`. `useSharing` takes an optional trailing `renderAs` and its `setRenderAs` parameter widens to `DocumentRenderAs`, so a host whose state is typed `'markdown' | 'html'` must widen its setter. Publish core first.

## Instant theme switch (ui 0.59.0; additive, no core change)

A light/dark or palette switch used to freeze the page, then fade: `styles.css` gives every element a 150 ms colour transition, and a switch changes every colour, so the browser started one transition per element at once. Now the new colours paint in one frame.

- **`THEME_SWITCHING_CLASS`** (`'pn-theme-switching'`): while `<html>` has it, `styles.css` sets `transition-duration` and `transition-delay` to 0 s on `html`, every element and their `::before`/`::after`, with `!important`. Only timing changes: a transition already running finishes normally.
- **`ThemeProvider`** holds it on every switch (a mode or palette pick, Match system following the computer, config arriving, printing), from the class swap until two frames after the redraw commits. A host that renders `ThemeProvider` has nothing to do.
- **`holdThemeSwitch()`**: for a host that swaps the theme classes on `<html>` itself. Call it just before the swap; it adds the class and removes it two frames later (a later call restarts the two frames).
- **`extendThemeSwitch()`**: for a part that redraws in the new theme a frame later (it reads the new tokens in `requestAnimationFrame`, as `usePierreTheme`, `DiffHunkPreview` and `CodeFilePopout` do). Call it just before that redraw: while a switch is landing it restarts the two frames, otherwise it does nothing.
- **What a host sees:** for those 2 to 3 frames after each switch, every transition on the page is zeroed, the host's own included. A host's animated sun/moon toggle jumps instead of turning, and its own colour fades are instant. Hover fades come back when the class goes.

## Hide the repository owner (ui 0.59.0; additive, no core change)

Settings → General gains a **Hide the repository owner** switch, off by default (today's `owner/repo`). On, the repository chip names the repository alone; its hover keeps `owner/repo`.

- **`utils/repoLabel`** (new, import-free): **`repoLabel(display, hideOwner)`** returns `display`, or its last `/` segment when `hideOwner` is true.
- **Setting `hideRepoOwner`** (`config/settings.ts`, cookie-only `plannotator-hide-repo-owner`, default false).
- **`DocBadges`** and **`PlanDiffViewer`** read the setting for the repository chip's text. `repoInfo` is unchanged, and so is the chip at the default.
- **`Settings`** gains **`hideRepoOwnerSetting?: boolean`** (default false) to hide the row.

## Ctrl+C / Cmd+C after the highlight (next ui release; behavior fix, additive export, no core change)

Ctrl+C / Cmd+C copied the selected words only while the `Viewer`'s selection toolbar was up. Once the comment composer opened (its textarea takes the focus) it copied nothing, and the same held for the HTML composer, the plan diff's block composer, the code-file view's line composer, and every other host of `useAnnotationHighlighter`, which copied nothing even at the toolbar stage. Every host gets the fix; there is no prop. It is the browser's own copy (the `copy` event, written inside the key press), not a new shortcut.

- **`utils/highlightCopy`** (new): **`useHighlightCopy(text)`** writes `text` into the page's `copy` event while it is non-empty; **`writeHighlightCopy(event, text)`**, **`copyHasOwnSelection(event)`** and **`copyFromOtherField(event)`** are the rule, and **`HIGHLIGHT_COMPOSER_ATTR`** (`data-highlight-composer`) marks a composer that is not a `CommentPopover`. The copy is plain text, as Ctrl+C at the toolbar stage always was (rich text is the Copy button's alone). Text the person selected in an input or textarea, or anywhere in the page, always copies natively; a field outside the highlight's composer (`CommentPopover`'s `data-comment-popover`, or `data-highlight-composer`) keeps the browser's copy even with only a caret, as every field did before; an event another handler took is left alone.
- **`useAnnotationHighlighter`** copies the selection while its toolbar is up and while that selection's composer is open (with `onHostDraft`, the toolbar stage only: the host owns the composer). The `Viewer`'s own copy listener is gone and it gets the copy through the hook; a host that mounts the hook directly gets it too.
- **`HtmlViewer`** copies the composer's selected text (or a pinned element's text) while the composer is shown. **`PlanCleanDiffView`** copies the words dragged over when a click opened a block composer. **`CodeFileView`** (`components/CodeFilePopout`) copies the chosen lines, line breaks kept, while its line composer is open.
## The law (guardrails for anyone editing `@plannotator/ui`)

These are enforced socially and, where possible, by CI. They exist because a prior from-scratch reimplementation of this UI broke the app and was reverted.

1. **Don't reimplement the document UI from scratch.** Add a seam; don't rebuild.
2. **Every seam's default must reproduce today's Plannotator behavior.** Plannotator passes nothing and stays byte-for-byte unchanged.
3. **`@plannotator/core` is browser-safe and zero-dep — no `node:` imports.** CI enforces it.
4. **Never delete working Plannotator code until a human confirms parity in the browser.**

See `packages/ui/README.md` and `packages/ui/AGENTS.md` (CLAUDE.md symlink) for the short version that lives next to the code.

## `CodeFileView` `extraCss` and `CodeAnnotation.outsideDiff` (published in ui 0.54.0; additive, no core change)

**`CodeFileView`** (`components/CodeFilePopout`) gains **`extraCss?: string`**, appended to the theme CSS inside the file's shadow root (Pierre's `unsafeCSS`). Plannotator's code review draws the Whole file view's change bars with it (rules on `[data-gutter] [data-column-number="N"]`). Absent: today's view, byte for byte.

**`CodeAnnotation.outsideDiff?: boolean`** marks a code-review comment on lines outside the diff (a file the review does not change, or a changed file's lines outside its hunks). `CodeFileView`'s inline comment card shows a "not in the diff" chip for it. Annotations without it render exactly as before.

## `CodeFileView` `revealLine`, `onTokenTarget`, `onTokenNavigate` (published in ui 0.54.0; additive, no core change)

**`CodeFileView`** (`components/CodeFilePopout`) gains three optional props for a host's code navigation (Plannotator's code review: Go to Definition, references and Back/Forward land in a file at a line):

- **`revealLine?: { line: number; token: number }`** scrolls the line to the middle and marks it (Pierre's selected line) once per `token`, until a comment or another file takes the mark.
- **`onTokenTarget?: (kind: 'enter' | 'leave' | 'click', target: CodeFileTokenTarget) => void`** reports the token under the pointer and the last one clicked. Passing it (or `onTokenNavigate`) turns on Pierre's token transformer for the file.
- **`onTokenNavigate?: (target: CodeFileTokenTarget) => void`** is a Cmd/Ctrl-click (or Alt-click) on a token.

`CodeFileTokenTarget` is `{ tokenText, tokenElement, lineNumber, lineCharStart }`. Absent: today's view, byte for byte (`CodeFilePopout` and the Inbox pass none).

## `HtmlViewer` `sandbox` (published in ui 0.55.0; additive, no core change)

**`HtmlViewer`** (`components/html-viewer`) gains **`sandbox?: string`**, the srcdoc frame's whole `sandbox` attribute. Added for Workspaces: #2063 changed the default from `allow-scripts` to `allow-scripts allow-modals` with no way to opt out, and in Workspaces a `prompt()` or `confirm()` from a shared, user-written document would draw a dialog over its origin.

- **Absent:** `HTML_VIEWER_SANDBOX`, `"allow-scripts allow-modals"`, as before. Plannotator passes none, so the Inbox, annotate and review frames are unchanged.
- **Set:** the value is the attribute as given. Workspaces passes `sandbox="allow-scripts"` and can drop its pnpm patch.
- **Not a string** (`null` from an unset config field, for example): the default, never a frame without a sandbox. React drops a `null` attribute, and a destructuring default does not catch `null`, so `HtmlViewer` checks the type itself.
- **`""`** (or only spaces): kept as given. That is the strictest frame, with no scripts, so the annotation bridge never starts and the page cannot be annotated. It never widens to the default. With `hostNavigates` it becomes `allow-popups` alone.
- **A changed value** applies when the frame next loads a document (a new `rawHtml`, for example): browsers read `sandbox` at navigation. To apply it to the document already shown, remount the viewer (for example, key it on the value).
- **With `hostNavigates`:** `allow-popups` is still added when the value lacks it, because that mode opens links with `window.open`.
- **Never add `allow-same-origin`** beside `allow-scripts`: the page could then remove its own sandbox and reach the host's origin.
- Live-app mode (`src`) has no sandbox and ignores the prop. `HtmlViewer` draws one frame, so the prop covers every frame of the document.
- Pinned by `components/html-viewer/HtmlViewer.sandbox.test.tsx`: no prop gives `allow-scripts allow-modals`, `sandbox="allow-scripts"` gives exactly `allow-scripts`, `hostNavigates` adds `allow-popups` to either, `null` gives the default (with and without `hostNavigates`), `""` gives an empty attribute, and `src` mode has no sandbox.

**Note for hosts that pin CodeMirror (from ui 0.54.0).** ui 0.54.0 raised its CodeMirror and Lezer minimums. A host that pins these packages lower must raise its pins to at least these, or its build ships two copies (two `@codemirror/state` copies break editor extensions at runtime):

| Package | ui 0.54.0 range | ui 0.53.1 range |
|---|---|---|
| `@codemirror/commands` | `^6.11.1` | `^6.11.0` |
| `@codemirror/language` | `^6.13.1` | `^6.12.4` |
| `@codemirror/legacy-modes` | `^6.5.5` | `^6.5.3` |
| `@codemirror/state` | `^6.7.6` | `^6.7.2` |
| `@codemirror/view` | `^6.43.14` | `^6.43.10` |
| `@lezer/common` | `^1.5.3` | `^1.5.2` |
| `@lezer/highlight` | `^1.2.5` | `^1.2.3` |

These did not change: `@codemirror/autocomplete` `^6.20.3`, `lang-javascript` `^6.2.5`, `lang-json` `^6.0.2`, `lang-markdown` `^6.5.2`, `lang-python` `^6.2.1`, `lang-yaml` `^6.1.3`, `merge` `^6.12.2`, `search` `^6.7.2`.

## KaTeX 0.19 (published in ui 0.55.0; dependency bump, no API change, no core change)

**`katex` is now `^0.19.0`** (was `^0.18.11`). npm marks 0.18.11 deprecated ("Accidentally published with breaking changes. Use 0.19.0 instead."), and `^0.18.11` resolves only to 0.18.x.

- **Rendering is unchanged.** The 0.19.0 tarball matches 0.18.11 file for file, except for the version string (`katex.version` and the `.katex-version::after` content) and the READMEs. The fonts are identical. The breaking change named in the 0.19.0 notes shipped in 0.18.11: a missing character metric is reported through `strict` (code `symbolNotInFont`), and a `strict` callback that returns `undefined` or `null` now warns. ui calls KaTeX with `strict: 'warn'` and no callback, so ui is not affected. Plan review screenshots of a math fixture (inline, display, `aligned`, `\text`, `\def` / `\newcommand`, `\tag`, `cases`, and errors) show 0 changed pixels between 0.18.11 and 0.19.0, in dark and light.
- **Hosts that serve their own KaTeX stylesheet should move it to 0.19** (CDN or self-hosted; see "Math rendering (KaTeX)" above). A 0.18.11 stylesheet still works, because its rules are the same as 0.19's. But 0.18.x is deprecated, and the stylesheet and the bundled JS should stay on one version.
- **Mermaid 12.2.0 still declares `katex ^0.18.0`.** ^0.18.0 does not accept 0.19, so without action the install holds two KaTeX copies: 0.19 for ui and 0.18.11 (deprecated, with an npm warning) for Mermaid's `$$` labels. A bundle that imports Mermaid with no `katex` redirect then carries both copies. In Plannotator these are the plan page, the Inbox and the phone surface: without the override, each carried Mermaid's 0.18.11 too, about 262 KB more on the plan page. Code review's diagram engine is not affected, because `apps/review/diagram-engine/build.ts` (`mermaidKatexFromPage`) already sends Mermaid's `katex` import to the page's copy. Plannotator's root `package.json` has the override `"katex": "^0.19.0"`, so the install and those bundles hold one copy. **Remove that override when ui moves to a Mermaid that declares `katex ^0.19`** (package.json cannot hold a comment, so the note is here). A host has two ways to keep one copy:
  - Add the same override: `pnpm.overrides` for pnpm, `overrides` for npm, or `resolutions` for Yarn.
  - Point Mermaid's `katex` import at `utils/mermaid-math-slot` (see "Lazy renderers and eager entries", item 2).
- **0.19.1** (2026-10-23) fixes a `%` inside a raw argument. `^0.19.0` accepts it. This repo's lockfile records 0.19.0, because `bunfig.toml`'s seven-day `minimumReleaseAge` holds 0.19.1 back until 2026-10-30.

## `HtmlViewer` `touchSelection` and `revealPin({ clearBottom })` (published in ui 0.58.0; additive, no core change)

- **`HtmlViewer` `touchSelection?: boolean`**: a selection made with a finger reaches the host as a mouse selection does. A long press and its handles send no mouseup, so the bridge reads `selectionchange` after the Markdown viewer's 400 ms rest, only where the host asks and `(pointer: coarse)` matches. Absent: the viewer posts nothing and the bridge listens to nothing, so Plannotator's plan, review and annotate frames are unchanged.
- **`ViewerHandle.revealPin(options?: { clearBottom?: number })`**: for a panel floating over the frame instead of beside it. The pin moves only if it is out of the clear part of the frame, and scrollable ancestors take the move. Absent: the pin scrolls to the centre as before. A page cannot use this: the host posts it, and the bridge bounds it by the frame's height.
- **`utils/touchSelection`**: `TOUCH_PRIMARY_QUERY` and `TOUCH_SELECTION_SETTLE_MS`, shared by `useAnnotationHighlighter`. The bridge writes them out (it is vendored whole and imports nothing); `bridgeTouchSelection.test.tsx` fails if they drift.
- **A tap pins on WebKit's touch model.** WebKit (iOS, and Playwright's WebKit on Linux) turns a tap into a click only on an element that, or whose ancestor up to `<body>`, listens for clicks; the bridge's listeners sit on `document` and `window`, which do not count, so a tap on plain text while armed pinned nothing. While armed in pinpoint the bridge now puts a no-op click listener on `<body>` (and `-webkit-tap-highlight-color: transparent` on it, so no grey flash covers the page). Every HTML frame gets this, on every surface; nothing changes with a mouse. `tests/e2e/inbox-html-phone.spec.ts`'s WebKit pin tests fail without it on Linux (macOS WebKit clicks either way).

## `HtmlViewer` `frameScale`, `onContentWidth`, `onPageScrollUp`, `onPageTap` (unreleased; additive, opt-in, no core change)

For a host that shows the page at another width and scales it (the Plannotator Inbox on a phone: "Desktop size" lays the page out at 1280 px and scales it to the phone's width), with a control that fades over the page. A host that passes none of these sees no change: the viewer posts nothing new, and the bridge adds no listeners and posts no new messages.

- **`frameScale?: number`**: how much the host scales the viewer on screen (a CSS transform on an ancestor). The bridge measures in the page's own pixels, so the composer's anchor (`selection`, `selection-rect`), the Shift-yield pointer and `revealPin`'s `clearBottom` and `scrollClear` convert through it. Not a positive finite number, or absent: 1, and every number is exactly as before.
- **`onContentWidth?: (report: HtmlContentWidth) => void`**: `{ width, viewport }`, how wide the page lays out against the frame's own width, in page pixels; after the host asks, then whenever either number changes. A page much wider than its frame was made for a wider screen. `HtmlContentWidth` is exported from `components/html-viewer`.
- **`onPageScrollUp?: () => void`**: the person scrolled the page, or a scroller in it, back up by at least 16 screen px in one go (at most every 200 ms).
- **`onPageTap?: (clientY: number) => void`**: a press and a lift within 10 screen px and 600 ms, with where it landed as a `clientY` in the host window (through `frameScale`). The tap still reaches the page.
- All three callbacks are delivered in readOnly mode too. A live session (`src`) reports none of them.
- **Bridge protocol (additive, no version bump):** once the frame is ready and at least one callback is set, the viewer posts `plannotator-bridge-set-page-reports` `{ contentWidth, scrollUp, tap, scale }` (booleans for the callbacks set, `scale` the resolved `frameScale`). It posts again when the set of callbacks or the scale changes, and on every new page in the frame. Only then does the bridge add its `load`/`resize` listeners for the width and its passive capture `scroll`/`pointerdown`/`pointerup`/`pointercancel` listeners, and post the messages that were asked for: `plannotator-bridge-content-width` `{ width, viewport }`, `plannotator-bridge-page-scroll-up` and `plannotator-bridge-page-tap` `{ y }` (page pixels; the viewer converts). The bridge uses `scale` to measure a tap's movement and a scroll up in screen pixels: at 0.3 a finger's 5 px jiggle is 17 page px. An older bridge asset ignores the ask and posts none of these.
- Pinned by `components/html-viewer/bridgePageMotion.test.ts` (opt-in, screen-pixel limits at scale, live) and `HtmlViewer.frameScale.test.tsx` (no ask without callbacks; the ask and its re-post on a new scale; the conversions).

## `keepBlankLines` and `SoftLineBreaksContext` (ui 0.59.0; Inbox person text; additive, opt-in, no core change)

- **`parseMarkdownToBlocks(text, { keepBlankLines: true })`**: a paragraph that follows 2+ blank lines carries `Block.blankLinesBefore` (capped at 10), and `BlockRenderer` gives it a top margin of that many lines. Absent: nothing is set and no style is emitted, so plan, review and annotate blocks and DOM are unchanged.
- **`SoftLineBreaksContext`** (exported from `components/InlineMarkdown`; `RenderedMarkdown`'s `softLineBreaks` provides it): inside it a bare newline is a `<br>`. Together the two show text as typed (single breaks and blank lines), as Slack does. Workspaces can wrap a Viewer holding the person's own text in the provider and pass the option; a document or an agent's text should not.

## Reopening a comment draft (unreleased; additive)

Optional seams, so a host can put an unsaved comment back in its composer (the Inbox keeps a comment being written when its file closes, and opens it again when the file does). A host that uses none of them sees no change.

- `ViewerHandle.reopenComment?(annotation, onMissing?) => boolean`: the markdown `Viewer` re-marks the comment's words (or a diagram part, through `diagram/reopen.ts` and `useDiagramComments`' `openAt`, `DiagramComposer`'s `initialText`) and opens its composer with the words. `HtmlViewer` posts the new bridge message `plannotator-bridge-restore-draft { id, anchor?, text }`; the bridge pins the anchor again and its selection carries `restoreId`, or it answers `plannotator-bridge-restore-draft-missing { id }` and `onMissing` runs. Additive to the protocol: an older bridge asset ignores it, so `BRIDGE_PROTOCOL_VERSION` is unchanged.
- `CodeFileView` (in `CodeFilePopout.tsx`) `reopenComment?: { lineStart, lineEnd, text }` (a comment on lines, opened with its words) and `reopenEdit?: { id, text }` (a saved comment's edit box, with changed words).
- `AnnotationPanel`'s `reopenEdit?: { id, text }`: a saved comment's edit box, opened with changed words.
- `ViewerHandle.peekComment?() => Annotation | null`: the comment being written in the viewer's own composer (markdown: a text selection's; `HtmlViewer`: a pin's or a selection's), as the annotation its submit would add, with empty words. It only reads: nothing is added, closed or focused, so a host can call it while the viewer is being taken away (the Inbox reads it in its pane's unmount cleanup).
- `CodeFileView` `onComposerLines?: (lines: { lineStart, lineEnd, originalCode } | null) => void`: told the lines of the line comment being written as its composer opens, null as it closes.
- `peekComment` on the markdown `Viewer` also covers its global comment, a code block's comment and a diagram part's (with `diagramAnchor`), read through the new `DiagramViewer` `onComposerAnchor?(anchor | null)` and `DiagramBlock` / `MermaidBlock` / `GraphvizBlock` `onComposerAnchor?(blockId, 'inline' | 'popout', anchor | null)` (read only; absent: nothing changes).
- `HtmlViewer`: a `restore-draft` that gets no answer within 3 s (a cached older bridge asset ignores the message) runs the host's `onMissing` (not after the viewer unmounts: its waits are cleared then), and a late answer (a selection carrying that `restoreId`) is let go with `cancel-selection`. A selection with no `restoreId` opens as it always has.

## Delete on an answer-only document's words: `Viewer` `textDeletions`, `AnnotationToolbar` `showDelete` (unreleased; additive, opt-in, no core change)

- **`Viewer` `textDeletions?: boolean`**, with `textComments` (and `answerOnly`, not `readOnly`): the comment-only selection toolbar also offers Delete, in its usual place before Comment. Delete hands `onAddAnnotation` the same `DELETION` row plan review makes (the words selected as `originalText`, no `text`), drawn struck through. The label picker and the Alt+digit label keys stay off. Without `textComments` it does nothing. The Plannotator Inbox passes it on agent messages (approval `inbox-toolbar-delete`).
- **`AnnotationToolbar` `showDelete?: boolean`**: shows Delete on a `commentOnly` toolbar. Absent: Delete follows `commentOnly` as before.
- A host that passes neither sees no change.

## Comments on a question card's words: `Viewer` `questionTextComments` (unreleased; additive, opt-in, no core change)

- **`Viewer` `questionTextComments?: boolean`** (default `false`), with `textComments` (and `answerOnly`, not `readOnly`): `QuestionBlock` cards are no longer wrapped `annotation-exclude`, so their prompt, context and each choice's label and description take the comment-only toolbar, its composer and highlights like any other words. The card's chrome (eyebrow, tags, footer, Other, a picture choice's picture) stays excluded inside `QuestionBlock`, and a host's own `renderQuestionCard` card stays wrapped. A plain click or tap on a choice still picks it in one press; `QuestionBlock`'s existing click guard cancels the pick after a drag or while a selection shows. A comment is an ordinary `COMMENT` row from `onAddAnnotation`: it never answers the question.
- A host that does not pass it sees no change. The Plannotator Inbox passes it (approval `inbox-annotate-own-and-questions`).

## Selection toolbar on a touch screen: `touchSelectionToolbar` (unreleased; additive, opt-in, no core change)

- **`configurePlannotatorUI({ touchSelectionToolbar: true })`** (default false; `utils/touchToolbarPlacement`): where the main pointer is a finger (`(pointer: coarse)`, phones and tablets), `AnnotationToolbar` (Viewer, HtmlViewer, the plan diff view) is placed by the pure `placeTouchToolbar` from its measured size. A text selection's toolbar goes centered 30px below the whole selection (clear of the end selection handle and its touch area), because iOS Safari puts its Copy / Look Up menu above a selection and a page cannot turn that menu off. When the selection starts within 60px of the top of the visible screen, iOS has no room above and draws its menu below instead; the toolbar then leaves 52px more, so it sits under iOS's menu and both stay visible. The toolbar stays inside the visible viewport (the visual viewport, as `useViewportEnvironment` reads it) with 8px plus the safe-area insets on each side, flips above only when there is no room below (then 52px higher, over the band where iOS draws its menu, when there is room; else right above the selection), rests at the bottom edge for a selection taller than the screen, and is hidden (`visibility: hidden`) while its selection is scrolled out of sight. A hovered block's toolbar (`top-right`) keeps its place over the block, kept on screen. `closeOnScrollOut` reads the whole selection on this path, and the toolbar's keys are inert while it is hidden. Safe-area insets are read through a probe once per orientation. The toolbar then carries `data-pn-annotation-toolbar-touch` (`below`, `above`, `pinned` or `hidden`), an inline `max-width` (the visible width less margins and insets) and no centering transform; theme.css gives it `width: max-content`, 44px targets and 20px glyphs, and lets the row wrap only when the buttons cannot fit.
- **`AnnotationToolbar` `touchAnchorRect?: () => ToolbarRect | null`** (new, optional): the whole selection's rect when `element` is only its start. Read only by the touch placement. **`ToolbarState.getAnchorRect`** (new, optional) carries it: the Viewer passes the union of the pending highlight's marks (`unionToolbarRect`), HtmlViewer the frame's rect plus the bridge's selection rect (kept current on `selection-rect`). The anchor element itself is unchanged, so `CommentPopover` and desktop placement are untouched.
- With a mouse or trackpad nothing changes, and a host that does not opt in sees no change anywhere: no attribute, no inline style, no listener. Plannotator's plan review, annotate, code review and Inbox opt in.

## HtmlViewer: history and storage safe in the sandboxed frame (unreleased; behavior fix, no prop, no core change)

A page that called `history.replaceState` / `pushState` or read `localStorage` / `sessionStorage` while it built itself stopped there and stayed blank in the viewer's frame. The frame runs scripts without `allow-same-origin`, an opaque origin, where these calls throw. `SANDBOX_SHIM_SCRIPT` (`components/html-viewer/sandboxShim.ts`) makes them safe:
- A bare fragment or an empty URL applies to the page's own address.
- Any other URL the frame refuses keeps the address, takes only its fragment, and keeps the state object.
- A refused Storage becomes an in-memory one for that load. Nothing is kept anywhere.

What a host sees:
- **Not opt-in, and no new prop.** Every host's inline srcdoc gains a second inline `<script>`: the shim, ahead of the page's first script (at the start of `<head>`, or after the doctype when there is no `<head>`). This changes the "byte-for-byte unchanged" promise of the seam rules for the inline path's srcdoc only.
- **On the `bridgeScriptUrl` path no inline script is added.** A host there may forbid inline scripts. `bridge-script.asset.js` now carries the shim and runs it, so it takes effect at the end of `<head>`. On that path a page's body scripts are covered, but a head script that uses history or storage still throws. The README's description of the URL path (one classic `<script src>`, nothing of it running on the inline path) is still correct.
- **Never in live mode.** A proxied app runs on its own origin, and the bridge skips the shim there.
- **The sandbox and CSP are unchanged.**
- In a srcdoc frame, `pushState` now succeeds and adds entries to the host's session history, as a served page's frame already did.

## Page marks: `pageMarks` (unreleased; additive, opt-in, no core change)

Chromium checks a `:has()` whose subject is `html`, `body` or another ancestor of most of the page again on every DOM change under it. On a long Inbox thread (hundreds of highlighted code fences, about 440,000 elements) the 23 such rules in the window's sheets cost about 42 ms of style work per change; keyed on attributes, 0.3 to 0.4 ms. The Inbox's build rewrites them (`build/inbox-page-marks.ts`); these seams let ui's own parts hold the marks.

- **`configurePlannotatorUI({ pageMarks: true })`** (default false; `utils/pageMarks`): `PopoutDialog` holds `data-pn-popout` on `<body>` while its dialog is in the page (through its exit), the stand-in for theme.css's `body:has([data-popout="true"])`. Marks are set in the same commit as the part (a ref callback or a layout effect) and are counted, so two holders keep one mark until both are gone.
- theme.css and comments.css keep their `:has()` rules, so a host that does not opt in sees no change: no attribute, no new rule. A host that opts in must rewrite the selectors in its own build to get the saving.

## `TooltipArmed` context, and `decoding` only for a host's smaller copy (unreleased; additive, opt-in, no core change)

- **`TooltipArmed`** (`components/Tooltip.tsx`, a React context, default `true`): inside a provider with `false`, every `Tooltip` renders its trigger child alone, with no Base UI root behind it (a `forceOpen` tooltip still draws). The trigger is the same element with the same text and label, so nothing on screen changes; only the hover text is not there until the host arms it again. Plannotator's Inbox arms a long thread's messages near the view and leaves the rest unarmed (`packages/inbox/messageArming.tsx`): each Base UI tooltip root is 50 to 200 hooks, and 245 open messages held about 100 MB of JS heap in them (#2948). A host with no provider renders exactly as before.
- **`decoding="async"`** on a markdown image is now set only when the host's `resolveImage` returns a smaller copy (`width`): an image with no resolver, and one the host serves as it is, has no `decoding` attribute, as before #2948.

## Questions: option lines, a slot after the options, a trade-offs table; LiveSiteViewer (unreleased; opt-in seams)

From the Inbox's trade-offs and prototypes (approval `inbox-question-tradeoffs`). A host that passes none of these sees no change.

- **`Viewer`'s `questionOptionLines?: boolean`** (default off). On, the question cards read `Pros:`, `Cons:` and `Prototype:` lines under a `- [ ]` choice (core's `parseQuestionBlock(..., { optionLines: true })`) instead of keeping them in the choice's description. Off, every line stays text, as before.
- **`Viewer`'s `renderQuestionAfterChoices?(question, index)`** → `BlockRenderer` → `QuestionBlock`'s `renderAfterChoices`. A node it returns sits right under the options; the options and the node are wrapped in `[data-question-tray-host]`, the options in `[data-question-tray]`, for the host's own styling. No node, no wrapper.
- **The trade-offs table**, only when the parsed question carries `pros` or `cons` (so only with `questionOptionLines`): a closed "Trade-offs" line under Why (`[data-question-tradeoffs-toggle]`, `aria-expanded`) that opens a `role="table"` (`[data-question-tradeoffs]`), one row per option with Pros and Cons side by side, stacked below 600 px of card width.
- **`LiveSiteViewer`** (`components/html-viewer`, from #2258): `HtmlViewer` for a proxied running app. `HtmlViewer` gains `liveSandbox?` (the frame's sandbox for a live page) and the bridge script a `nested` mode (the editor is `parent.parent` when the app sits in a wrapper page). Not used by Plannotator's plan, review or annotate pages.

## `crossRepoRefsWithoutRepo`: `owner/repo#123` links where the caller names no repo (unreleased; additive, opt-in, no core change)

An `owner/repo#123` ref used to link only where `InlineMarkdown` had a `githubRepo`; without one it stayed plain text. A Plannotator Inbox thread whose project has no git origin (a folder that is not a repo) therefore showed `backnotprop/plannotator#2948` as plain text, though the ref names its own repo and agents are told to write it.

- **New `configurePlannotatorUI({ crossRepoRefsWithoutRepo })`**, type `boolean | { host: string }` (exported as `CrossRepoRefsWithoutRepo`), default false. With `true`, `InlineMarkdown` with no `githubRepo` links `owner/repo#123` to `https://github.com/owner/repo/issues/123` (GitHub redirects to the PR). With `{ host }`, it links on that host by `forgeRefLinks`' rule: `https://<host>/owner/repo/issues/123` on a GitHub host, `/-/issues/123` on a GitLab host, and no link (plain text) on a host `forgeRefLinks` cannot form a link for. The host decides that host itself; ui does not guess one.
- **It can change after start.** Call `configurePlannotatorUI` (or `setCrossRepoRefsWithoutRepo`) again: every mounted `InlineMarkdown` subscribes (`useSyncExternalStore`) and re-renders with the new value. Setting the same value again notifies nobody.
- **The ref rules are unchanged.** The ref is found by the same `matchCrossRepoRef` / `findCrossRepoRef` rules as before, so paths, versions, addresses, prose pairs, code spans and URLs stay plain.
- **Unchanged either way:** a caller that passes `githubRepo` (its `repoHost` decides), bare `#123` and `@user` (they still need `githubRepo`), and link labels.
- **A host that passes nothing sees no change**, apart from one subscription per mounted `InlineMarkdown`. The Plannotator Inbox passes `true` at start and then `{ host }` with the host most of its projects use (`packages/inbox/defaultRefHost.ts`). Workspaces needs it only where it renders agent text with `InlineMarkdown` and no repo. Its own native renderers are not affected.

## The comment card: its skill list shows, and its words drag it (ui 0.63.0; opt-in hosts only, no core change)

Only for a host that turned the card on (`configurePlannotatorUI({ commentCard })`); the popover every other host draws is the same, pixel for pixel.

- **The skill list was clipped away.** In the card, `SkillReferenceMenu` was a child of `.pn-cbox-field`, which scrolls (`overflow-y: auto`), so `/` and `$` drew the whole list where nothing shows. It is now a child of the card (`.pn-cbox`), on the side away from the words the comment is about (`prefer` below a card that sits under them, above one over them or docked), and flips when there is no room.
- **The quoted words are a drag handle** (`[data-comment-card-handle]`, `useDraggable`'s `dragHandleProps`), as the popover's header is. A dragged card stays where it was put (`data-dragged`) until other words are picked or it is opened to full, which docks it again. Not on a phone, where it is docked. A press on the handle keeps the caret in the field and starts no selection of the page (which closed the card as a draft).
- **`useDraggable(ref, { keepInside?: boolean })`**: with `keepInside`, the whole element stays inside the window. Absent: at least 50 px stays on screen, as before. The card passes it; the popover does not.

Pinned by `components/CommentPopover.card.test.tsx` ("/" lists the skills, and its words drag it).

## `ImageLightbox` `at`: which of two images with the same URL opens (unreleased; additive, opt-in, no core change)

`ImageLightbox` with `images` opened on the first image whose `src` is `src`. When two entries share a URL (the Plannotator Inbox's decision mode shows one picture for two choices, each named for its choice), the second could never open as itself.

- **New prop `at?: number`**: the place in `images` to open on. It is used only when `images[at].src === src`; otherwise the first match opens, as before.
- **A host that passes nothing sees no change.** The Plannotator Inbox's decision mode passes the place of the tile zoomed.

## `MermaidBlock` / `GraphvizBlock` `sourceOnError` (unreleased; additive, opt-in, no core change)

- **`sourceOnError?: boolean`** on `DiagramBlockProps`. With it, a diagram whose source does not render shows the source as the plain fence (`DiagramInlineSource`), not the red error panel: for a diagram the person did not write, such as the Inbox's guide overview. A renderer that could not load (`runtimeUnavailable`) still shows the panel and its Retry. Absent: unchanged.

Pinned by `components/DiagramBlock.lazyRetry.test.tsx` ("Mermaid sourceOnError").

## A failed Mermaid render stays inside its block (unreleased; every host, no opt-in, no core change)

- **Nothing is left on `document.body`.** Mermaid renders into a temporary `#d{id}` node on the body and, on a parse failure or a draw error, drew its "Syntax error in text" graphic there and threw without removing it, so every failed render left one at the bottom of the page (one more per re-render). `MERMAID_CONFIG` now carries `suppressErrorRendering: true` (an added key; every other value unchanged) and the render slot removes `#d{id}` / `#i{id}` after any failed render, so a host with its own `initialize` is covered too.
- **A diagram-type chunk that does not load** (Mermaid 12 loads sequence, flowchart, ELK and the rest each on first use) is re-attempted once, then the block shows the source under `LazyLoadNotice` ("Couldn't load this view. Reload"), not the red panel. Not a Retry: WebKit keeps a failed module fetch that a modulepreload link started for the page, so only a reload fetches it again. `DiagramRenderError` gains an optional `chunkFailed`.

Pinned by `components/DiagramBlock.lazyRetry.test.tsx` ("Mermaid diagram-type chunk", "Mermaid failure leaves nothing outside the block") and `tests/e2e/inbox-mermaid-failure-webkit.spec.ts`.

## `useSkillReferenceAutocomplete` `commands` / `onCommand` (ui 0.63.0; additive, opt-in, no core change)

- **`commands?: readonly SkillCatalogEntry[]`** and **`onCommand?: (command, text) => void`**. A host's own rows in the `/` list that are not skills (the Inbox's `/side`). They are listed after the catalog's leading `plannotator` rows; a catalog skill with the same name wins; `$` never lists them; the list opens for them even with an empty catalog. Picking one inserts nothing: the typed trigger leaves the text through `setText`, focus is left to the host, and `onCommand` gets the row and the text that is left. A command is never painted (`referenceTokens`) or counted (`humanOnlyReferences`), and never reaches an export. Absent: unchanged.

Pinned by the Inbox's `packages/inbox/ask/sideCommand.test.tsx`.

## Host-served rows as a group in the skill list (ui 0.63.0; additive, opt-in, no core change)

- **`hostRowsFirst?: boolean`** on `useSkillReferenceAutocomplete`: rows with root `plannotator` stay together at the top of the list whatever was typed; within each group the filter's order stands. Absent: the filter's order alone.
- **`groupHostRows?: boolean`** on `SkillReferenceMenu`: those rows' icon is drawn in `text-primary`, they carry `data-skill-item-host="true"`, and one hairline (`data-skill-menu-divider`, `aria-hidden`, no role) sits between the last of them and the first other row, only when both kinds are listed. The options, their ids and their order do not change. The active row is now scrolled into view by its id (it was by child position), which is the same row with the prop absent. Absent: every row alike, as before.
- **`rowIcon?: (item) => ReactNode`** on `SkillReferenceMenu`: a host's own glyph for a row in place of the cube (the Inbox's built-ins); null or undefined keeps the cube. Absent: the cube on every row.

Pinned by the Inbox's `packages/inbox/ask/sideCommand.test.tsx`.

## The composer's cost per key, guards run for their own keys, and lists that open on typing only (additive; the list rule opt-in; one optional core argument)

- **`ComposerTokenTextarea`** (every host, no opt-in): the textareas pass `defaultValue=""` beside `value`, so React 19 no longer writes the words into the textarea's text child on every key (a whole-text DOM write and a mutation per key, which in Chrome also ended the browser's undo step: ⌘Z took back one character). Words the field mounts with are dropped from the text child at mount, before any typing. React's dev build warns once about a textarea with both props; production says nothing. With typing grouped, an `execCommand('insertText')` would join the typing run around it, so **`endTypingRun(field)`** (new in `utils/pasteInsert`) ends the run; `insertPastedText` calls it before and after its insertion, which stays its own ⌘Z step as before. A host that inserts words with `execCommand` into one of these fields should do the same. The mirror's scroll and gutter sync after a value change runs in the next animation frame (before that frame paints), not in the key's task; scroll events and the ResizeObserver still sync at once.
- **`findSkillReferenceTokens`**: the `/`-prose check walks back from the trigger instead of matching a regex over all the text before it (same results; a pass over the text per `/name` before). **`uniqueSkillReferences(tokens)`**: `extractSkillReferences` from tokens already found. `useSkillReferenceAutocomplete` scans the text once a change (it scanned twice).
- **`quietOnDelete?: boolean`** on `useSkillReferenceAutocomplete` and `useMentionAutocomplete`, with **`onEdit(inputType)`** on their results (call it from the textarea's onChange in place of `onSelect`): a list opens when the person types, never because a deletion brought the caret into a `/name`, `$name` or `@name`; the list of a name being typed (open, or shut for a moment by a typo) stays through a Backspace. Absent: a deletion opens a list as a caret move does, as before. The Inbox's composers turn it on; CommentPopover does not.
- **`useShortcutScope`** (every host, no opt-in): looking for sequences to start (`G I`), a key runs a handler's `when` only if one of its sequence bindings starts with that key; it ran every handler's `when` on every key. What fires is unchanged: a guard that says no still holds back its key and its sequence. A guard may read the whole page, so a scope with many handlers made every key typed anywhere cost that many page reads.
- **`foldSnippet(message, messages, words?)`** (core; optional third argument, default `firstWords`): a host that draws many folded lines on every render can pass a `firstWords` that keeps its answers. The Inbox passes `keptFirstWords`. Unreleased: an optional fourth, `comments(replyId)` (core's `sentCommentWords(records, replyId)`), the words a comments-only reply shows; without it such a reply reads "Sent comments". `replyWords` now stops at the Send's own feedback sections (`inboxBeforeSendSections`, moved to `./inbox-folding`, still exported from `./inbox-last-sent`); `inboxRowPreview` takes an optional `comments`.

Pinned by `components/ComposerTokenTextarea.perKey.test.tsx`, `utils/skillReferences.test.ts` ("the prose check finds what the whole-text regex found"), `shortcuts/runtime.guardCalls.test.tsx` and the Inbox's `packages/inbox/pickerOpensOnTyping.test.tsx`.

## `useAnnotationHighlighter`: selection fixes (ui 0.63.0; every host, no opt-in, no core change)

Fixes in the hook's release guard, for `Viewer` and every other host of the hook, on web-highlighter 0.8.2. A selection that worked keeps the same highlight, quote and stored positions.

- **An end in skipped chrome.** A selection whose end is inside, or right at, an element the highlighter skips (`button`, `.katex`, `.math-annotatable`, `.annotation-toolbar`, `.annotation-exclude`: a button in the text, a code block's Copy button, a formula, an alert's hidden type word) used to be painted from its start to the end of the document. Its end now moves back to the last paintable text before that element, in the release guard, the touch bridge (`takeSelection` too) and `highlightRange`. The quote loses the half-selected chrome. A formula the drag ended on is not part of the highlight; drag past it to include it.
- **Words from outside the document.** A drag that starts in a panel after the document and ends in the document used to be painted from the release point to the end of the document, with the panel's words at the end of its quote. A selection that reaches outside the container and carries text from there now makes no highlight. One that reaches outside without such text (a triple-click on the last block ends at offset 0 of the next element) is unchanged.

- **A drag let go outside the document.** A press on the main button inside the hook's container is followed to its release anywhere on the page (a `mouseup` on `document`, which browsers also send for a release outside the window; or the first `mousemove` with no button down, for a release over a frame). Released outside the container, the selection used to stay on screen with no highlight, toolbar or composer, because web-highlighter hears a release on its root only. It now becomes the same highlight as a release inside: same checks and snaps, same `CREATE` event, same quote and stored positions, and the selection is removed. **What is committed is never more than was selected inside the container.** With the pointer over something else (a panel after the document or before it, off the side of the window) the browser runs its selection on to the end or the start of the document and into that other thing; that selection is never committed (an earlier version of this fix pulled its end back to the document's last text, and so highlighted, or in redline deleted, the rest of the document). The hook remembers each selection that lies wholly inside the container during the press and commits the browser's selection only while it too lies wholly inside and has not grown many times over in one step (four times plus 2,000 characters); otherwise the last one remembered; with none, nothing, and the selection is left alone. Off to the SIDE of the container's box (a release left or right of it) even a selection wholly inside is not trusted, because with nothing selectable beside the document the runaway selection ends on the document's own first or last words: there the highlight is what was selected while the pointer was still over the container, stretched at most 400 characters to the caret at the edge of the line the pointer is level with (`caretPositionFromPoint` / `caretRangeFromPoint`, just inside the box), and in redline mode not stretched at all. A host that relied on "released outside makes nothing" (for example to leave a plain selection for Copy) now gets its toolbar, composer or, in redline mode, the deletion at that release. Unchanged: a release inside (one highlight), a drag that starts outside the container, a selection wholly inside `.annotation-exclude`, a blank or unserializable selection (left on screen), touch, pinpoint clicks, Vim, a disabled hook, and a touch-primary host that composes. No option; no library change.

- **A drag the browser leaves as a caret.** After a press at some fractional x positions (a trackpad, a Retina screen) Chromium moves a caret with the pointer and selects nothing, on a script-free page too, so the release made no highlight. During a single plain press on the document's text (`utils/caretAtPoint`), once the pointer has gone 4px and the selection has stayed collapsed for two moves in a row with the pointer over other text, the hook sets the selection from the press to the pointer and cancels the `mousemove`; the release commits as always. A drag the browser is selecting is not touched. A click, a small wobble, a double or triple click, a Shift / Alt / Cmd press, and a press on a link, button, form control, image or scrollbar are left alone.

- **A click with a wobble is not a drag.** A single plain press whose pointer never goes 4px from where it started, and whose release finds one or two characters selected, is a click: the selection is collapsed before the library reads it, so nothing is made. It used to make a one-letter highlight (about 1 in 10 plain clicks in the real viewer, most with no toolbar). A drag of 4px or more across one letter, a double or triple click, Shift+click and any longer selection are untouched.

- **`AnnotationToolbar` `closeOnScrollOut` judges the whole selection.** It closed (and its host then removed the pending highlight) when the selection's first piece (`element`) was out of sight, so a long drag that scrolled the page lost its highlight as it was made. With `touchAnchorRect` (the whole selection's box, which `Viewer` passes), it now closes only when that whole box is above or below the window, on every screen and not only touch. In `center-above` the toolbar's top is held at 8px or more, so it stays on screen while any of the selection does: at the top of the window when the first words are above it (it can then cover the top line). A host that passes no `touchAnchorRect` closes by `element`, as before. `top-right` placement is unchanged.

Pinned by `hooks/useAnnotationHighlighter.selectionEdges.test.tsx`, `hooks/useAnnotationHighlighter.releaseOutside.test.tsx`, `hooks/useAnnotationHighlighter.caretDrag.test.tsx` and `hooks/useAnnotationHighlighter.wobbleClick.test.tsx`. The toolbar: `components/AnnotationToolbar.scrollOut.test.tsx`.

## Click a word: one click on a word highlights it, in Select (ui 0.63.0; DEFAULT ON for every `Viewer`, two off switches, no core change)

- **What changes for a host that does nothing.** In a `Viewer` whose input method is Select (`inputMethod="drag"`, the default) and that can annotate, one click of the main button on a word selects that word at once and, 300 ms later, makes the same pending highlight a drag over the word makes: the toolbar in selection mode, the composer in comment mode, the label picker in quick label mode. Before, a click on text made nothing.
- **Off switches.** `configurePlannotatorUI({ clickAWord: false })` for every Viewer (`utils/clickAWordPolicy`: `setClickAWord` / `resetClickAWord` / `getClickAWord`), and the `Viewer` prop `clickAWord?: boolean`, which wins over the global value. Both are read when the Viewer mounts. A host can ship with the global off and turn it on later.
- **Where a click makes nothing**: redline mode (a drag still deletes); Pinpoint (its own click is unchanged); `readOnly`, or `answerOnly` without `textComments`; a plan diff; Vim focus; touch; a click with a modifier key or another mouse button; a click on a link, a button or `[role="button"]` chip, a form control or label, an image, svg, a formula, a question card, `.annotation-exclude`, `[data-pinpoint-ignore]` or an existing highlight (which opens as before); a click on a space, punctuation or a margin; a click that closes an open toolbar, composer or picker or clears a selection.
- **Double click (a word), triple click (a paragraph) and drags are the browser's own**, unchanged: the 300 ms wait (`CLICK_WORD_WAIT_MS`) is there so a second click cancels the pending word, and a scroll during the wait restarts it.
- **A document that changes during the wait** (a host that remounts its body, a live edit): the pending word is dropped on unmount, and at the end of the wait it is highlighted only if its text nodes are still connected and still hold the same word.
- **It can annotate with `annotationHeader` absent**: the header is drawn or not, selection comments work either way, and so does this click. The `clickAWord` prop is the per-Viewer off switch.
- **How**: `hooks/useClickWord` beside `usePinpoint` in the Viewer, committing through `highlightRange`; `utils/wordAtPoint` finds the word (`Intl.Segmenter`, with a letters fallback); words joined by single hyphens or apostrophes are one word ("Dead-lettered", "user's"), and a dot, colon, slash or spaced dash ends one. Direct hosts of `useAnnotationHighlighter` (code review's PR description, markdown preview and PR artifacts) do not get it.
- **`InputMethod` is unchanged** (`'drag' | 'pinpoint'`). A stored `word` (a third method that existed only on a branch) reads as `drag`.
- Known: a triple click while the page scrolls under the pointer takes the block then under it (the browser's own triple click). A press on a list marker or other unselectable text starts no selection.

Pinned by `components/Viewer.clickAWord.test.tsx`, `hooks/useClickWord.test.tsx`, `utils/wordAtPoint.test.ts` and `utils/inputMethod.test.ts`.

## Questions: the Other field takes several lines (unreleased; every host, no opt-in; needs the core with the quoted Other)

- **What changes for a host that does nothing.** `QuestionBlock`'s Other field is a `<textarea rows={1}>` instead of `<input type="text">`, same classes, same aria-label ("Other answer to question N"), plus `data-question-other`. Empty or holding one line it is the old field's height and the "+" mark sits where it sat. It grows a line at a time (typed, wrapped or pasted lines) up to `max-h-48`, then scrolls inside; a read-only card shows it whole. Enter and Shift+Enter make a new line (the textarea's own keys, as in the note and the free-text field); the card cancels no key, so a host's own ⌘/Ctrl+Enter still hears it.
- **A host with its own CSS or tests on the field**: a selector `input[type="text"]` or `input[aria-label^="Other answer"]` no longer matches it; use `textarea[aria-label^="Other answer"]` or `[data-question-other]`. A test that takes a card's first `textarea` as the note now gets the Other field on a choice question. Plannotator's Inbox sizes it on a phone with `textarea[data-question-other]` (40 px for one line).
- **The answer's text.** `QuestionAnswer.other` may hold line breaks (it always could from decision mode's textarea). core's `formatQuestionAnswerLines` (and so `formatQuestionAnswersSection` and ui's `exportAnnotations`) now quotes a multi-line Other under `Answer: Other:` as `> line` lines, indented two spaces under its `- Other:` bullet when there are several picks, the way a multi-line note is quoted. A one-line Other prints byte for byte as before. `formatQuestionAnswerText` (`Annotation.text`) and the panel row stay one line.

Pinned by `components/blocks/QuestionBlock.test.tsx` ("an Other answer of several lines") and core's `question-block.test.ts`.

## `useAnnotationHighlighter`: a finger's selection is highlighted once it is finished, and stays selected (unreleased; touch-primary hosts only, no opt-in, no core change)

A bug fix for every host of the hook whose main pointer is a finger (`(pointer: coarse)`) and that does not compose (`onHostDraft` absent). Mouse and trackpad screens (`pointer: fine`) never run this code; a touch-primary host that composes is unchanged.

- **What was wrong.** The touch bridge painted the selection 400 ms after its last `selectionchange`, with the finger still dragging. The marks it wrapped around the words took the live selection away under the finger (on iOS the handles and the magnifier went and the drag stopped selecting), and a later highlight replacing the first moved the selection's ends onto other words, so a wrong highlight followed.
- **When it paints now** (`utils/touchSelection`: `touchHighlightDueAt`, `TOUCH_HIGHLIGHT_REST_MS` 800, `TOUCH_HIGHLIGHT_LIFT_MS` 150, `TOUCH_FINGER_STALE_MS` 2000). Never while a finger is known to be on the screen (passive capture listeners on `document` for touch and pointer events while the hook is mounted). After a lift (`touchend` / `pointerup` leaving no finger), 150 ms after the selection's last change. A selection that changed with no lift seen (no touch event at all, or a `touchcancel`) waits until it has not changed for 800 ms. A finger whose end never comes (iOS 27 drops the rest of a touch that starts on a selection handle) stops counting 2 s after its last touch event.
- **The selection is kept.** The selection is read as character offsets from the container before the paint and put back over the same words after it (`utils/selectionTextOffsets`), direction kept, also when the paint replaces the previous pending highlight. While the selection put back is unchanged nothing is painted again; a handle dragged later makes ONE new pending highlight once that drag is finished, replacing the old one. Before, the selection was gone (or moved) after the paint.
- **The library's own release on a touch screen.** On a phone user agent web-highlighter commits at `touchend` and removes the selection; on a touch-primary screen that release is now left to the bridge (the library sits that one release out), and a `mouseup` whose selection is the one the bridge already highlighted is not painted a second time.
- **Toolbar.** `ToolbarState.touchSide?: 'above'` (set when the end of the selection was the one moving) → `AnnotationToolbar` `touchSide` → `placeTouchToolbar` `prefer: 'above'`: with the touch toolbar on (`touchSelectionToolbar`), it goes above the selection, over the band where iOS draws its edit menu, when the menu and the toolbar both fit there; otherwise below, as before. A host without `touchSelectionToolbar` (Workspaces) places the toolbar as before. All three are additive and optional.
- **For a touch-primary host that does nothing**: the highlight comes later (when the finger lifts, or after 800 ms of rest instead of 400 ms) and the selection stays on screen over it. The HTML viewer's bridge (`bridge-script.ts`) changes nothing on the page and keeps its 400 ms (`TOUCH_SELECTION_SETTLE_MS`).

Pinned by `hooks/useAnnotationHighlighter.touchRest.test.tsx` and `utils/touchToolbarPlacement.test.ts`; in WebKit at iPad and iPhone sizes by `tests/e2e/inbox-touch-highlight-webkit.spec.ts`.

## `InlineImageTagsContext`: an `<img>` tag inside a line renders as a picture (unreleased; additive, opt-in, no core change)

An `<img>` tag inside a table cell or a sentence is not an HTML block, so `InlineMarkdown` printed it as text. GitHub writes every resized screenshot that way, and PR authors put before/after pairs in tables.

- **New context `InlineImageTagsContext`** (`components/ImageResolverContext`, default `false`). With it `true` and an image resolver, an inline `<img>` goes through the resolver as `![alt](src)` does: `src` resolved, `unavailable` is the quiet chip. Only `src`, `alt`, `width` and `height` (whole numbers) are read; nothing else of the tag reaches the page.
- **A host that provides nothing sees no change.** The Plannotator Inbox turns it on for a PR's text.

## `ImageRetryContext`: a picture that failed is tried again (unreleased; additive, opt-in, no core change)

A document may name a picture before it exists (an agent writes the file after its message). A markdown image or an inline `<img>` drawn through a resolver kept its placeholder for good once it failed, while its URL stayed the same.

- **New context `ImageRetryContext`** (`components/ImageResolverContext`, `{ key, retries(src), line? }`, default `null`). When `key` changes, each failed picture whose resolved URL `retries` accepts is loaded again with an off-page `Image`; the placeholder stays until it loads, then the same `<img>` element (it never leaves the document) loads it again under the URL plus a `#retry-<n>` fragment, which is not sent: WebKit does not load again a URL that failed for that element when it is set again. A picture that fails again keeps its placeholder until the next key. The off-page loads run at most four at a time in a window (`components/imageRetryProbe.ts`), the rest queued, so a new key over many failed pictures never crowds out the page's own requests.
- **`line`** (optional icon): a failed picture `retries` accepts is then drawn as a line, the icon, its name and a "Try again" button (`data-image-unavailable="line"`), from the first frame when it already failed in this window. One that fails while it has a height keeps that height (`"held"`) until the document is drawn again. Without it the placeholder is as before.
- **A host that provides nothing sees no change.** The Plannotator Inbox provides it per message body (`packages/inbox/parts/MessageBody/PictureRetry.tsx`). Raw-HTML blocks, question cards' pictures and sounds and videos do not read it.

## `mediaBack`: a film that failed loads again once its server is back (unreleased; additive, opt-in, no core change)

- **`configurePlannotatorUI({ mediaBack: (src, again) => stop })`** (`utils/mediaBack`): the host calls `again` each time the server that `src` is on can be reached again. A film in the media viewer (`FilmStage`) and a `VideoPlayer` with **`again`** that had failed then load again once (`utils/useFilmAgain`), at their moment and speed, paused.
- **A host that provides nothing sees no change**: what failed stays failed. The Plannotator Inbox calls it as a linked computer comes back (`packages/inbox/data/machineBack.ts`).

## `RenderedMarkdown` `renderParagraph` and fullscreen in HTML frames (unreleased; one opt-in prop, fullscreen for every host)

- **`RenderedMarkdown` `renderParagraph?: (block: Block, fallback: React.ReactNode) => React.ReactNode`**: called for each paragraph block, with the standard rendering as `fallback`. Return `fallback` to keep it. Absent: paragraphs render as before, with the same keys and DOM. Plannotator passes it only for a github.com PR description, where a paragraph that is only a bare `github.com/user-attachments` URL becomes a video player once the attachment proxy answers `video/*`.
- **`HtmlViewer` and the fenced HTML embed frame now set `allowFullScreen` (no seam).** A video inside a rendered document or embed can enter fullscreen from its own control, which needs a user gesture. The sandbox tokens are unchanged. Every host gets this, Workspaces included.
- Pinned by `review-editor/components/PRDescriptionVideo.test.tsx` (the prop), `components/html-embed/HtmlEmbedBlock.test.tsx` and `components/html-viewer/HtmlViewer.sandbox.test.tsx` (`allowfullscreen`).

## Comment card: files, a host tool slot and a host-kept draft (unreleased; additive, opt-in, no core change)

- **`UploadTransport.files?: boolean`** (`utils/upload`). Under a `CommentUploadContext` whose transport says `files: true`, the comment box's attachments button takes any file: a picture still opens `ImageAnnotator`; any other file uploads at once and is added as `ImageAttachment` with the new optional **`kind: 'file'`**. `ImageThumbnail` takes **`file?: boolean`** and draws a file tile instead of loading the path; `AnnotationPanel` and `CodeFilePopout` pass it. Exports print such entries under `**Attached files:**` (`utils/attachedLines`), pictures under `**Attached images:**` as before.
- **`CommentCardToolsContext`** (`components/CommentCardTools`): a component the comment card draws in its tool row, given `{ textareaRef, phone, onBusyChange }`; Comment waits while it reports busy. The Plannotator Inbox puts its dictation mic there.
- **`CommentDraftHostContext`** (`components/CommentDraftHost`, hook `hooks/useHostCommentDraft`): for a global comment with a `draftKey`, the box reads the host's draft on open (filling an empty box, else offering it), writes changes after 400 ms of quiet, and clears it on Comment, Discard, Ask AI and a spending extra action. A write the host answers with `{ conflict }` shows "This comment changed in another window" with Use that one / Keep mine (`data-comment-draft-conflict`); Keep mine writes with `force`.
- **A host that provides none of these sees no change.**

Pinned by `components/CommentPopover.hostDraft.test.tsx`.

## Questions: `acceptBehavior`, a gentler Accept recommended (unreleased; additive, opt-in, no core change)

- **A host that does nothing sees no change.** `QuestionBlock` takes an optional `acceptBehavior` (`Viewer` / `BlockRenderer` `questionAcceptBehavior`, type `QuestionAcceptBehavior`), each part off when absent:
  - `asideWhileTyping`: Accept recommended is not drawn while a text field of the card has focus (the note, the Other field, a text question's answer); it is back once focus leaves the card's fields. A choice's radio or checkbox is not a field. The rule for when the button exists is unchanged.
  - `keepOther`: on a pick-any question, a tap keeps the words typed under Other in the answer, beside the recommended ticks, and the button is then offered until the ticks alone are the recommended ones (PR #1913's rule, read on the ticks). Pick one and text questions never offer the button once Other or the answer holds words, so nothing changes there.
  - `onAccepted(undo, { key, answer })`: called after a tap, with the question's key and the answer the tap set (so the host can tell when it is no longer current; `sameAnswerParts` is exported for that). `undo` puts back the answer from before it (picks, ticks, Other words, Skip; the note as it is now) and does nothing once the answer has changed since the tap. The card draws no Undo itself: the host shows it (the Plannotator Inbox: an Undo at the end of the card's status line).
- Pinned by `components/blocks/QuestionBlock.acceptBehavior.test.tsx`.

## Agents tab: one launch pad, runs with findings by severity (unreleased; `AgentsTab` props changed, core gains `model-fallbacks`)

- `AgentsTab` draws two launch rows (Guided Review and Review agent, each with Start) that launch with the saved picks in one click; options fold out in place (`hooks/useLaunchFolds`, key `plannotator.launchpad`). The launch logic is `hooks/useLaunchConfig` (one place for both kinds; the old mode menu is gone).
- New optional props: `scope` (one line above the rows), `guides` (a render function for a host's saved-guides list), `onOpenFinding` (a finished run's click goes to its most severe finding). `externalAnnotations` is typed `FindingLike[]` (id, source, severity, text, filePath, lineStart).
- Runs: `components/agents/JobRow` with Cancel and Run again; counts from `components/agents/jobFindings`.
- `useAgentSettings` returns `savedModels` (the raw saved picks). `@plannotator/core/model-catalog` gains `modelFallbackNotice` and re-exports `MODEL_FALLBACKS_CHECKED`; the hand lists live in `@plannotator/core/model-fallbacks`.

## `HtmlViewer`: a served page's own query, forms and hash (unreleased; additive, opt-in; core's embed bootstrap changes)

For a host that serves the frame (`frameUrl`). Plannotator's own hosts pass none of it, so their render is unchanged. The Inbox passes both, so an agent's prototype can be clicked through as in a tab (its `?variant=2` switcher, a search form, hash routes).

- **`onOpenLink(href, frame?)`**: a second argument, `frame: HtmlViewerFrame` (exported), whose `reload(search, hash?)` loads the page's own served document again with that query and fragment, in place (`contentWindow.location.replace`: no history entry). Only the query and fragment change (exported `servedFrameReloadUrl`: the served path on its own origin, or null). False and nothing happens in srcdoc mode, before the frame has a URL, or for anything that is not `""`/`?…` and `""`/`#…`. A host that reads only `href` is unchanged.
- **`pageNavigation?: boolean`**: in Interact, for a person's click, a form's submit button fires `submit` (the sandbox has no `allow-forms`, so the browser fires none; the page's handlers run and may cancel it) and a GET form is reported through `onOpenLink` as `<action>?<fields>`; nothing is ever submitted. An in-page `#` link also sets the page's own hash (`replaceState`) and fires `hashchange`, besides scrolling. Never in Annotate or live mode. The sandbox and the page's policy are unchanged.
- **`frameStart?: string`**: the query and fragment a served page first loads with (`"?variant=2"`, `"#step-2"`, both), as a tab opened at `page.html?variant=2` would; a new value loads the page again. Only the served URL's query and fragment change (exported `servedFrameStartUrl`); anything else is ignored, and srcdoc mode ignores it. The Inbox passes it for a `Prototype: mock.html?variant=2` line and a message link `[…](mock.html?variant=2)`.
- **Sandbox shim**: `history.replaceState` / `pushState` with a bare query (`'?variant=2'`) is applied to the page's own address (a served page keeps its path and takes the query; before, it took the folder's address from `<base>`). A srcdoc page refuses a query, so there only its fragment is kept, as for any refused URL. Every host that runs the shim gets this.
- **Bridge message `plannotator-bridge-set-page-navigation`** (`{ active }`), posted on ready while the prop is set. Additive: an older bridge asset ignores it. The bridge has a second `link-click` sender (the form), registered only outside live mode.
- **core `EMBED_BOOTSTRAP`** (`html` fences in an Inbox message): a person's click on a link that is only a query, or a GET form with no address of its own, loads the embed's own document again with that query (`location.replace`, the theme's `#pn=` fragment kept). `form-action 'none'` still refuses real submissions.

## `HtmlViewer`: link clicks on the link guard's port; no network for a marked page (unreleased; `BRIDGE_PROTOCOL_VERSION` 2)

- **Links travel on the link guard's `MessagePort`.** A link guard (`linkGuard.ts`) is injected as the first script of the frame's document on the inline path: right after a leading doctype, or at the very start (`documentStart` in `srcdoc.ts`, which reads only a BOM, whitespace, comments ended as the HTML tokenizer ends them and `<?...>` prologs, and fails closed to the start), never where a scan of the page says `<head>` is, so nothing the page contains can come before it. It posts the parent one `plannotator-bridge-link-offer` with this load's key and one end of a `MessageChannel`. `useHtmlAnnotation` takes exactly one offer per load the host started, only with the armed key (`armLinkOffer`, internal, called by `HtmlViewer` for every new srcdoc, served address and `frame.reload`), and refuses every other offer; the host never posts a port to the frame, and a forged `ready` gets nothing. The key is new per load: written into the srcdoc's guard script, or carried in a served frame's address as `__pnk` (the guard removes it with `replaceState` before the page's scripts run, so `location.search` is the page's own). The guard sends `link-click` (a link, or a `pageNavigation` GET form's address) only while a person's click is being dispatched, for the `href` the clicked link has at that moment (a form: a click on a button or input, a query address with no fragment). During that click the page's own script controls the address: it can rewrite the link or wrap the clicked element in one, so any real click can send any non-`javascript:` address, and the host's scheme and origin checks decide what it opens (below); the bridge hands clicks to `window.__plannotatorLinkGuard.follow`, which the page cannot replace. A `link-click` posted on the window, the page's own call and a script's `a.click()` are ignored. `onOpenLink(href, frame?)` and `frame.reload` are unchanged. **Hosts on `bridgeScriptUrl`**: the bridge tag carries `data-plannotator-link-key`, and the asset runs the guard at the end of `<head>`; a script the page puts earlier in `<head>` runs first there and can take the guard's place (send links with no click). The inline path has no such limit. A served frame gets a new key on every serve, on any scheme (an address that cannot carry one, not a URL, arms no key). New exports from `components/html-viewer` for hosts that build the document themselves: `newLinkKey`, `injectLinkGuard`, `withLinkKey`, `LINK_OFFER_MESSAGE`, `LINK_CLICK_MESSAGE`.

### What a host must change for bridge protocol 2

Bridge protocol 2 takes a person's link clicks off the window. The bridge no longer posts `plannotator-bridge-link-click` on the window, and the viewer no longer takes one from there.

**A host that renders `HtmlViewer`** (inline bridge or `bridgeScriptUrl`) changes no code. `onOpenLink(href, frame?)` fires as before. On `bridgeScriptUrl`, serve the `bridge-script.asset.js` of the same package version: an older asset reports version 1, the banner shows, and its links are not followed.

**A host that builds the frame's document itself** puts `BRIDGE_SCRIPT` or the asset into its own srcdoc or served page and listens for the bridge's messages. It does these steps for every load it starts:

1. **Mint a key** for every load it starts: every new srcdoc, every new `src`, every reload. Use `const key = newLinkKey()`, which gives 16 random bytes as 32 lowercase hex characters.
2. **Put the link guard first.** Make `html = injectLinkGuard(html, key)` the last step of building the document. The guard goes right after a leading doctype, or at the very start, so no byte of the page comes before it.
   - For a served frame, also put the key in the address: `src = withLinkKey(url, key, location.href)`. This adds `__pnk=<key>` to the address.
   - The guard reads that key in preference to the inline one, and removes it with `replaceState` before the page's scripts run.
3. **Arm the load before the frame can post.** Keep `key` as the expected key, mark the load "not taken", and close the previous load's port.
4. **Accept exactly one offer per load.** The guard creates a `MessageChannel` and posts `{ type: LINK_OFFER_MESSAGE, key }` to the parent, transferring one port. In the host's window `message` listener:
   - Take the offer only when all of these hold: `event.source === iframe.contentWindow`, the type is the offer, the load is not taken, `event.data.key === expected`, and `event.ports[0]` exists. Then mark the load taken and listen on the port.
   - Otherwise close `event.ports[0]` and ignore the message.
   - A wrong key does not use up the load. A second offer, even with the right key, is refused.
5. **Take links from that port only.** Each link arrives as `{ type: LINK_CLICK_MESSAGE, href }`, the raw href, at most 2048 characters.
   - Treat it as untrusted: refuse control characters, resolve it, and check its scheme and origin.
   - Never post a port to the frame. Ignore a window `link-click`.

**A host that loads the bridge as an external script** cannot use step 2's inline guard, for example because its CSP blocks inline scripts. Such a host builds its own document with `bridge-script.asset.js`, which is the same code as `BRIDGE_SCRIPT`. It puts the load's key on the bridge's own tag:

```ts
const key = newLinkKey(); // step 1; arm it before the frame loads (step 3)
const tag = `<script src="${bridgeAssetUrl}" data-plannotator-link-key="${key}"></script>`;
iframe.srcdoc = withMyBridgeTag(page, tag); // no injectLinkGuard: the bridge installs the guard from its tag
```

What the bridge does with the tag:

- When it starts, the bridge reads `data-plannotator-link-key` from its own tag (`document.currentScript`) and installs the link guard with that key.
- It does this only when no guard ran before it and the session is not live.
- The guard accepts only 32 lowercase hex characters, which `newLinkKey()` makes.
- The guard then offers the port exactly as in step 4, and steps 3 to 5 are unchanged.

What the host must get right:

- **A classic script.** Use a classic `<script src>`, not `type="module"`: a module has no `document.currentScript`, so the bridge finds no key.
- **A served frame.** You can also give the same key in the address (`withLinkKey`). The guard prefers the address's key. Arm the key you put in the address.
- **No key on the tag.** Without the attribute there is no guard, and no link is followed. Annotation still works.
- **Where the guard runs.** The guard runs where the tag is. Any script of the page that comes before the tag runs first and can take the guard's place, then send links with no click.
  - Put the tag before every script of the page that your document allows.
  - `HtmlViewer`'s `bridgeScriptUrl` path puts it at the end of `<head>`, which has the same limit.

**A host that stays on protocol 1 with the new bridge script fails closed for links.** On a link click:

- The bridge still stops the frame from navigating.
- In-page `#` links still scroll.
- The bridge never posts `link-click` on the window. Without a guard in the document it has nowhere to send the link, so no link is followed.

Annotation, selection and the other window messages are unchanged. The bridge's `ready` message reports `protocolVersion: 2`.

Before (protocol 1):

```ts
iframe.srcdoc = withMyBridge(page);
window.addEventListener("message", (e) => {
  if (e.source !== iframe.contentWindow) return;
  if (e.data?.type === "plannotator-bridge-link-click") openLink(e.data.href);
});
```

After (protocol 2):

```ts
import { LINK_CLICK_MESSAGE, LINK_OFFER_MESSAGE, injectLinkGuard, newLinkKey } from "@plannotator/ui/components/html-viewer";

let load = { key: "", taken: false, port: null as MessagePort | null };

function show(page: string) {
  load.port?.close();
  const key = newLinkKey();
  load = { key, taken: false, port: null }; // armed before the frame can post
  iframe.srcdoc = injectLinkGuard(withMyBridge(page), key); // last step: the guard goes first
}

window.addEventListener("message", (e) => {
  if (e.source !== iframe.contentWindow || e.data?.type !== LINK_OFFER_MESSAGE) return;
  const port = e.ports[0];
  if (!port || load.taken || e.data.key !== load.key) return port?.close();
  load.taken = true;
  load.port = port;
  port.onmessage = (m) => {
    if (m.data?.type === LINK_CLICK_MESSAGE && typeof m.data.href === "string") openLink(m.data.href); // check it first
  };
});
```

**What a page can still do.** During a person's click, the page's own script controls the address that is sent.

- It can rewrite the clicked link's `href`, or wrap the clicked element in a link, before the guard reads it.
- So a real click anywhere on a hostile page, even a click meant to place a pin, can send any address except `javascript:`.
- With no person's click, it sends nothing.

The host's own checks are what limit that address:

- `parseBridgeMessage` caps the href at 2048 characters and refuses control characters.
- In annotate and plan review, `resolveHtmlLinkIntent` decides what the address means:
  - A relative or root path opens as a linked document through `/api/doc`.
  - An image opens only from the page's own folder.
  - Another local file type only shows a toast.
  - Another origin opens in a new tab (`noopener,noreferrer`).
  - `data:`, `file:`, `mailto:` and `blob:` are dropped.
- In the Inbox, a link to a thread on the Inbox's own origin opens in place. Another port, another host or the web opens in a new tab.

So a hostile page can use a person's click to do what a link it drew could do, including moving the Inbox to another thread.

On the inline path the guard is placed without scanning the page, so no script of the page runs before it, whatever the page contains. On `bridgeScriptUrl` the asset runs the guard at the end of `<head>`, so a script the page puts earlier in `<head>` runs first there and can take the guard's place.

- **Protocol 2.** A host serving `bridge-script.asset.js` must serve the asset of the same package version: an older cached asset reports 1, gets the version-mismatch banner, and its link clicks are not followed.
- **`<meta name="plannotator-network" content="none">`** in `rawHtml` (Plannotator's servers add it to a document opened outside the session's roots) makes the viewer put `<meta http-equiv="Content-Security-Policy" content="connect-src 'none'">` right after the doctype. It names no `script-src`. A page without the tag gets no policy from the viewer unless the host opts into `resourcePolicy`.

## `HtmlViewer` `resourcePolicy`: a self-contained resource policy (unreleased; additive, opt-in, no core change)

Pass `resourcePolicy="self-contained"` to restrict resource loading in a single-file document. The exported `HtmlResourcePolicy` type is `"self-contained"`. With no option, the current sandbox, link guard, and server-marked `connect-src` policy are unchanged.

```tsx
import { HtmlViewer, type HtmlResourcePolicy } from "@plannotator/ui/components/html-viewer";

const policy: HtmlResourcePolicy = "self-contained";
// Keep the usual annotation state and callbacks in viewerProps.
<HtmlViewer {...viewerProps} rawHtml={html} resourcePolicy={policy} />;
```

The viewer puts this host CSP before author markup, after a leading doctype when present:

```text
default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'
```

Inline scripts (including event handlers and eval-based libraries), inline styles, and embedded `data:` images and fonts work. Remote and sibling-file resources, nested frames, workers, and data requests are blocked; `blob:` images are blocked too. The viewer locks `window.__plannotatorLiveConfig` to `null` before author scripts, so the page cannot select live bridge mode. The iframe sandbox is exactly `allow-scripts`. Changing the policy remounts the iframe and reloads its document.

Conflicting props throw during render; the viewer does not fall back to unrestricted rendering:

| Prop | Rejected value |
| --- | --- |
| `src`, `liveSession`, `liveSandbox` | Any supplied value |
| `bridgeScriptUrl` | Any supplied value; only the inline bridge is supported |
| `frameUrl` | Any supplied value |
| `hostNavigates` | `true` |
| `sandbox` | Any supplied value other than `"allow-scripts"` |

A stricter host page CSP is inherited and intersects this policy. If it forbids inline scripts, it blocks the inline bridge and annotation cannot start. The inline path has no ready timeout or failure banner. A host that aliases the bridge to the lite module has no inline bridge and gets the existing missing-bridge error.

`base-uri 'none'` makes the browser ignore `<base href>`; link relaying still reports the raw `href`. **Navigation is not blocked.** A page can navigate its own frame with `location`, meta refresh, or a link the bridge does not catch, and that request can reach the network. This is not a no-network guarantee. The sandbox still blocks top-level navigation and popups. Author code shares the bridge's realm: this option does not prevent bridge tampering or forged annotation text.

Browser check: `tests/e2e/html-viewer-resource-policy.spec.ts` (Chromium, through `bun run test:sandbox`) starts `tests/e2e/html-viewer-resource-policy-harness.ts`, which bundles the real viewer, builds the package CSS into a temp folder (the checkout is left unchanged), and serves both on two loopback ports. It checks working control endpoints, zero restricted resource requests, CSP events, inline interaction, the live-config lock, text/pinpoint annotation payloads and restore, and the inherited-host-CSP limit.

## Contents rail: `minHeadings` (unreleased; additive, opt-in, no core change)

`MarkdownContentsRail` (and `DeferredMarkdownContentsRail`, which passes its props through) takes an optional `minHeadings`: the fewest headings of levels 1 to 4 a document needs for the rail. Its default is `CONTENTS_RAIL_MIN_HEADINGS` (4), so a host that passes nothing sees no change. `hasContentsRailHeadings(blocks, minHeadings?)` takes the same count, so a host can ask without loading the rail. The Plannotator Inbox passes 2, so a short plan opened in the Inbox has Contents; Workspaces keeps 4.

## Contents rail: annotation marks (unreleased; additive, opt-in, no core change)

`MarkdownContentsRail` (and `DeferredMarkdownContentsRail`, which passes its props through) takes three optional props: `annotations?: readonly Annotation[]`, `selectedAnnotationId?: string | null` and `onSelectAnnotation?: (id: string) => void`. The marks are drawn only when `annotations` is non-empty and `onSelectAnnotation` is given; a host that passes nothing gets the same DOM and pixels as before (`MarkdownContentsRail.marks.test.tsx` pins the closed and open DOM against origin/main's). For Workspaces: pass the document's annotations, its selected id and the same select handler its annotation panel uses; the dots are placed by the Viewer's rendered highlights (`[data-bind-id]` / `[data-highlight-id]` / `[data-highlight-id-extra]`), one per thread, inside the rail's `scrollViewport`, so nothing else is needed. The hover card uses Tailwind classes from `components/AnnotationCardParts.tsx` (moved out of `AnnotationPanel.tsx`, which re-exports them; the panel's card is unchanged), so the host's Tailwind must scan `@plannotator/ui/components`. Styles are in `contents-rail.css` (`pn-contents-rail-mark`, `-more`, `-card`); override the dot colours with `--annotation-comment`, `--destructive` or `--color-purple-500`. Since 2026-11-29 the dots are in the open panel only ("Contents rail: no dots on the closed rail" below). See README "Document contents rail".

## Contents rail: opens on hover as well as on click (shipped in ui 0.70.1; every host, no opt-in, no API change)

The rail was approved on 2026-10-03 with the Contents panel on click and no hover reveal. On 2026-11-29 the owner was asked "Should the content rail open on hover as well as on click?", told it changes the shared part and so Plannotator too, and answered "Yes, hover and click". It is the default for every host; there is no prop or setting. A host that hides the rail (`hidden`) is unchanged.

- **Hover.** A mouse resting on a tick for `HOVER_OPEN_DELAY` (150 ms, exported) opens the panel unpinned (`data-peek` on the nav). A long document's closed rail shows 10 of its headings and the open list all of them, so the rows move under a still pointer: the list scrolls the rested-on row as near the pointer as its scroll range allows, and the row that is then under the pointer is the lit one (where the list fits without scrolling, or at a long list's end ticks, that is often another heading than the one rested on; with no row under the pointer, the rested-on row stays lit). Passing over the 36 px dock on the way to the scrollbar or a comment does not stay that long. Moving into the panel keeps it (an unpinned panel's whole surface, title row included, holds the pointer). Leaving the rail closes it after `HOVER_CLOSE_GRACE` (200 ms, exported); coming back in time keeps it. The two timings are the app's dwell-then-open preview's (`hooks/useHoverPreview`: 150 ms show, 200 ms hide; the Tooltip's delay is 150 ms too).
- **Click.** A click on a closed rail opens and pins the panel as before; once the rest has opened it (150 ms after the pointer arrived), a click finds it open. A press inside an unpinned panel (a row, a dot, its surface) or focus moving into it pins it. A press on a row also goes to its heading, as in an open panel before, except within `HOVER_PRESS_PINS_ONLY` (300 ms, exported) of the hover open: that press only pins and goes nowhere. After that window a press goes to the row under the pointer, which is the lit row. The panel, pinned or not, closes as before: Escape (`preventDefault`-ed: one Escape closes the panel and nothing else, so the Inbox's full screen or its file beside a thread stays until the next Escape), a press outside, focus leaving, the host's Hide.
- **Not on hover.** Touch and pen (`pointerType`): a tap opens as before. A pointer moving over the rail with a button down (a selection dragged over it): nothing opens until the pointer has left the rail. A wheel over the closed rail scrolls the document and cancels a pending open; a rest opens it again only after the pointer moves.
- **Wheel.** A vertical wheel over the closed rail, or over an unpinned panel outside its list (or over a list too short to scroll), is handed to the scroll element (`scrollBy`, `preventDefault`-ed; a pinch with Ctrl and a sideways swipe are left to the browser). Over an unpinned panel's list that scrolls, the wheel is the list's alone, to its ends. Before, a host that draws the rail beside its scroll element (the Plannotator Inbox) got no scroll at all from a wheel over the ticks. A pinned panel's wheel is as before. After Escape (or any close) with the mouse still on the rail, it opens on hover again once the pointer has left.
- **Dots.** Since 2026-11-29 the closed rail has none (next section), so resting anywhere on a closed tick's row opens the panel; in the open panel a dot shows its card and keeps the panel.
- Keyboard and screen readers are unchanged; `aria-expanded` is true while the panel is open either way. No new motion: the open and close are the panel's own transitions (reduced under reduced motion as before).

Pinned by `MarkdownContentsRail.hover.test.tsx`.

## Contents rail: no dots on the closed rail (ui 0.71.0; every host, no opt-in, no API change)

The annotation marks were dots beside each closed tick and at the end of each open-panel row. Shown the hover open on 2026-11-29, the owner said of the open panel "This is way better. I did actually, yeah, this is better. I mean, to show where the highlights are, it should be in this view, this little pop-out", and of the closed rail "I actually no longer like showing the little orange dot to indicate there's a annotation. I'd rather just click on the thing and what the next image does well." It is the default for every host; there is no prop or setting.

- **Closed.** No dot, no "more", no layer (`pn-contents-rail-marks` is gone, and so is the ticks' `data-marks`): the closed rail's DOM and pixels with annotations are the same as without them, but for its ticks' names. A tick whose row has annotations is named `Open document contents at <heading>, N annotation(s)` (threads, a sampled row counting every heading it stands for), so a screen reader still learns where the comments are. No dot hover card, no dot click, no Escape for a card on the closed rail.
- **Open.** As before: each row ends with its dots (seven, then "+N"), the card on hover or focus, a click selects, the roving order a row, its dots, its "+N". `MarkdownContentsRail.marks.test.tsx` pins the closed rail with annotations against the closed rail without them.
- **Kept.** `utils/contentsRailMarks` is unchanged, `layoutContentsRailMarks(rows, groups, false)` included (the rail reads only each closed row's `total`). A host that passes no `annotations` (Workspaces today) sees no change at all.

## Contents rail: `fit`, a host's band at the edge with short closed ticks (ui 0.71.0; additive, opt-in, no core change)

The owner, 2026-11-30, on the closed rail in the Plannotator Inbox: "I think I want to slim those up because they're just a little bit distracting. ... to the shorter ticks, just to give the document more space again. ... We should use the same length" (as the Inbox thread's tick rail, `packages/inbox/thread/tickEntries.ts`), then "now that it's shorter, it should be a little bit more to the right ... it shouldn't be so close to the content. And the content can maybe just give more width", and, shown three built ways to make the text properly wider, "C · Same band as the thread rail". It is a new optional prop. **A host that passes no `fit` (Workspaces) sees no change from it**: the dock 24 px right of the reading column, the 68 px gutter rule with no slack, the ticks' lengths and places and their transitions are origin/main's (`MarkdownContentsRail.test.tsx` and `packages/inbox/contentsRailTicks.test.ts` pin the default against origin/main's values). An unreleased draft of this section made short ticks and a 60 px gutter the default for every host; it never shipped.

- **`fit?: ContentsRailFit`** (`{ band, edgeInset, tickEnd, tickMax, hitStart, edgeRoom? }`, px; the type and `contentsRailFitStyle(fit)` in `components/contentsRailFit.ts`, the type re-exported from `MarkdownContentsRail`). The rail sits in a `band` px strip at the scroll element's right edge (left of its scrollbar), a wide pane's text far from it included, or up to `edgeRoom` px (default 0) further in where the column leaves that room, never left of the column's edge; the host keeps its column out of the band. It shows when the column stops at least `band` px short of the edge, with half a pixel of slack (a CSS gutter of exactly the band can land a fraction short). `canShowContentsRail` takes the band, and `resolveContentsRailGeometry` the band and the edge room, as new optional last arguments; without them they are the old formulas. The dock is the band less `edgeInset`, from the band's left edge; closed, the pointer takes it from `hitStart` px in (a `::before` on each tick), so a pointer resting just past a line's end does not open the panel over the text.
- **Closed, with a `fit`.** The ticks are the thread rail's short ones: 6 px for the document's top headings (whatever their level), 5, 4 and 3 px one, two and three levels below them (`data-depth`), so the rail still reads as an outline. Keyboard focus (and the pointer) grows a tick to 16 px and its neighbours to 12, 9 and 7, never past `tickMax`. Every tick ENDS `tickEnd` px into the band and grows from there toward the text, as the thread's do. Same colours and opacities.
- **Open, with a `fit`.** The same 256 px panel, opening left from the dock. Its lines end where the closed ticks do, `tickEnd` px into the band, and grow from there toward the text (scaled from their right end; the owner, 2026-11-30: "They should be growing inward to the left"), the usual lengths by level scaled so the longest is `tickMax` (`--pn-contents-open-scale`). Opening grows the lines from their closed lengths in the same 150 ms (the translate is the same open and closed, so only the scale moves); under reduced motion nothing moves (for a fit rail that also covers the open lens).
- **CSS.** Every new rule is under `.pn-contents-rail[data-fit]`. The rail sets `data-fit` and `--pn-contents-dock-width`, `--pn-contents-tick-end`, `--pn-contents-tick-max`, `--pn-contents-hit-start`, `--pn-contents-open-scale` on itself. New custom properties on the marker and line, inert without a fit: `--pn-contents-line-units` (the line width without its unit), `--pn-contents-rest`, `--pn-contents-near`, `--pn-contents-closed`, `--pn-contents-open-width`.
- **The Plannotator Inbox** passes `{ band: 30, edgeInset: 8, tickEnd: 18, tickMax: 16, hitStart: 6 }`, and full screen the same with `edgeRoom: 12` (`packages/inbox/contentsRailFit.ts`, built from `thread/tickBand.ts`, which the thread's tick rail reads too, unchanged): ticks 12 px from the text and 12 px from the page's edge, the longest grown one 2 px short of the text, a 22 px dock that ends 8 px before the page's edge and takes the pointer from 6 px past the text, and the column stopping 30 px short of that edge. Side by side at 1440 × 900 that is 634 px of text instead of 595; 640 at 1180; 518 at 1024; 524 on the Plans page. Full screen the ticks end 24 px from the window's edge (a full-screen thread's end 16 px from it), at the text's edge where a narrow window leaves less room.

## A pick from the `/`, `$` or `@` list is the browser's own edit (every host, no opt-in, no API change)

- **`useSkillReferenceAutocomplete`** and **`useMentionAutocomplete`**: `select` writes the pick (and a command row's removal of its typed trigger) into the focused field with `execCommand('insertText')` over the replaced range, the typing run ended before and after, so it is one ⌘Z step of its own and the field's `input` event runs the host's onChange as typing does. Before, the words went through `setText` as a value write, outside the browser's undo stack, and Chrome then replayed older steps onto the new words (⌘Z after select all, Backspace, `Run /dep` and a pick read `Run /deploy-preview alpha beta gamma`). With the field not focused, or no `execCommand`, `setText` writes them as before. A host's `setText` is then called from its onChange, with the same words.
- **`replaceUndoably(field, from, to, insert)`** (new, `utils/undoableEdit`): the same for a host's own insertions into a field the person is typing in; false when it could not, and the host writes the words itself.

Pinned by `packages/ui/hooks/pickUndo.test.tsx` and the reply-box case in `tests/e2e/inbox-compose-skill-picker.spec.ts`.

## Reading fixes: diagram wheel, fence colours, image rows, raw HTML (unreleased; one new prop, the rest every host, no opt-in; core adds an export)

Four reading problems a host reported against ui 0.60.0, fixed in the package. Plannotator and a host get the same behaviour; nothing is removed or renamed.

- **Inline diagrams no longer take the scroll wheel.** New prop `wheelZoom?: 'always' | 'modifier'` on `DiagramCanvas` and `DiagramViewer` (type `DiagramWheelZoom`, exported from `components/diagram`). Default `'always'`: every wheel zooms, as before (a popout, a full-screen diagram). `'modifier'`: a plain wheel is the page's and scrolls past the diagram, and only Ctrl or Cmd with the wheel, or a trackpad pinch (a wheel with `ctrlKey`), zooms. The listener calls `preventDefault` only for a wheel it zooms with. `DiagramBlock` (every Mermaid and Graphviz fence in `Viewer`) passes `'modifier'` to its inline viewer; `DiagramPopout` passes `'always'` (and no longer takes `wheelZoom` from its props). The canvas's `aria-label` names the wheel only under `'always'`. A host that renders `DiagramViewer` inline in a scrolling page itself passes `wheelZoom="modifier"`.
- **Code fence colours follow the page, and read at 4.5:1.** `useFenceTheme` outside a `ThemeProvider` now takes the page's light or dark (`utils/pageColorMode`: `<html class="light">` / `dark`, then `data-theme` / `data-color-mode` on `<html>` (`light` or `dark`), a `theme-*` class without `light` is theme.css's dark half, then `color-scheme` on `<html>`, then the page's own background, then the system for `light dark`, else light) and follows it live; it used to answer the dark palette whatever the page showed. Inside a provider nothing changes. `useHasThemeProvider()` (from `components/ThemeProvider`) tells a part whether a provider is mounted. Where a fence would draw Pierre's default (`pierre-light` / `pierre-dark`), `resolveFenceTheme` now answers `plannotator-fence-light` / `plannotator-fence-dark` (`FENCE_SYNTAX_THEME`, `utils/fenceSyntaxThemes`): Pierre's themes with every colour under 4.5:1 given a new OKLCH lightness, hue kept, measured against Pierre's own background and the default palette's `--muted` (a code block draws `bg-muted/50`, so it is never darker in light or lighter in dark than that): 14 colours in light, comment, punctuation and function in dark. The fix is in the theme definitions, registered once; nothing rewrites colours at runtime, so a mode change re-highlights from the right palette (`fenceSyntaxThemes.test.ts` reads `--muted` from `themes/plannotator.css` and measures every token of both). Palettes whose dark code block is lighter (plannotator-modern, plannotator-graphite) are better than before but not all at 4.5:1; a host with a light-ish dark code block passes its own `fenceTheme`. They are registered with Pierre by name inside `connectCustomSyntaxThemes`, which every place that loads Pierre already calls, so the shared highlighter, a `codeHighlightWorker` and the diff views resolve them. The code review diff pane (`resolveSyntaxTheme`) and a host's `fenceTheme` resolver are unchanged; a host that compared `resolveFenceTheme(...)` to `'pierre-light'` / `'pierre-dark'` compares to `FENCE_SYNTAX_THEME` instead.
- **Images alone in a paragraph draw as one row.** A paragraph, or a list item, that holds only images (`![a](a.jpg) ![b](b.jpg)`, linked images included) draws them as one row that wraps on a narrow screen, each image capped at one height (`min(12rem, 40vh)`), so screenshots and photos make an even row (`data-image-row="<count>"`); one image alone keeps its width under a `min(30rem, 70vh)` cap. Heights are capped, never set: no image is drawn larger than it is (two badges or 16 px icons keep their size), and an image not yet loaded takes no made-up box, so nothing jumps when it arrives. A linked image is one item of the row, its link around it. An image in a sentence, in a table cell, or written as `<img width>` is unchanged. The element, its text and its spaces are unchanged, so comment positions are too (`components/imageRow`). **A host that sizes its pictures itself** wraps its renderer in `<ImageRowsContext.Provider value={false}>` (from `components/imageRow`): no row, no cap, no attribute, images exactly as before. The Plannotator Inbox does this for message bodies (`.ib-body img[data-ib-fit]`).
- **Raw HTML the sanitizer drops no longer prints as text.** core `markdown-structure` exports `DROPPED_HTML_BLOCK_TAGS` (`script`, `style`, `textarea`, `iframe`, `object`, `embed`, `form`, `input`, `button`, `select`, `svg`, `math`, … ); a line that opens one is an HTML block (`htmlBlockEndAt`, so `findQuestionBlocks` agrees), whose extent never crosses a blank line: an opener never closed is only its own tag's lines, and a line that starts with the tag and goes on in prose (`<iframe> embeds are not supported.`, or prose after the close tag) stays a paragraph. Such a line opens a block only at the start or after a blank line: inside a paragraph it stays in that paragraph (same block id, same `<p>`), and the tag is dropped there inline; a paragraph of nothing but dropped tags is a hidden `<p>`. Only HTML spellings count (`iframe`, `IFRAME`; `isHtmlTagSpelling`, exported): a capitalised MDX or JSX component (`<Button>`, `<Form>`, `<Input />`) stays what it was on main, a paragraph drawn as its source. `HtmlBlock` draws a block the sanitizer emptied by dropping such a tag as a hidden element (same block id), so `<div><iframe></iframe></div>` leaves no gap; a spacer (`<p>&nbsp;</p>`, `<br>`) or an empty `<div></div>` draws as before. `data-html-dropped` marks only the blocks that used to print as a paragraph. Inside a line (`InlineMarkdown`, `utils/inlineHtmlTags`), `<sub>`, `<sup>`, `<kbd>` with their close tag draw as those elements and `<mark>` as `<span data-html-mark>` (the highlighter paints comments with `<mark>`); a dropped tag draws nothing, its words kept as the block sanitizer keeps them (a button's label, an `<object>`'s or `<canvas>`'s fallback, a `<textarea>`'s or `<select>`'s text; `<form>…<button>Go</button></form>` keeps "Go"), its content dropped only where DOMPurify drops it (`script`, `style`, `template`, `noscript`, `iframe`, `svg`, `math`); a bare mention (`the <iframe> tag`, no attributes, no close) stays text. The close tag is looked for with same-name tags nesting, and never inside or past a code span (a `</script>` shown in backticks closes nothing). All of it is React elements and text: no new markup reaches `innerHTML`, and the sanitizer's allow-list is unchanged. A linked image (`[![x](a.jpg)](url)`) already drew as an image inside its link; a test now keeps it so.
- **Comments saved before.** Such a line used to print as a `<p>`, so a page with dropped HTML has one `<p>` fewer above later text. The Viewer's restore treats a page with `[data-html-dropped]` as it treats one with a footnotes list: stored positions that paint the same words in another block, while the comment's own block holds them, are dropped for the text search in the comment's own block (`tests/test-fixtures/raw-html-old-anchors.json`, positions measured on origin/main).

The emptiness check parses each distinct sanitized block once (cached by its markup), not per render. Pinned by `DiagramBlock.anchor.test.tsx`, `useFenceTheme.page.test.tsx` (including a Viewer rendered once whose fences re-colour when the page changes mode), `useFenceTheme.seam.test.tsx`, `fenceSyntaxThemes.test.ts`, `Viewer.rawHtmlImages.test.tsx` and `parser.droppedHtml.test.ts`. **Release:** core gains exports (`DROPPED_HTML_BLOCK_TAGS`, `isHtmlTagSpelling`) and ui imports them, and ui pins core at exactly `0.25.32`. npm's newest core was 0.25.22 when this merged, so 0.25.32 had never been published and these exports ship in it, with ui 0.64.0: publish core first. The pin is in `packages/ui/package.json` (`dependencies["@plannotator/core"]`); the version in `packages/core/package.json`; bun.lock's two core version lines follow.

## Pele renderer behind the engine switch; diagram comment fixes for Mermaid that ship now (unreleased; ui and core)

**What ships now, to every host and to Plannotator, with Mermaid drawing.** The diagram comment finder and the source-line codec are shared by both engines, and their fixes reach Mermaid diagrams today:

- **A sequence `actor` (the stick figure) takes comments.** Mermaid draws an `actor` as `g.actor-man`, not `rect.actor`; the finder now addresses it like a participant box, top and bottom, and restores a comment on it (`utils/diagram-anchor.ts`, `SEQUENCE_ACTOR_SELECTOR`, `sequenceTargetFromElement`, `sequenceElementById`, `findSequenceTarget`).
- **A class or requirement comment is labelled with its name**, not the `«interface»` annotation or the `<<Element>>` type line Mermaid draws above it (`namedPartLabel`). The restore by label uses the same name.
- **Two relationships with the same ends** (`User --> Order` twice, an ER or requirement pair) share one identity; the restore now picks the one whose label the comment stored, else the first as before (`findDiagramTarget`).
- **Zero-width spaces are removed from labels** (Mermaid writes one for a frame with no label, `loop` alone), so such a frame is labelled `loop`, not `loop` and an invisible character (`cleanText`).
- **core `diagram-anchor.ts`: frame source lines.** `frame-<n>` now counts frames as both engines draw them: a frame nested in another comes first (numbered at its `end`), a `rect` background or a `box` around participants takes no number, and `par_over` is a frame. A comment on a nested frame, or on a frame after a `rect` or `box`, now jumps to its own line.
- **core `diagram-anchor.ts`: an edge's source line** prefers the line that carries the edge's label when two lines have the same ends, else the first as before.

Release: these are changes in core and in ui, and ui gains the `pele` dependency. core 0.25.32 and ui 0.64.0 are already on npm without them, so they need the next core and the next ui: core published first, and ui's pin (`packages/ui/package.json`, `dependencies["@plannotator/core"]`) moved to that core.

**The switch is on.** `DIAGRAM_ENGINE_MODE` is `'pele-where-safe'`: Pele draws every Mermaid fence it can, loaded lazily through `pele/lazy`, and a fence it cannot parse or does not know falls back to Mermaid, whose runtime (the slot, or its lazy `import('mermaid')`) is loaded only then (`PELE.md`). `pele` is a ui dependency, so a host installs it; a host that bundles ui gets Pele's chunks the way it gets Mermaid's, and a host that wants Mermaid only has no setting for it (the switch is a constant). Under `'mermaid'` Plannotator's own (Rollup) builds carry none of Pele's library; a bundler that does not fold `PELE_IN_BUILD` (esbuild into one IIFE does not) keeps Pele's code, never run. Pele draws `$$…$$` labels with KaTeX through the same math slot as the rest of the document (`getMathRenderer` / `loadMathRenderer`). A host that filled the slot and loads KaTeX's stylesheet gets math in Pele's diagrams with nothing more to do; with no renderer, a label keeps its TeX as text. Styled label text (colour, underline, strike, code) is drawn; a picture or Font Awesome icon beside words is dropped, and a label that is only one is a Pele failure, so Mermaid draws that fence, picture included. The colours a diagram spells out in `themeVariables` colour it, with the person's colours kept wherever the author's would not read on the page (a theme name, `background` and `themeCSS` are ignored), and the Diagram Shadow setting (`diagramShadow`, `RenderTheme.shadowAmount`) shadows Pele's nodes as it does Mermaid's. New modules: `utils/pele-labels.ts`, `utils/peleAuthorTheme.ts`, `utils/peleRowSpaces.ts`; `utils/diagram-anchor-pele.ts` exports `peleLabelText`. None of them is a supported import for a host.

**What changed for hosts.** Pele came in with ui 0.65.0 (Pele 1.3.0) and is in 0.66.0; the last five items below (backnotprop/plannotator#4113, #4146) ship in ui 0.67.0.

- **The engine is Pele where safe.** A Mermaid fence is drawn by Pele wherever Pele can draw it, and by Mermaid otherwise (`DIAGRAM_ENGINE_MODE = 'pele-where-safe'`, a constant; there is no host setting). Before 0.65.0 Mermaid drew every fence. Graphviz is unchanged.
- **The svg's inner structure and the titles differ.** A fence Pele draws is Pele's svg: root id `plannotator-pele-<renderId>`, classes `pele pele-<type>`, parts such as `g.pele-node[data-id]` and `g.pele-edge`, not Mermaid's element ids and classes (`svg[id^="mermaid"]`, `g.node`, `.flowchart` match nothing). The pop-out's title is "Diagram" (was "Mermaid diagram") and the failure heading is "Diagram error" (was "Mermaid Error"), under either engine. The block's own hooks, `[data-diagram-block]`, `[data-diagram-expand]` and `[data-diagram-popout]`, did not change.
- **It appears a moment later.** The first fence Pele draws on a page waits for Pele's core and that diagram type's chunk; a fence that falls back waits for Pele, then Mermaid.
- **A host's refusal check sees cleaned input under Pele.** `accept` (`DiagramSvgAcceptContext`) is handed the drawn svg, never the source, and never the final svg (Plannotator's own passes and added style sheets run after it). In the cases tested, Pele's own output held no reference to another site, so a check that refused a fence for naming one now passes it, and the fence draws without that reference. Down the Mermaid fallback, with `diagramRemoteLoads` on, the check gets the http(s) references Mermaid kept; with it off, Mermaid's label pass has already removed a label's picture, so the check may see none. Never use `accept` to detect what a source names. A refusal of a fence Pele drew is final; it does not fall back to Mermaid. Pinned by `utils/hostDiagramSafety.test.ts` and `tests/e2e/diagram-remote-loads.spec.ts`; what loads at each layer is in "Diagrams that load nothing from another host".
- **Pele 1.13.0** (was 1.3.0). Among other things, Chinese and Japanese labels wrap between characters.
- **Inline diagrams no longer scale up.** An inline fence Pele draws is fitted at most at its own size (Pele lays out at the page's text size), so a small diagram's box is shorter than before. The pop-out and Mermaid's fit are unchanged.
- **The inline box can grow by the zoom strip's height.** When the fitted drawing would reach the zoom strip, the box grows by the strip's band (its height and margin), only as far as the drawing needs. A host that passes no reserve (the full-screen viewer) is unchanged.
- **A sankey's header row is dropped before Pele draws.** A first row whose value is not a number (`Source,Target,Value`) is read as a header and left out, so Pele draws the fence instead of it falling back to Mermaid.

## `PopoverContent`: `anchor`, `collisionPadding`, `container` (unreleased; additive, opt-in, no core change)

`components/Popover`'s `PopoverContent` takes three optional props and passes them through to Base UI: `anchor` and `collisionPadding` to the `Positioner`, `container` to the `Portal`. `anchor` points the content at an element the host drew itself instead of a `PopoverTrigger` (the Plannotator Inbox anchors its risk card to a button inside a diff's shadow root); the host then holds the Root's `open`. `collisionPadding` is the room kept from the screen's edges. `container` is where the content portals (default: the body), so it can take the theme of the host's own root. Backward compatible: a caller that passes none of them gets the same DOM and positioning as before, and no export, prop or default changed. A host needs the next ui version after 0.64.0 to use them.

## Native diagram review

The `plannotator-diagram` fence and `.diagram.json` source use the separately versioned `@plannotator/diagrams` renderer. Publish its matching version before publishing a UI version that depends on it. Wrap `Viewer` in `NativeDiagramProvider` from `@plannotator/ui/components/diagram/NativeDiagramProvider` to enable native review. Importing `Viewer` alone leaves the canvas and renderer out of the application bundle. A reusable host owns file navigation, stored comment records and the transport for questions. The shared canvas supplies the part ID, reference metadata and click position.

`InboxAttachmentKind` and the shared document render-kind unions now include `plannotator-diagram`. Consumers with exhaustive switches should add a branch. A native anchor uses the version-1 envelope with family `plannotator-diagram`, the selected part ID, and a required `point: { kind, x, y }`. The point kind is `panel`, `section`, `group` or `link`. Each coordinate is between 0 and 1 within that part’s bounds. Carry the point through sharing, storage and feedback. Older anchors retain their existing interpretation.

The shared document-path predicate treats a `.diagram.json` link as an annotatable document throughout Plannotator. Hosts with linked-document navigation open its editable JSON in the document reader and select the native render kind by suffix. Preserve the source when constructing a share link.

An Inbox Artifacts wall entry has two identities for a revised drawing. Pin or unpin with the row’s `key` (the first attachment ID). To display or download the latest sent file, use the row’s `attachment.id` and its `message_id`. A link from an earlier message still opens that message’s attachment.

Two optional props let a host size a drawing's frame to the drawing (additive, opt-in; absent, nothing changes):

- **`frame` on `NativeDiagramReview`** (`'inline' | 'page'`). The frame's height hugs the drawing at the frame's width: the drawing's height at that width, plus 12 px of air at the top and a 60 px band at the bottom for the zoom strip and Ask AI. It is never under 192 px. `'inline'` (a fence, a drawing in a message) stops at the host's own CSS `max-height`. `'page'` (a whole `.diagram.json` file) stops where the frame's bottom would leave the window or its scroll area. The block's bottom margin and padding count against that room, so a full-height frame does not leave its pane scrollable. With `frame`, the drawing opens fitted to the frame's width, and Fit (the control, 0, a double tap) then shows the whole drawing. `NativeDiagramBlock` passes `'inline'` for a fence or an embedded message and `'page'` for a whole file. The expanded view passes none.
- **`fitWidth` on `DiagramCanvas`** (`FitWidth`: `{ pad, bottom, maxScale }`). It is for a host whose box hugs the drawing. The first fit fits the host's width less `pad` at each side, at most `maxScale`. The drawing is centred down in the room between `pad` at the top and `bottom`, where the host's controls stand. A drawing taller than that room starts at its top. After the person asks for Fit, the canvas fits the whole drawing in that room, and it keeps doing so when the host resizes. Absent, Fit shows the whole drawing in the box, as before. `NativeDiagramReview` passes `FRAME_FIT` (`components/diagram/nativeDiagramFrame`) when it has a `frame`.

Comment pins are drawn inside the frame for a part that shows in it. A part's pins stack together in the order of their comment numbers, pin 1 at the stack's start, so a new comment adds a pin at the far end and moves none of the others: a row along the part's top edge leftward from its top-right corner (as many as its width holds, then further rows above), or down its right side from that corner, down its left side, or a row under it. Which stack a part uses is judged where the stacks stand beside their parts: the one that stays off the part's words and clear of earlier parts' pins and covers the least of the other parts' words (a group counts by its title band only). That depends on the drawing and the zoom, never on the pan. A new comment can still change it, when the longer stack covers more than another would; then all of that part's pins move. A part's stack is chosen against the parts placed before it, so removing a comment on one part can move another part's stack. While the drawing pans, the stack slides as one into the frame: each pin moves with its part or stands at the frame's edge, never more than the pan step. The cost of that: while a part reaches the frame's edge, its stack held there can lie over the part's own edge words (its title at the top edge), and two parts whose stacks the same edge holds can have their pins overlap there. Where room is short (a phone at Fit) pins can cover a neighbour's words.

With a frame, a drawing that runs past the frame's top or bottom fades out at that edge (`data-native-more="above" | "below"`, pointer-events none), so a tall drawing shows that it continues. A comment's note opens off the neighbouring parts' words where it can. A phone-width note never covers the zoom strip or Ask AI: with no clear place it sits just above them, and the drawing moves up, instantly, so the part and its pin show above the note (where the part and a pin under it are too tall for the room left, the part's top is kept in view and that pin can be under the note). While it is moved so, the top fade is not drawn. That move is not the person's pan: a resize still refits and a double tap still zooms in. Closing the note moves the drawing back, unless something has moved it since. `DiagramCanvasHandle` gains an optional `nudgeBy(dx, dy)` for this, which returns that undo (additive; the handle is still made only by `DiagramCanvas`).

## Diagram marks for a host: a scroll switch, a mark finder, the tie rule, a still pulse (unreleased; additive, no core change)

For a host that shows Mermaid or Graphviz diagrams with cards beside the text. A host that passes nothing sees no change, except under reduced motion (below).

- **`scrollOnSelect` on `DiagramBlock`** (and on `MermaidBlock` / `GraphvizBlock`; the `Viewer` passes its `diagramScrollOnSelect` through). `false`: selecting one of the diagram's comments leaves the page where it is. Absent or `true`: the block scrolls into view (`block: 'nearest'`), as before. Either way the diagram pans the part into view inside its own frame.
- **`diagramMarksInContainer(container, id)`**, exported from `@plannotator/ui/components/diagram`. It returns the rings `DiagramOverlay` drew for one comment (the part's ring, then the dashed rings of further parts), in document order; empty while the diagram is not drawn or the part is gone. Use it as, or after the text finder in, `CommentsBeside`'s `marksOf` (README "Comments beside the text").
- **The tie rule of `stackBeside`.** Cards are taken by `anchorTop`; cards with exactly the same `anchorTop` keep their order in `items`. Comments on one diagram part share a top, so they stack in the host's order: list them by number. With the active card among them, the ones listed before it go above it, the rest below. Fractional differences are not ties; round first if they should be.
- **The selected ring's pulse honours reduced motion.** `DiagramOverlay` now uses `motion-safe:animate-pulse`: under `prefers-reduced-motion: reduce` the selected ring is still, at full strength (`border-primary`). Otherwise the pulse is unchanged. Your Tailwind build needs no change beyond the existing `@source` on the package.

## The comment card on its own: `components/AnnotationCard` (ui 0.69.0; additive, no core change)

`AnnotationCard` is the card `AnnotationPanel` draws for each plan comment, now in its own file so a host can place cards itself (in a margin beside the text, one per thread). It is the same component, not a copy: the panel draws every plan comment card with it. Code comments, editor comments, direct edits and the Questions section are not part of it; they stay inside the panel. The subpath is covered by the existing `./components/*` entry, so the `exports` map does not change.

```tsx
import { AnnotationCard, type AnnotationCardProps, type AnnotationCardShownParts } from "@plannotator/ui/components/AnnotationCard";

<AnnotationCard ref={cardRef} annotation={root} isSelected={selected} onSelect={select} header={pencil} body={words} footer={replies} parts={NO_TEXT} bodyOnGlobal role="group" tabIndex={0} rootAria={CARD_LABEL} />
```

The example keeps `tabIndex={0}`: Enter and Space select the card only while the card itself has focus, so a card with no tabindex can be selected with a pointer only.

- **Props.** `annotation` is the only required prop.
  - `isSelected` (default false) and `isMe` (default false: no " (me)"). The panel passes `isCurrentUser(author)`; the card does not ask the identity provider itself.
  - `onSelect` is called on a click on the card and on Enter or Space on it. The card keeps no selection of its own; its look follows `isSelected` only. On a click it receives the click's mouse event; on Enter or Space it receives no argument. It never receives the annotation's id (the panel's `onSelect(id)` does): bind the id yourself, and do not pass a function whose optional first parameter would take the event.
  - `onDelete`: absent, no delete button. `onEdit`: absent, no edit pencil and no edit box, even when `reopenEdit` names the card. `readOnly`: neither button. Absent `onEdit` and `onDelete` together, the button group is not drawn at all.
  - `header`, `body`, `footer`: the slots (below). `parts` (`AnnotationCardShownParts`): `{ quote?, images?, text? }`, each drawn unless `false`; it is the panel's `cardParts` result.
  - `mentionSource`, `unanchored`, `sectionRefs` with `onNavigateAnchor`, and `reopenEdit`: the same as the panel's props of those names.
  - `bodyOnGlobal` (default false): on a Global comment (an annotation with no quoted text), draw `body` in place of the words, and let `parts.text: false` hide the words; with neither a body nor `text: false`, the words are drawn. With the default, a Global comment draws its words and never `body`, whatever `parts.text` says, as in the panel (the panel does not pass it). The package's edit box still opens only with `onEdit`; while it is open it takes the place of the body.
  - `role` (default `"button"`), `tabIndex` (default `0`) and `rootAria` (more `aria-*` attributes) go on the outer element. `null` for `role` or `tabIndex` leaves that attribute off. A click still calls `onSelect` whatever the role. `rootAria` is spread before the card's own attributes, so it cannot set or override `role`, `tabindex`, `data-annotation-id` or the handlers: use the `role` and `tabIndex` props.
  - Set `role` for your own structure. The default `role="button"` with `tabIndex=0` is the panel's, kept so the panel's markup does not change, and it wraps real buttons: the edit pencil, the delete button and anything you put in the slots. A button inside a button is not valid, and screen readers may flatten or skip the inner ones. Pick a role that may contain controls (for example `"group"` or `"article"`, with an `aria-label` through `rootAria`) and keep a `tabIndex` if Enter and Space should select the card.
  - `ref` is forwarded to the outer element, `<div data-annotation-id>`. Measure it after each commit (`offsetHeight`, or a `ResizeObserver`). The card has no outer margin; the panel's list puts 6 px (`gap-1.5`) between cards.
- **Slots.** `header` draws in the header row, after "author · time" and before the edit and delete buttons, in `[data-annotation-card-header]`. `footer` draws last, in `[data-annotation-card-footer]` (`mt-2`). A click or a key inside either does not reach the card, so it does not select it. `body` draws where the comment's words go, with no wrapper, and a click on it selects the card. As in the panel, a Global comment draws its words and never `body`, and `parts.text` does not hide a Global comment's words, unless you pass `bodyOnGlobal` (above).
- **`parts.text: false`.** The stored text is the host's stand-in: it is not drawn, and the edit box (with `onEdit`) starts empty.
- **What the card does not do.** It never scrolls: the panel's scroll to the selected card is in the panel, not the card. It makes no request and holds no module-level state; any number of cards and panels can share a page. Without `onEdit` it reads and writes no browser storage. With `onEdit`, opening the edit box reads the `enterSavesComment` setting from the shared settings store (`config/configStore`); on its first use that store writes every missing setting, a generated name included, to the live storage: cookies (`plannotator-*`) on an unconfigured page, or your own `storageBackend` once `configurePlannotatorUI` installs one. Its look is Tailwind classes on its own elements, compiled into `styles.css`; hover is CSS only, so a hover does not redraw it. Selected adds `bg-surface-1 ring-1 ring-border/50`.
- **What it reads besides its props.** `RegionCardContext` (exported from the same file): the panel's region numbers and crop source for a comment on part of an image. Outside a panel the default applies: no number and no crop, but the file, size and line still show. While the edit box is open, the setting `enterSavesComment`. Its tooltips follow `configurePlannotatorUI({ componentTooltips })`, and pictures under the comment load through `ImageThumbnail`, so through `imageSrcResolver`. Opening the edit box focuses its textarea, and a browser scrolls a focused field into view; that happens only with `onEdit`.
- **Memoised.** `AnnotationCard` is `React.memo` over a `forwardRef` component, and its props are compared shallowly. To redraw only the card that changed, keep these the same object from one render to the next until they really change: `annotation`, every callback (`onSelect`, `onDelete`, `onEdit`, `onNavigateAnchor`), the `header`, `body` and `footer` nodes (`useMemo` per thread), `parts`, `rootAria`, `mentionSource`, `sectionRefs` and `reopenEdit`. Booleans (`bodyOnGlobal` among them), `role` and `tabIndex` compare by value. A change to `RegionCardContext` or to the settings it reads redraws it anyway. Inside the panel nothing is memoised (the panel passes new callbacks on each render), as before. The relative time in the byline ("5m") is computed when the card draws and has no timer, so a card whose props stay the same keeps showing the time from its last draw; redraw it (for example on your own clock) to move it on.
- **A question card.** The card draws none. Put the package's `QuestionBlock` in `footer` (clicks in it do not select the card) or in `body`. The card adds no class or root of its own. The question card's soft look in the Plannotator Inbox is the Inbox's own CSS (`packages/inbox/inbox.css`), which `@plannotator/ui` does not ship: a host gets `QuestionBlock`'s plain look unless it supplies its own styles. (In the Inbox, the colour rules match `.pn-inbox fieldset.question-block`; only the soft border, corners and background also need an `.ib-body` or `.ib-docscroll` ancestor.)
- **Plannotator unchanged.** The panel's markup is the same byte for byte: `components/AnnotationPanel.parity.test.tsx` mounts the panel in 23 states (empty, one, several kinds, selected, editing a comment and then a Global comment, editing with mentions, no `onEdit`, `readOnly`, the three slots, `cardParts`, editing under `text: false`, a question card in a body, the Questions section, replies, a region, Unanchored, `#Heading` links, code and editor comments, `reopenEdit`, All files, embedded, the header and foot) and compares `outerHTML` with fixtures captured on main before the move (`test-setup/fixtures/annotation-panel-parity/`). The card used alone is pinned by `components/AnnotationCard.test.tsx`.
- **Not shared yet.** The Inbox's other comment displays are separate components: the earlier comments list (`packages/inbox/components/EarlierCommentsList.tsx`) and the thread's messages. The Inbox's comment cards beside a file are this card, drawn by `AnnotationPanel`. The code comment card stays private to the panel; it shares the card's edit and delete icons through `icons/AnnotationCardIcons.tsx`, which is not in the `exports` map and so not a public import. Placing cards beside the text and stacking them by height is the host's.

## `ImageLightbox`: the one-picture overlay has a Close button at every width, and on a phone its caption sits under the picture (unreleased; every host, no opt-in, no API change)

This is the dark overlay `ImageLightbox` draws for one picture: no `images` (or only the one picture), and no region comments. It had no way to close but Escape, a click or tap on the dark ground beside the picture, or a drag down; people did not see how to get out. On a phone a tall picture leaves only two thin strips of that ground, and the caption sat at the window's foot, far below a small picture.

- **On a computer** (768 px wide and up): a Close button, `<button aria-label="Close" data-lightbox-close>`, the framed viewer's square × (`h-9 w-9`, `rounded-md`, `bg-card`, its border and X icon, a small shadow so it reads over a light picture), 12 px from the overlay's top right corner, first in the tab order. Nothing else moves: the picture is fitted as before and the caption stays at the window's foot (`bottom-[2.5vh]`, no inline style). A host that drew its own close control over this overlay at the top right should drop it.
- **On a phone** (`useIsMobile`, under 768 px wide, the test the framed viewer uses for its phone layout): a Close button, `<button aria-label="Close" data-lightbox-close>`, the framed viewer's round control (`h-11 w-11`) with its X icon and name, centred at the foot above the safe area, where a thumb reaches it. Fit keeps the picture above that button (the stage's `clear`, measured from the button). The button is first in the tab order.
- **Escape, a click or tap beside the picture and a drag down (`swipe`) close it as before, at every width.** Focus still goes to the overlay when it opens and back to the opener when it closes.
- **The caption on a phone** (`alt`, `[data-lightbox-caption]`) sits 12 px under the picture once it has loaded (`data-lightbox-caption="under"`). It goes no lower than the foot of the stage, so a picture taller than the screen, or one zoomed past the foot, keeps it at the foot. It moves with the picture's own 180 ms easing on a double tap, and with no motion under reduced motion. Until the picture loads, or if it never loads, it stays at the foot (`"foot"`), above the button.
- **Who sees it.** Plannotator: an image link inside an annotated HTML page, a picture in a code review's PR description, the one image of a plan or annotated file, the Inbox's fallback for a picture it has not stored yet, and a decision with one picture. A host sees it wherever it opens `ImageLightbox` without `images` or with one image and no region comments. The framed viewer (two or more images, or region comments) is unchanged; its Previous / Next share the round control's class string, and their markup is the same.

Pinned by `components/ImageLightbox.single.test.tsx`.

## Reply box: Rename… on an agent's row of the "to" list (unreleased; opt-in, additive, a no-op when absent)

`components/inbox-thread/reply`. A host that passes nothing draws exactly today's list: no ⋯, no menu, no new attribute.

- **`ReplyBoxRecipients.rename?: RecipientRename`** (and the same `rename` on `RecipientControlProps`, which a host's phone part, `parts.PhoneRecipient`, receives). `RecipientRename` is `{ field(props: RecipientRenameFieldProps): ReactNode; offers?(row): boolean }`: `offers` says per row whether it can be renamed there (false: no ⋯ on that row; absent: every agent row); `renameOffers(rename, row)` (exported) is the box's own test, for a host's phone part. With `RecipientRenameFieldProps = { row, name, done(refocus) }`: `name` is the row's own name as it shows it (its title, else its label), without the fallback name a shared title adds; call `done(true)` after a save or Escape (focus goes back to the row's ⋯), `done(false)` when the person left the field. `field` is called on every render: return an element of a stable component, so the field keeps what the person typed.
- **What the box draws with it, on a computer** (`ReplyRecipient.tsx`): each agent row it offers (never a start row) gets a ⋯ button, `.ib-rpick-dots`, `data-recipient-more="<session>"`, named by `recipientOptions(name)` ("Fern api notes options"), placed after the name and before Remove, so Remove stays beside the circle; the Tab order is name, ⋯, Remove, circle. It shows as Remove does (hover, focus) and while its menu is open (`data-menu` on the row). Its menu (`recipients/RecipientRowMenu.tsx`, Base UI `Menu`, the Inbox's `.ib-pm` / `.ib-pmi` look) is drawn in the same host as the list, says `data-recipient-menu="<session>"`, and has one item, `recipientRename` ("Rename…"). Rename… puts `.ib-rpick-field` (the agent's mark and the host's field, `data-recipient-rename`) in the name's place; Remove and the ⋯ are not drawn beside it, the circle stays. While the menu or the field is open, Escape is theirs and the list stays open; a press in the menu is not a press outside the list, and a paste in the field is not the reply's (it attaches no file).
- **Focus when the list closes (with or without `rename`):** focus that was in the list or a row's menu when it closes (the ⋯ after a rename, Remove, a name reached with Tab) goes back to the reply's words, the textarea of the field the chip leads (`recipients/useListFocusBack.ts`); focus that moved elsewhere on its own (Tab out) stays, and a press outside the list, which closes it, leaves focus where that press puts it (on plain text, nowhere: the reply's words are not focused, so a touch screen's keyboard does not rise). Before, it fell to the page.
- **A phone:** the host's own part. `useRowRename(rename, open, doc)` (exported from the barrel) holds which row's menu and field are open, the focus back to the ⋯, and `cancel()` for a sheet whose own Escape comes first; `RecipientRowMenu` takes `phone` (its menu rises from the foot) and a `className`. The Inbox's sheet shows the ⋯ on every agent row, always.
- **One-row lists:** with `rename`, a list of one chosen agent row is a list, not the plain chip (`onlyRecipient`).
- **Words** (`ReplyBoxWords`, defaults in `REPLY_BOX_WORDS`): `recipientOptions: (name) => \`${name} options\`` and `recipientRename: 'Rename…'`, the sidebar agent row's.
- **CSS:** `.ib-rpick-dots` and `.ib-rpick-field` are new rules in `packages/inbox/inbox.css`, so they ship in the generated `inbox-thread.css`. The ⋯ shows always under `(hover: none)`; on a screen that can hover, Remove stays shown on a row whose menu is open (`[data-menu]`), so the ⋯ and its menu do not slide. Under `(hover: none)` Remove stays hidden at rest and for the open menu, so a tap on the ⋯ does not grow Remove and move the ⋯ under the finger.
- **Plannotator:** the Inbox passes `rename` in every thread whose computer keeps agent names (the `agent-name` linked mark), and on a linked computer's thread `offers` only the rows whose agent its agents' list knows; its field is the sidebar's agent name field and its save the sidebar's (`packages/inbox/thread/recipientRename.tsx`).

Pinned by `reply/recipients/ReplyBoxRecipients.test.tsx` (no `rename`: the row is name, Remove, circle; with it: the ⋯, its one item, the host's field, Escape, focus back) and the Inbox's `renameInToList.test.tsx`.

## Default event streams: one connection per URL across tabs (shipped in ui 0.70.1; every host on the defaults, no opt-in, no API change)

Two tabs of one Plannotator review held two connections per event stream, and a browser allows six per host, so a second tab's Approve POST could wait in the browser's queue forever (#4218). The defaults now open their stream through `utils/sharedEventSource.ts` (`SharedEventSource`, a drop-in for `new EventSource(url)`): the tabs of one origin that open the same URL elect a leader with a Web Lock, the leader holds the one real stream and passes every frame on over a `BroadcastChannel`, and a tab that joins later makes the leader connect again, so it gets the stream's first frames (snapshot, `ready`).

- **Which streams.** The default transport of `useExternalAnnotations` (`/api/external-annotations/stream`), `useAgentJobs` (`/api/agents/jobs/stream`, no seam) and the default `FileTreeBackend` watch of `useFileBrowser` (`/api/reference/files/stream`). Handlers see the same events as before: `onmessage`, named events, `onerror`.
- **A host that supplies its own transport is unaffected.** With `setExternalAnnotationTransport` or `setFileTreeBackend` installed, the shared module only builds an object at import and makes no lock, channel or connection. A host that uses `useAgentJobs` on its own origin gets the sharing among its own tabs.
- **Fallbacks: each tab opens its own stream, as before,** where Web Locks or `BroadcastChannel` is missing (an older browser, an insecure context such as plain http to a remote address), where the browser refuses the lock request (for example a site that may not store data), or where the channel cannot be made (an opaque origin).
- **A suspended leader.** A leader tab the browser freezes keeps its lock and sends nothing. Followers ping it every 5 s over the channel; after 15 s with no answer one follower (a second lock, `ifAvailable`, never `steal`) opens its own stream and relays it until the leader is heard again, then steps down and asks for fresh first frames. A stand-in role granted after a relayer was heard is let go at once. If the stand-in is suspended too (30 s with no answer and the role refused), a tab opens its own stream and relays it to no one until a relayer is heard. Each relayed connection has an id announced before its frames, and a tab takes frames of the connection it follows only, so a woken leader's queued frames are not applied twice. A tab holds at most one connection per URL.

Pinned by `utils/sharedEventSource.test.ts` and the e2e `tests/e2e/annotate-two-tabs-approve.spec.ts`.

## The comment card stays inside a host's column: `commentCard: { bounds }` (next ui release after 0.69.0; additive, opt-in, no core change)

Only for a host that turned the card on (`configurePlannotatorUI({ commentCard })`). A card under or over the words was kept inside the window less 16 px and nothing else; `pane` bounds only the docked card (and a `placement: 'side'` card with `keepAbove`). In a host whose text column sits inset from the window's left edge, words at the column's left put the card at the window's edge, outside the column.

- **New `CommentCardLayout.bounds?: string`**, a CSS selector, beside `pane` and `foot`: `configurePlannotatorUI({ commentCard: { bounds: '.my-column' } })`. The element is found as `pane` is: up from the words' element (`closest`), else under the words' start (`elementFromPoint`), measured on each of the card's own updates (scroll, resize), with no new listener.
- **What it does:** a card under or over the words stays inside that element's left and right edges, `COMMENT_CARD_WITHIN_INSET` (8 px, exported) in, and inside the window (the two are intersected). It still goes under the words, else over them, at the same height, width and pointer aim. A column narrower than the card (352 px): the window's edges, as before; the card is never squeezed.
- **Unchanged:** the docked card, a phone's card, a card opened to full, and a card placed beside the words (`placement: 'side'`).
- **`computeCommentCardGeometry`** takes it as `within?: Pick<DOMRect, 'left' | 'right'> | null`. Absent or null: the same numbers as before.
- **A host that passes nothing sees no change.** The Plannotator Inbox passes `pane` and `foot`, not `bounds`.

Pinned by `components/CommentPopover.within.test.ts` (the geometry, and today's numbers without it) and `components/CommentPopover.within.dom.test.tsx` (the option reaching the card).

## `resetCommentDrafts()`: forget every unsent comment (next ui release after 0.69.0; additive, a no-op until a host calls it, no core change)

The words of a comment not sent yet outlive its box, in this window's memory. Before, nothing a host could call cleared them; `utils/commentDraftShelf`'s `resetCommentDraftShelf()` cleared only where the "Draft" marks go. A host that ends one person's session and starts another's in the same window could show the next person the last person's words.

```ts
import { resetCommentDrafts } from "@plannotator/ui/components/CommentPopover"; // also "@plannotator/ui/utils/commentDraftStore"

resetCommentDrafts(): void
restoreCommentDraft(draftKey: string, text: string, images?: ImageAttachment[], openedAt?: number): void // openedAt is new
commentDraftEpoch(): number
```

**What a host does on an in-place change of person:** call `resetCommentDrafts()`. No remount is needed for anything ui keeps. Also clear what the host keeps itself: its `CommentDraftHostContext` store (the global comment's server-kept draft), if it has one.

**What it clears, mounted or not:**
- every `CommentPopover` box's words and pictures (a comment on words, a picture region, a code line, an HTML page, a global comment), in memory or through the host store's `reset()` (below);
- every diagram part card's words (`DiagramComposer`), and a native diagram's comment and Ask AI editors' words (`NativeDiagramReview`);
- where each visible draft was (the shelf), and a mounted `Viewer`'s "Draft" marks and badges, at once;
- a box **open** at the reset: its words go from the screen, and what is typed next is kept as the new session's;
- a host-kept global draft's pending write (`CommentDraftHostContext`, written 400 ms after typing stops) is cancelled, including the write a box makes as it unmounts;
- `restoreCommentDraft` after a save that failed: words a box sent before the reset are not put back after it. A host that saves on its own can pass `openedAt`, the `commentDraftEpoch()` it read as its save began, for the same rule.

**Default:** nothing calls it, so plan review, annotate, code review and the Inbox keep their drafts exactly as before. The stores moved into `utils/commentDraftStore` (`commentBoxDrafts`, `diagramCardDrafts`); `restoreCommentDraft` and `hasCommentDraft` read and write the same store as before. `onCommentDraftsReset(listener)` is how ui's own parts hear of a reset.

Pinned by `components/commentDrafts.reset.test.tsx` (the same words, picture box and diagram part open empty after a reset; a mounted Viewer's Draft marks go; an open box empties and keeps what is typed next; the host global draft's write is cancelled; a failed save after a reset puts nothing back) and `components/diagram/NativeDiagramReview.reset.test.tsx` (the native diagram's comment and Ask AI editors).

## `configurePlannotatorUI({ commentDraftStore })`: the host keeps every comment box's unsent words (next ui release after 0.69.0; additive, opt-in, no core change)

`CommentDraftHostContext` (above, "Comment card: files, a host tool slot and a host-kept draft") is asked only for a global comment. This seam is for every box: a comment on words, a picture region, a code line, an HTML page, a global comment, and a diagram part's comment card. With a store installed, those boxes read and write their unsent words through it and the in-memory maps are not used. A native diagram's editors (`NativeDiagramReview`) keep their words per mount, not in this store.

```ts
import { configurePlannotatorUI, type CommentDraftStore, type StoredCommentDraft } from "@plannotator/ui/configure";

interface StoredCommentDraft { text: string; images: ImageAttachment[] }
interface CommentDraftStore {
  get(key: string): StoredCommentDraft | undefined;
  set(key: string, draft: StoredCommentDraft): void;
  delete(key: string): void;
  reset(): void;
}

configurePlannotatorUI({ commentDraftStore: store }); // null removes it; a second call replaces it (drafts are not moved)
```

- **Synchronous, and called often.** `set` runs on every change of the words or pictures (each keystroke) and when a box closes holding some; `get` runs at least twice as a box opens, again when its target changes, and once per visible draft as a `Viewer` mounts (`hasCommentDraft`). Keep the store cheap: a host that persists should write through to memory and debounce its own persistence. Nothing async is read in render.
- **A store that throws never breaks a box.** On a throw (a full local storage, a private window that refuses writes), ui warns once (`console.warn`, `[plannotator]`) and keeps that key's words in this window's memory until the next `resetCommentDrafts()`; typing goes on.
- **When `delete` and `reset` are called.** `delete` when the words are sent, discarded (the card's bin), taken by Ask AI or a spending extra action, or emptied; `reset` from `resetCommentDrafts()`, which still clears the in-memory maps and the marks too. A diagram card's draft is `{ text, images: [] }`, and a diagram card keeps a draft only with `commentCard` on, as before.
- **The payload is small.** `images` holds references only, `{ path, name, kind? }` (the uploaded file's path), never file bytes.
- **Keys** carry no document text: `comment:<hash>.<length>` for a comment box and `diagram:<hash>.<length>` for a diagram part's card. `<hash>` is a 53-bit hash (cyrb53, base 36) of the box's own in-memory key, and `<length>` that key's length in base 36; `commentDraftHostKey(kind, key)` in `utils/commentDraftStore` computes it. The in-memory key is the one the box used before: for words, the Viewer's draft scope (a file's path, the host's `sourceInfo`, else the document's first 120 characters), the selection's positions and the selected words; for a picture region, the picture's address and the box; for a diagram part, the draft scope, the diagram's line, the part's id, ends, kind and label. The same box on the same thing gets the same key across mounts and reloads. It is not encryption: the words of a short key could be found by trying candidates.
- **Keys are not unique across documents, people or versions.** Known cases: some keys name no document (a plan diff's `plan-diff:<index>:…`, an HTML page's global comment by its address); a code block's key is its block number, so after an edit above it a kept draft can show on another block (a diagram card's key holds its line, the same way); a selection's key holds its positions, so after an edit above it the draft is simply not found; two documents with no path and no `sourceInfo` and the same first 120 characters share a global comment's draft. So pass every `Viewer` a unique `sourceInfo` (a document id), and keep one store per document and per person on your side (the store is global, so namespace inside it by what the host knows is open).
- **Draft marks after a reload.** Where each "Draft" mark goes (the shelf) stays in this window's memory even with a host store: after a reload the words wait in the store and come back when the same words are selected again, but no mark shows until then.
- **Default:** none. Without a store every box keeps its words in this window's memory exactly as before; plan review, annotate, code review and the Inbox pass nothing. The Inbox keeps its server-kept global comment (`CommentDraftHostContext`) and its own reply drafts unchanged.

Pinned by `components/commentDrafts.reset.test.tsx` (words, a picture box and a diagram part: `set` under the key, nothing in memory, `get` on reopening, `delete` on Comment, Save and the bin; `reset` from `resetCommentDrafts()`; a store whose `set` or `get` throws).

## `Viewer` `imageRegionCreate`: picture comments a reader may see but not make (next ui release after 0.69.0; additive, opt-in, no core change)

`readOnly` and `answerOnly` already hand the large-picture view `LightboxRegionComments.canCreate: false`, but they take more off the page than a host whose readers comment on words but not on pictures can give up: `readOnly` turns the highlighter off (`selectionCommentsOn` false, so no marks on commented words and no selection toolbar), and `answerOnly` also drops the document actions (Copy, Global comment) and the annotation header. `imageRegionCreate` turns off making picture comments alone. It is a `Viewer` prop next to `imageRegionComments`, as the lightbox's own switch is a field (`canCreate`) on its `regions`.

```tsx
imageRegionCreate?: boolean // default true

<Viewer imageRegionComments imageRegionCreate={false} … />
// the Viewer passes: canCreate: !readOnly && !answerOnly && imageRegionCreate
```

- **What shows:** every comment box on the picture, the count button and the list of comments; a card in the list picks its box, and a box picks its card. Edit and Delete on a card follow `onEditAnnotation` / `onDeleteAnnotation` as before (a host that wants them off withholds them; under `readOnly` or `answerOnly` they are off).
- **What does not:** the Move | Region switch (`RegionToolStrip` draws only the count without `canDraw`), so a drag on the picture moves it and never draws a box; Enter on the stage draws nothing; the empty list says "No comments on this image".
- **Keyboard:** nothing Tab reaches is disabled or makes a comment.
- **The rest of the page is untouched:** marks on commented words, the selection toolbar and comment box, Copy, the header.
- **It only turns creating off:** `true` never turns it on under `readOnly` or `answerOnly`, which keep doing what they did.
- **Default:** absent or true, exactly as before.

Pinned by `components/Viewer.imageRegionsReadOnly.test.tsx` (`imageRegionCreate={false}` with comments on words on: a word comment is made and marked, Copy is there, the picture view has boxes and a pickable list and no Region tool; `readOnly`; the default keeps the tool).

## A mark before the author's name: `commentCard: { bylineMark }`, `AnnotationCardByline` `lead`, `AnnotationCard` `bylineLead` (ui 0.70.1; additive, opt-in, no core change)

A host could not tell, on a card's "author · time" line, who wrote a comment beyond the name (an agent's icon beside an agent's comment, say).

- **New `CommentCardLayout.bylineMark?: (who: BylineWho) => React.ReactNode`**, beside `pane`, `foot` and `bounds`: `configurePlannotatorUI({ commentCard: { bylineMark: (who) => who.annotation?.source === 'my-agent' ? <AgentIcon /> : null } })`. Like the other layout fields it lives in the `commentCard` object, so passing it turns the comment card on too.
- **`BylineWho`** (exported from `@plannotator/ui/configure`): `{ author?, isMe, annotation?: Annotation, codeAnnotation?: CodeAnnotation }`. A reply is an `Annotation` whose `inReplyTo` is set, so there is no separate reply field; `annotation` is on every comment and reply card (`AnnotationCard`, so the panel's threads and the cards beside the words, and the contents rail's card), `codeAnnotation` on the panel's code card, neither on a line a host draws itself.
- **New `lead?: React.ReactNode` on `AnnotationCardByline`** (import it from `@plannotator/ui/components/AnnotationCardParts`; `@plannotator/ui/components/AnnotationPanel` re-exports it), for reply rows a host draws itself, and **`bylineLead?: React.ReactNode` on `AnnotationCard`**, passed to its header line. Precedence: the prop, then `bylineMark`, then nothing.
- **What draws:** the node, first in the line, in `[data-annotation-byline-mark]`: a 12 x 12 px box (`size-3`), `flex-none`, centred, 4 px (`mr-1`) to the name, `aria-hidden` (the name says who it is), with `-my-1` so it never makes the 10 px line taller; the words, their classes and the line's own classes are unchanged.
- **Nothing drawn, no box at all:** a null, undefined, false or empty result; a function that throws (caught); and a line without an author (the time alone; the function is not asked).
- **Read when a line renders:** a host that sets it after cards are drawn sees it on their next render.
- **A host that passes nothing sees no change.** Plannotator's apps and Inbox pass none of these.

Pinned by `components/AnnotationCardByline.mark.dom.test.tsx` (no option: no box; the option on a first comment, a threaded reply and a code card, before the name, in the box, the line's words and classes unchanged; null, undefined, false and a throw: the same markup as with none; `lead` absent, present, without an author, and over the option; `AnnotationCard`'s `bylineLead`). happy-dom lays nothing out, so the line's height is pinned by its classes, not measured in pixels.

## Native diagrams with the host's own comment cards (ui 0.70.1; additive, opt-in, no core change)

For a host app that turns on native diagram review (`NativeDiagramProvider`, the `plannotator-diagram` fence) and shows comments as its own cards beside the page, never as notes inside the drawing. Six `Viewer` props and one finder. A host that passes none of them gets exactly today's markup and behaviour; Plannotator passes none. The one change every host gets is an inert attribute: each comment pin now also carries `data-native-comment="<annotation id>"` (nothing in the package reads it).

- **Find a comment's pin: `nativeDiagramPinInContainer(container, commentId): HTMLElement | null`**, exported from `@plannotator/ui/components/diagram`, and from the light `@plannotator/ui/components/diagram/diagramMarks` for boot code: that path imports none of the diagram engine, the renderer or the viewer (the barrel brings all of them). The first pin for that comment in `container`, or null while the drawing is not drawn, when the comment's part is gone, or when its part has no pin in the frame. Use the page for the inline drawing and the pop-out (`[data-diagram-popout]`) for the drawing opened large. For `CommentsBeside`'s `marksOf`: `(c, id) => { const pin = nativeDiagramPinInContainer(c, id); return pin ? [pin] : []; }`, after the text finder.
- **`onNativeDiagramPinsMove?: (blockId: string, view: 'inline' | 'popout') => void`.** Pins move inside the frame without the page scrolling: on a pan, a zoom, a fit, the drawing laid out again (a theme change), a frame resize, a pin added or gone, and when the pop-out opens. It is called at most once an animation frame, after the pins have moved, with the fence's block id and which drawing moved. When the pop-out closes it is called once with `'inline'`. Re-measure your cards in it. It is never called when absent.
- **`nativeDiagramNotes?: 'frame' | 'host'`** (default `'frame'`: today). With `'host'`, no note and no comment editor ever opens inside the drawing:
  - A pin press (mouse, touch, or Enter/Space on the focused pin, which is still a button named "Comment N on Part") calls `onSelectAnnotation(id)` with that comment's id, outlines the pin (`aria-pressed="true"` in place of `aria-expanded`), lights its part and pans to it. Pressed again, it calls `onSelectAnnotation(null)`.
  - A `selectedAnnotationId` the host sets does the same: outlines, lights, pans, opens nothing. A `selectedAnnotationId` that is null or names a comment not on this drawing lets go of the pin.
  - A part's card (its title, summary, references, your `diagramPartActions`, Ask AI) still opens on a click. A part with no references and no summary, where the card would offer nothing but Comment (no `onAskAI`, no `diagramPartActions`), skips the card: its click hands the part to your composer at once. Its Comment hands the part to the host through `onHostDraft` (`intent: 'compose'`, the annotation to save with its `diagramAnchor` and `blockId`), or through `onNativeDiagramHostDraft` when there is no `onHostDraft`. Without either there is no Comment. The part stays lit while the host's box is open, until the host calls the draft's `cancel()` (the person dropped it, or after the save, as for every `HostDraft`), or until an annotation with the draft's id arrives in `annotations`. A `cancel` from a draft that a newer draft replaced does nothing.
  - Edit, Delete and replies are the host's, in its cards.
  - The pop-out follows the same rule. Show your cards there with `renderNativeDiagramAside`.
- **`nativeDiagramMatch?: (comment: { annotation; anchor; blockId }, blocks: readonly NativeDiagramFence[]) => string | undefined`.** Today a native comment belongs to the fence whose positional id (`block-N`) equals its `blockId`, so a fence inserted above moves comments to the wrong fence or orphans them. With this prop, the `Viewer` calls the function once per comment whose `diagramAnchor.family` is `'plannotator-diagram'`, with its stored anchor and `blockId` and the page's current native fences in document order (`{ blockId, specId }`, where `specId` is the JSON's own `id` and is undefined when the source does not parse). The fence list is built once when `blocks` changes. Return a `blockId` from that list, or undefined. Each comment gets one answer, so it is never drawn on two fences; if two fences share a spec id, return the one you want (for example the first). A comment with no fence (undefined, or an id not in the list) is drawn nowhere and reported unanchored through `onRestoreReport`. Absent: `blockId` equality, as before. `nativeDiagramSpecId(source)` (same export path) reads a spec's id the same way.
- **`nativeDiagramPopoutContainer?: HTMLElement | null`.** Where a fence's pop-out portals. Absent: `document.body`. Pass the element your theme is scoped to: the drawing reads its palette from its ancestors.
- **`renderNativeDiagramAside?: (ctx: { blockId; specId?; close }) => ReactNode`.** Your own column beside the drawing in the pop-out. It is 320 px wide to the right of the canvas, with its own scroll, and the canvas takes the rest. In a window 640 px wide or less it sits under the canvas, at most 45% of the height. `close()` closes the pop-out. It is drawn only while the pop-out is open. Absent, or null returned: the pop-out is the drawing alone, with today's markup (`.ndr-expanded` with one child).
- **`onNativeDiagramHostDraft?: (draft: HostDraft | null) => void`.** Host drafts for native diagram parts only. `onHostDraft` makes the host the composer for the whole page: the Viewer's selection toolbar, comment box, Global comment and code-block toolbars all go. With this prop instead, and `nativeDiagramNotes: 'host'`, a part's Comment hands its draft here (the same `HostDraft` `onHostDraft` would get), and the rest of the page keeps the Viewer's own comment box as with no host composer. When `onHostDraft` is also set, it keeps today's behaviour and gets every draft, the parts' included; this prop is then ignored, so a draft never goes to two places. Ignored with `'frame'` notes (the drawing keeps its own editor), and when authoring is off (`readOnly`, `answerOnly`, `commentsReadOnly`: no Comment). Absent: today.

`NativeDiagramBlock` takes the same options as `match` (a boolean per fence; the `Viewer` builds it from `nativeDiagramMatch`), `notes`, `onPinsMove(view)`, `popoutContainer` and `renderExpandedAside(close)`. `NativeDiagramReview` takes `notes` and `onPinsMove()`.

- **`diagramPartActions?: NativeDiagramBlockPartAction[]`** (Viewer; `partActions` on `NativeDiagramBlock` and `NativeDiagramReview`). Your own actions on a native diagram's part, in its card after Comment: `{ label, icon, iconOnly?, relatedSurface?, onPart(scope) }`, where `scope` is the part as `onAskAI`'s context names it (`label`, `text`, `diagramScope`, `detail`) plus the part, the drawing's title and asset id. A press runs it and closes the card and the pop-out, unless `relatedSurface` names a surface the action opens over the drawing. With these the Viewer offers the document's `onAskAI` on no diagram (`onAskDiagramAI` still goes through). The Inbox passes its thread's Reply (quote the part into the reply box) and Side.
- **`nativeDiagramPoster?: boolean`** (Viewer; `poster` on `NativeDiagramBlock`, `poster(): void` on `NativeDiagramReview`). On the page the drawing is a poster: the whole drawing as one clean picture fitted to the column (at most `min(65vh, 32rem)` tall), with no zoom strip, badges, part targets, pins, "Open latest" or card on it. The whole picture is one button named "Expand diagram" (Enter and Space press it) that opens the pop-out, where all of the drawing's work happens. Absent: the interactive frame. The Inbox passes it for drawings in a thread.
- **`nativeDiagramCompactCard?: boolean`** (Viewer; `compactCard` on `NativeDiagramBlock` and `NativeDiagramReview`). A part's card is a small popover: the part's title on one line, its references as links (a file reference calls `onOpenFile`; a link or a file with a URL opens it), and the card's actions as icons named by their words (your `diagramPartActions`, then Comment, then Ask AI). No summary, no big buttons, no close button (Escape or a press elsewhere closes it). A part with no references and no summary gets the same card, not its editor at once. Absent: the full card. The Inbox passes it for drawings in a thread.
- Chrome (no option): the zoom strip is 28 px, shows while the pointer is over the frame or the keyboard is in it, always where a finger may be used (`(hover: none), (any-pointer: coarse)`: phones and touchscreen laptops) and after a finger's press on the frame, and holds "Expand diagram" (`NativeDiagramReview`'s `onExpand`; `DiagramCanvas`'s `stripEnd`). Hidden, it takes no pointer; the keyboard still reaches it and shows it. A part's reference badge is a 6 px dot below 60% zoom, its count in the part's name. A part with no references and no summary, clicked with a mouse or the keyboard, opens its comment editor on one click, named by the part's title, with the card's other actions (yours, Ask AI) as icons in its row; with a host composer it hands itself to that composer only when the card would offer nothing but Comment (above). Under a finger (a phone's coarse pointer, or a touch press) the card opens as before, so a tap never raises the keyboard.

### Host recipe

```tsx
import { NativeDiagramProvider } from "@plannotator/ui/components/diagram/NativeDiagramProvider";
import { nativeDiagramSpecId } from "@plannotator/ui/components/diagram";
import { nativeDiagramPinInContainer } from "@plannotator/ui/components/diagram/diagramMarks"; // light: no engine

// Saving: store annotation.diagramAnchor and annotation.blockId exactly as given (the anchor's `point` must survive),
// plus the spec id of the fence it was made on: nativeDiagramSpecId(block.content).
<NativeDiagramProvider>
  <Viewer
    {...props}
    onHostDraft={openMyComposer}            // new comments: call draft.cancel() on drop and after the save
                                            // (or onNativeDiagramHostDraft: diagram parts only, the page keeps its box)
    nativeDiagramNotes="host"
    selectedAnnotationId={selectedId}
    onSelectAnnotation={setSelectedId}      // a pin press selects your card
    nativeDiagramMatch={({ annotation }, fences) => // inline is safe; asked again each render, so keep it cheap
      fences.find((f) => f.specId === mySpecIdFor(annotation.id))?.blockId}
    onNativeDiagramPinsMove={() => realignCards()}
    nativeDiagramPopoutContainer={themeRoot}
    renderNativeDiagramAside={({ blockId }) => <MyCards blockId={blockId} />}
  />
</NativeDiagramProvider>

// Card alignment: CommentsBeside marksOf, or your own code:
const pin = nativeDiagramPinInContainer(page, annotationId); // null: no pin to sit beside
```

Pinned by `components/diagram/NativeDiagramReview.hostSeams.test.tsx`: the finder by id, with null for a gone part or an unknown id; pins-move once after drawing, once for several pans in a frame, not for a render that moved nothing, `'popout'` in the pop-out and `'inline'` on close; host notes: a pin press selects by id and opens nothing, the host's selection lights and lets go, no Comment without a host composer, a drafted part lit until `cancel()` or the add; fence matching by spec id, with one fence per comment and the rest unanchored; the pop-out in the host's element; the aside beside the drawing with its fence and `close`. Each option has a matching "absent" test: today's note with Edit and pin markup, `blockId` matching, the pop-out in the body, and the pop-out with no column. `components/Viewer.nativeDiagramHostDraft.test.tsx` pins `onNativeDiagramHostDraft`: a part's draft goes to it while a text selection still gets the Viewer's comment box; with `onHostDraft` too, only `onHostDraft` gets the draft; nothing under `commentsReadOnly` or with frame notes; absent, no Comment on a part. `components/diagram/diagramMarks.light.test.ts` pins the light subpath: listed in `exports`, both finders there, and a bundle of it holds `diagramMarks.ts` and `comments/paintedMarks.ts` only.

## `Viewer` `commentsReadOnly`: a page and its comments a reader may see but not comment on (ui 0.70.1; additive, opt-in, no core change)

For a host app whose readers may read a page and every comment on it, but may not comment (view-only). No earlier prop gives exactly that:

- `readOnly` turns the highlighter off, so the marks of existing comments go and their cards read "Unanchored", and it also locks question cards and checkboxes.
- `answerOnly` turns the highlighter off as well (without `textComments`), and drops Copy and the annotation header.
- `onHostDraft` still starts comments (it hands each one to the host), and on a touch screen it stops painting a selection, which ends selecting for copying.
- `imageRegionCreate={false}` turns off picture regions only; every other way to comment stays.

```tsx
commentsReadOnly?: boolean // default false

<Viewer commentsReadOnly annotations={saved} onSelectAnnotation={pick} … />
```

**Off, every way to start a comment:**

- The text selection toolbar offers no Comment, Delete, Quick label or 👍. A typed key does not open a comment box and Alt+digit applies no label. The host's `mode` does not act on a selection: Comment opens no box, Redline deletes nothing and Quick label opens no picker. Every selection gets the toolbar that Select mode gives.
- Click-a-word, pinpoint, the code-block hover toolbar and its label picker, and Vim are off.
- The Global comment and Attachments buttons are not drawn. `ViewerHandle.openGlobalComment` and `ViewerHandle.reopenComment` return false.
- Picture regions are off, as with `imageRegionCreate={false}`: the large picture view has no Move | Region switch, and a drag on the picture draws nothing.
- Diagram parts are off. A Mermaid or Graphviz part opens no composer. A native diagram part's card has no Comment, and nothing is held for the host.
- An html block (`htmlEmbeds.annotate`) has no pen. Its frame stays read-only, so its comments still draw and can be picked.
- The annotation header (the mode and input-method switches) is not drawn. With `onHostDraft`, no draft goes to the host.

**Off, changing existing comments from cards the package draws:** a card in the picture view's comment list has no Edit or Delete. A native diagram's saved note has no Edit or Delete. No package-drawn card in the `Viewer` has Reply.

**Kept, exactly as before:**

- The marks of existing comments. A click on a mark calls `onSelectAnnotation`.
- Text selection, with a toolbar of Copy and Cancel. The Copy button is drawn on desktop too, because it is the only action. Ctrl+C or Cmd+C copies, as before. The host's `selectionActions` and `onSide` stay on this toolbar: the package makes no annotation from them.
- The document's Copy button.
- Question cards and checkboxes. They follow `readOnly` only, so they answer and tick as they do today.
- Links, opening a linked or code file, the table popout, diagram zoom and pan, and a native diagram's references. Opening a picture large, with its comment boxes and its list. A card in that list picks its box.

**Ask AI:** the text, code-block and picture composers are not drawn, so their Ask AI goes with them. On diagrams, `onAskAI` is withheld, as under `readOnly`. `onAskDiagramAI` stays: it is the host's question about a native diagram and makes no annotation.

**With the other props:**

- `readOnly` wins: with both props, the page is plain read-only, with no marks.
- With `answerOnly`, `answerOnly` still keeps the document actions off, and the marks are drawn.
- `textComments`, `textDeletions` and `questionTextComments` start nothing under this prop.
- `imageRegionCreate` cannot turn creating back on.

**What the host still owns:** these are drawn by the host, not by the `Viewer`. Configure each for the reader:

- `AnnotationPanel` and the cards beside the document: pass `readOnly`, or leave out `onEdit` and `onDelete`. Leave reply controls out of `renderCardFooter`.
- `CodeFilePopout` and `HtmlViewer` for a raw HTML document: leave out `onAddAnnotation`, or pass `readOnly`.

**Inside:** there is one derived set of flags near the top of `Viewer`, and the existing gates read them:

- `authoringOff = readOnly || answerOnly || commentsReadOnly`.
- `selectionCommentsOn = (!authoringOff || textCommentsOnly) && !commentsReadOnly`.
- `commentsLocked = commentsReadOnly && !readOnly`.
- `selectionMarksOn = selectionCommentsOn || commentsLocked`.

The highlighter runs on `selectionMarksOn`. While `commentsLocked` is true, the highlighter gets mode `'selection'`, no `onAddAnnotation` and no draft shelf. The selection toolbar draws on `selectionMarksOn` and gets the new `AnnotationToolbar` prop `commentsReadOnly`. That prop removes Delete, Comment, labels and 👍, type-to-comment and Alt+digit. It keeps Copy, the host's actions, `onSide` and Cancel. With only Cancel left, the toolbar is not drawn. `HtmlEmbedBlock` gets the same prop, which hides its pen. Without the prop, each flag has the value it had before.

**Default:** absent or false, the markup and behaviour are exactly as before. A one-off comparison rendered main's `Viewer` and `AnnotationToolbar` and this branch's, with no prop: the page with a restored mark and the selection toolbar were byte-identical, apart from React ids and the random pending-highlight id.

Pinned by `components/Viewer.commentsReadOnly.test.tsx`:

- A selection gets Copy and Cancel only, with the host in Comment mode, after a typed key and after Alt+1. Redline deletes nothing.
- A mark stays and a click picks it. `reopenComment` says no.
- There is no Global comment or Attachments button, and Copy stays.
- The picture view has its boxes and its list, no Region tool, and no Edit or Delete on its card.
- A question still answers and a checkbox still ticks.
- An html block has no pen.
- `commentsReadOnly={false}` renders the same markup as no prop.
- Without the prop, the selection gets Comment.

Also pinned by `components/Viewer.commentsReadOnly.diagrams.test.tsx`: a Mermaid part opens no composer. A native diagram part has no Comment, and its saved note has no Edit or Delete. Each of these tests also checks the case without the prop.

## `configurePlannotatorUI({ globalCommentLabels })`: a host's words for a global comment (ui 0.70.1; additive, opt-in, no core change)

The words for a whole-page ("global") comment were written into the components. A host app that names it differently, or shows another language, could not change them.

```ts
import { configurePlannotatorUI, type GlobalCommentLabels } from "@plannotator/ui/configure";

interface GlobalCommentLabels { type?: string; label?: string; addTitle?: string; placeholder?: string }

configurePlannotatorUI({ globalCommentLabels: { type: "Page", label: "Page note", addTitle: "Add a page note", placeholder: "Write a page note…" } });
```

| Key | Today's words | Where they show |
| --- | --- | --- |
| `type` | "Global" | The type word on a global comment's card: `AnnotationPanel`'s card, `AnnotationCard`, the contents rail's mark card. The start of a contents-rail mark's accessible name ("Global: …"). Rail and card use the same word. |
| `label` | "Global comment" / "Global Comment" | The `Viewer` toolbar button's words (full label mode). The comment box's heading: the popover and dialog header ("Global Comment") and the comment card's top line ("Global comment"). The box's `aria-label` (dialog and card). One key, because these are the same words in a different case. |
| `addTitle` | "Add global comment" | The hover `title` of the global-comment button in `Viewer` and `HtmlViewer`. |
| `placeholder` | "Add a global comment…" (card) / "Add a global comment..." (popover, dialog) | The empty box's placeholder. |

- **Strings only, shown as given.** Pass final, already-translated text. No nodes. The host's text replaces the words as they are; ui does not change its case.
- **A missing key, an empty string or a string of spaces keeps today's words** at that place.
- **Read at each render** (`utils/globalCommentLabels`), as the other configure options are. A mounted surface shows new words on its next render.
- **Print.** `print.css` hides the toolbar button by today's title (`button[title="Add global comment"]`). When a host sets `addTitle`, the button also gets `data-print-hide`, which `print.css` already hides. Without `addTitle`, the button does not get the attribute.
- **Not changed:** a comment on words, the `Viewer`'s short label ("Comment") and the `HtmlViewer` button's visible "Comment". Export text ("General feedback", "general note" in `utils/parser.ts`), share links, and every agent-facing text (`planAgentInstructions.ts`, `reviewAgentInstructions.ts`, `annotateAgentInstructions.ts`) never read these keys. A `CommentPopover` `headerText` prop still wins over `label` for the heading in the popover and the dialog; the card look uses `label`.
- **Default:** none. With the option absent, the DOM is byte-identical everywhere. Plannotator's plan review, annotate, code review and the Inbox pass nothing.

Pinned by `components/GlobalCommentLabels.test.tsx` (each place with the host's words and with today's; the rail and the card chip with the same `type` word; aria-labels; an empty or blank key, and `{}`, leave each surface byte-identical; a comment on words unchanged).

## The diagram camera moves like a canvas (next ui release; behaviour change for every `DiagramCanvas`, additive API)

- **Wheel (behaviour change).** `wheelZoom="always"` (a pop-out, a diagram file): a two-finger scroll or a plain wheel now PANS on both axes; it no longer zooms. A pinch and Ctrl/Cmd+wheel zoom about the pointer everywhere, with the image viewer's gain and per-event cap (`wheelZoomFactor`: twenty small pinch events give x2.2, was x1.17; one Ctrl+notch is x1.28). `"modifier"` (inline in a page): a vertical wheel still scrolls the page; a sideways swipe now pans the drawing. Inline, one wheel gesture keeps the meaning it started with until 250 ms after its last event that agreed with it (the image viewer's `WHEEL_LATCH_MS`), so a diagonal page scroll never nudges the drawing; a run of clearly opposite events (2:1, for 3 events or 80 ms) switches it, so a momentum tail never holds a swipe or a scroll the other way. Inline, an event that cannot be cancelled is the page's; in the pop-out it still pans (it is just not prevented). Rules: `components/diagram/diagramCamera.ts` (`wheelIntent`, `latchedWheelIntent`).
- **Bounds, easing, coast.** At rest a drawing that fits stays whole in the frame, and a larger one leaves at most a quarter of the frame empty past its edge (a stretch past that, a spring back on release; a reveal may put it further, keeping at least min(120 px, half the drawing) in the frame on each axis, and every rest keeps that much in sight; a note making room moves it exactly as far as its part needs and is exempt while the note is open; the next drag brings it back 1:1, resting where the hand lets go; a resize or a new drawing size springs it back inside the bounds, after the hand lets go if one is on it). Fit, the zoom buttons, `+` `-` `0`, the arrow keys, `panIntoView` and the double tap ease for 180 ms (`easeOutCubic`) and stop on any new input; a drag, a wheel and a pinch stay 1:1. A press that stops a move and lifts without dragging lets the camera rest (a wheel's stretch springs back); one that catches a coast faster than 0.15 px/ms only stops it (no click); in the coast's slower tail it stops it and is a click too. A released drag or one-finger pan coasts briefly: at most 400 px and at most the frame's width, judged at the lift's own `timeStamp`. Under `prefers-reduced-motion: reduce`: no ease, no coast. An unmount stops any ease or coast.
- **Transform off React.** The wrapper's transform is written straight to the element (React no longer sets it). `DiagramCanvas` `liveOverlay` (opt-in): React renders the overlay only at rest; the overlay follows through `DiagramCanvasHandle.subscribe`. `handle.viewport` is now always the live view. Absent (Mermaid, Graphviz): the overlay renders on every move, as before.
- **New, opt-in:** `DiagramCanvas` `onDoubleClickElement(element)` (a mouse's or pen's double click on a part; one on empty space fits; a finger's second tap on a part stays a tap); `DiagramCanvasHandle.zoomToBox`; `useDiagramViewport`'s sixth argument `{ wrapperRef, commitAtRest }` and its new members (`view`, `zoomStep`, `panStep`, `zoomToBox`, `interrupt` (says what it stopped), `release(samples, at?)`, `wheelPan`, `wheelZoom`, `subscribe`). `zoomBy` stays a hand-made, instant zoom. `NativeDiagramReview` `onCancelRequest` (with `onRequestComment`): the part a double click's own first click handed to the host was let go (only that hand-off; a draft of the part open before the double click is never let go); `NativeDiagramBlock` reports it as `onHostDraft(null)`. A host may get `onHostDraft(null)` for a diagram draft while its box holds words, and decides what its box does: the Inbox's document surface only forgets the draft, so its composer stays open with any words. Absent: a double click on such a part does not zoom.
- **Native viewer** (`NativeDiagramReview`, passes `liveOverlay`): `pointer` cursor and a faint fill over a part under a mouse (no outline; never on touch or while panning); a double click on a part zooms to it at a readable size and closes what its first click opened when it is empty (the card, the empty editor, or the draft handed to a host's composer); an editor or question holding words stays open. On empty space it fits. The Mermaid canvas gets no hover targeting.
- **Words.** The canvas's `aria-label` under `always` no longer says the wheel zooms ("pinch or plus and minus to zoom"); the native viewer's says "Drag, scroll or use arrow keys to pan. Pinch or use plus and minus to zoom." outside a page.

Pinned by `components/diagram/diagramCamera.test.ts`, `components/diagram/DiagramCanvas.motion.test.tsx` and `components/DiagramBlock.anchor.test.tsx` (the wheel). Tests that check where a Fit or zoom step lands ask for reduced motion (happy-dom's `settings.device.prefersReducedMotion`).

## `CodeAnnotation.guideProse`: comments on a Guided Review's prose (next ui release; additive, no core change)

- **`CodeAnnotation.guideProse?: GuideProseAnchor`** (`types`): code review sets it on a global comment (`scope: 'general'`) made by selecting words in a Guided Review's overview or chapter text: `originalText`, optional `chapterIndex` (the chapter's 0-based place in reading order; absent for the overview) and `chapter` (its title, for headings), optional web-highlighter positions. Hosts that never set it see no change.

## Ask AI: the session or a separate provider (next ui release; additive, no core change)

Plannotator's servers now list the SDK providers after the `session-bridge` provider instead of hiding them (#4693); code review (not in this package) offers them as a per-review choice. A host whose backend lists no bridge sees no change.

- **`AIResponse.providerId?` / `model?`** (`types`): `useAIChat` records the provider id (and model) each question was asked of; `aiChatPersistence` keeps them across a reload.
- **`useAIProviderConfig({ pagePickKey })`**: optional `sessionStorage` key for a provider picked with `applyConfigChange(..., { persist: false })`, so a reload keeps it. A model pick on such a provider saves only that provider's preferred model, never the provider as the default. Absent: as before.
- **`useAIProviderActivation`**: the returned function takes an optional `{ picked: true }`. When the `providers` option lists a bridge, a non-bridge id is activated only with it. Hosts whose list has no bridge see no change.
- **`useAIChat().resetSession()`** (a provider or model switch) also settles every busy "Ask this session" answer still offering its choice: its `error` becomes `NOT_SENT_TO_SESSION` ("Not sent to the session", exported) and its `errorCode` `SESSION_ASK_ERROR_CODES.notSent` (`'not_sent'`, new, panel-only), so `SessionAskActions` shows no Wait / Interrupt for it and `sessionAskErrorTone` reads it muted. Nothing is sent to the server for it. `hasPendingBusyChoice` is then false.
- **`OptionPicker`**: new optional `disabled`; a menu open when it becomes disabled closes and stays closed.

## Questions: `Goal:`, `Assumes:` and "Not true?" (next ui release; additive, core's export map unchanged)

- **Two optional contract lines** (`@plannotator/core/question-block`): `Goal: <one line>` (`ParsedQuestion.goal`, cut at `MAX_QUESTION_GOAL_CHARS`, 300) and `Assumes: a; b; c` (`ParsedQuestion.assumes`: split on `;` outside inline code and web addresses, trimmed, empties and repeats dropped, the first `MAX_QUESTION_ASSUMPTIONS` (3) kept, each cut at `MAX_QUESTION_ASSUMPTION_CHARS`, 200). Read only with contract lines on (the Inbox); with them off (plan review, annotate) both stay context as before. Neither changes a question's key. A block without them parses exactly as before.
- **The card** (`QuestionBlock`): a Goal badge row (first of the badge rows, under the question and its context) when the block has `Goal:`; no row without one. Under Why ("Assumes:" for screen readers), each assumption with a "Not true?" control: pressing it adds the line `Not true: <assumption>` to the question's note (and opens the note); pressing again takes that one line out (the last matching one). The note is the only record: a line deleted by hand un-presses the control. The control's accessible name is "Not true" pressed or not (`aria-pressed` carries the state, `aria-describedby` names the assumption). With no pick, the control makes the same note-only answer that typing the line into Add note makes. A read-only card shows the assumptions as text, marking the ones its sent note names.
- **No "You asked"** (the owner, 2026-12-09): the card draws no line quoting the person's first message, and there is no seam for one (the unreleased `QuestionAskedContext`, `youAskedLine`, `plainWords` and `questionIsWeighty` are gone before any release). `components/blocks/QuestionGoal` exports the "Not true?" note helpers (`notTrueLine`, `isMarkedNotTrue`, `toggleNotTrue`) and the assumptions list.

Pinned by `components/blocks/QuestionGoal.test.tsx` and core's `question-block.goal-assumes.test.ts`.

## Questions: the grouped card and `Details:` (next ui release; the owner's layout, 2026-12-09)

- **`QuestionBlock`** draws a question with Goal, Stakes, `Stopped:`, `Holds up:`, `Shows:` or `Details:` as: the question; its context (under the question, as before); badge rows (`components/blocks/QuestionGroups`: Goal only when the block has `Goal:`, Stakes with "Can't be undone" at its end, Stopped, Holds up; each a raised badge with an icon, `QUESTION_BADGE_ICONS`, Stakes a target; a card under 30rem wide puts each badge above its text); "Your options" and the choices, with Why and the assumptions under the one recommended choice (a bulb); "Based on" at the bottom only when there are previews (`Shows:`) or a `Details:` fold. A question with none of these draws as before. The icons are Pierre path data in `components/blocks/questionIcons` (`@plannotator/ui` does not depend on `@pierre/icons`).
- **core `ParsedQuestion`** gains optional `details { summary, body }` and `waits` (`Stopped:` / `Holds up:`), both additive: the lines stay in `context` for readers that do not draw them.

Pinned by `components/blocks/QuestionGroups.test.tsx` and core's `question-block.details.test.ts`.

## Questions: the first "Based on" picture can be drawn large (next ui release; additive, off by default)

- **`QuestionLooksLead`** (a context exported from `components/blocks/QuestionLooks`, default `false`): when a host provides `true`, the first listed look, if it is a picture or a recording, gets `data-question-look-lead` on its `<li>`, and a recording draws its first frame (`<video preload="metadata">`) in the preview. The host sizes it with CSS. Without the provider nothing changes.


## `ImageLightbox`: its keys are heard from the moment it shows (next ui release; every host, no API change)

- The key listener is installed in a layout effect. Before, an Escape between the first paint and the passive effect (the chunk's first arrival) reached the page under the picture. Pinned by `components/ImageLightbox.single.test.tsx`.

## Questions: the ledger card's state as an icon, and a heading tool (next ui release; additive)

- **`layout: 'ledger'`** (the Inbox) draws Open, Answered and Skipped as icons (`QuestionStatusIcon`, exported, with the word as tooltip and `sr-only` text). Settled keeps its word. Every other layout is unchanged.
- **`QuestionStatusLabel`** gains **`mark?: 'open' | 'picked' | 'answered' | 'skipped'`**: in the ledger layout a host's own label is drawn as that icon. Absent, the label stays words.
- **`QuestionFootTools`** gains **`heading?`**: a tool drawn after the state at the card's top right. Absent, nothing is drawn.

## Code fences: with a `codeHighlightWorker`, a fence on screen waits for it too (next ui release; no API change)

- Only for a host that passes both `deferOffscreenCodeHighlight` and `codeHighlightWorker`. Before, a fence near the screen whose markup was not back was tokenized on the page; now it shows its plain text (same characters, same lines) until the worker answers. **The worker must always answer**: a promise that never settles leaves the fence plain; `null` has the page highlight it.
- Markup made once is kept (200 fences, 2 million characters, least recently used out first), so a fence drawn again is never plain. While a fence's text grows or its theme changes, the text that did not change keeps its colours until the new ones are in.
- A swap waits while the person selects or presses in the fence, or has a comment box or toolbar open on it.
- Every comment highlight inside a fence is put back after a swap by `hooks/useCodeMarksAcrossSwaps`, also one a restore painted by its text search. A new comment inside a fence is saved with `startMeta`/`endMeta` counted from the `<code>` element instead of a token's `<span>` (same shape; comments saved before restore as they did).

## Picture comments: one Comment tool, and pins (next ui and core release; every host with `imageRegionComments`)

- **The Move | Region switch is now one Comment button** (`ImageCommentTools` replaces `RegionToolStrip`; `HandIcon` and `RegionIcon` are gone, `components/CommentPinIcon` is new): in the viewer's header on a desktop, at the image's foot on a phone. The count shows once any image of the viewer has comments.
- **A click pins a spot.** The annotation is the same `imageRegion` with a box of 1 × 1 pixel, so stores and validators need nothing new. `@plannotator/core/image-region` adds `isImagePin` and `imageRegionTitle` ("Pin 1", "Region 2 · 356 × 486 px"), and `imageRegionNumbers` moved there (`components/ImageRegions` still exports it); a pin's location line reads `Point: x=812 y=344 (of W×H)` in place of `Region: …`. Release core with ui.
- **`ImageZoomStage` with `drawing`**: a press that goes nowhere ends as `onDraw({ box: { w: 1, h: 1, … }, phase: 'end' })`. It used to be a tap.
- **A host's `exportLocation`** now prints on a picture comment too, over its `Image:` line. A host that sets none sees no change.
- **`LightboxRegionComments`**, additive: `cardFoot(id)` draws under a comment's card in the drawer (its save failed, say), `wholeImage(writtenSrc)` lists comments on the whole image in the drawer and the count, `notice` is a line over the image's foot.

## Long lines wrap by themselves; a grid's rows stay whole (next ui release; every host, one export replaced)

- **Fences and code documents (`CodeBlock`, the plan diff's fences).** One aligned row used to stop the whole block wrapping (`data-keep-layout`, `codeBlockKeepsLayout`; both are gone). Now every line wraps and the `<code>` is at least as wide as its widest grid row (a diagram, aligned columns), set as an inline `min-width`; a narrower view scrolls sideways to it. `utils/codeHighlight` exports `alignedColumns(content, tabSize?)` and `codeBlockStyle(content)`. A host's own copy of the `[data-keep-layout]` rule can go.
- **`CodeFilePopout`** wraps the same way, and opens at its line without sliding sideways. `CodeFileView` is unchanged.

## Code clear of its buttons on a touch screen (next ui release; every host, CSS only)

- Under `(hover: none)` a code block's lines wrap before its Copy, and a block that scrolls sideways starts under it (`theme.css`; `codeBlockStyle` also returns `--code-columns`). A `CodeBlockFrame` host whose tools are wider than 148px sets `--code-corner` on the block's `pre`. A screen with a mouse draws as before.
