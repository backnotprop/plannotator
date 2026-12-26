import { setImageSrcResolver, type ImageSrcResolver } from './components/ImageThumbnail';
import { setDocPreviewFetcher, type DocPreviewFetcher, type DocPreviewResult } from './components/InlineMarkdown';
import { setStorageBackend, type StorageBackend } from './utils/storage';
import { setUploadTransport, type UploadTransport, type UploadResult } from './utils/upload';
import { setIdentityProvider, type IdentityProvider } from './utils/identity';
import { setFileTreeBackend, type FileTreeBackend } from './hooks/useFileBrowser';
import { setDraftTransport, type DraftTransport } from './hooks/useAnnotationDraft';
import { setExternalAnnotationTransport, type ExternalAnnotationTransport } from './hooks/useExternalAnnotations';
import { setAITransport, type AITransport } from './hooks/useAIChat';
import { setSkillCatalogDeferFetch, setSkillCatalogExportRegistration, setSkillCatalogTransport, setSkillContentTransport, type SkillCatalogTransport, type SkillContentTransport } from './utils/skillCatalog';
import { setWebMcpPolicy, type WebMcpPolicy } from './webmcp/policy';
import { setMathRendererLoader, type MathRenderer, type MathRendererLoader } from './utils/math';
import { setIdentityGenerator, type IdentityGenerator } from './utils/generateIdentity';
import { setAlertIconRenderer, type AlertIconRenderer } from './components/blocks/AlertBlock';
import { setSkillInstructionsDestination } from './components/SkillReferenceMenu';
import { setFenceThemeResolver, type FenceThemeResolver } from './utils/syntaxTheme';
import { setCodeHighlightWorker, setDeferOffscreenCodeHighlight, type CodeHighlightWorker } from './utils/codeHighlight';
import { configStore } from './config';
import type { ServerSyncFn } from './config/configStore';
import type { ExternalAnnotationEvent, VaultNode } from './types';
import { setComponentTooltips } from './components/HostTitle';
import { setRichCopyEnabled } from './utils/richCopyPolicy';
import { setCopyShimmer } from './utils/copyShimmer';
import { setCommentCardEnabled, setVisibleCommentDrafts, type CommentCardLayout } from './utils/commentCardPolicy';
import { setTouchSelectionToolbar } from './utils/touchToolbarPlacement';
import { setTouchSelectionAddressSwitch } from './utils/touchSelectionSwitch';
import { setPageMarks } from './utils/pageMarks';
import { setClickAWord } from './utils/clickAWordPolicy';
import { setMediaBack, type MediaBack } from './utils/mediaBack';
import { setDiagramRemoteLoads } from './utils/diagramRemoteLoadsPolicy';
import { setCrossRepoRefsWithoutRepo, setDigitHexIssueRefs, type CrossRepoRefsWithoutRepo } from './components/InlineMarkdown';
import { setRefCardBitbucket, setRefCardForgejo, setRefCardTransport, type RefCardTransport } from './utils/refCard';
import { setRefCardAction, type RefCardAction } from './utils/refCardAction';
import { setRefCardClick } from './utils/refCardClick';
import { setCommentDraftStore, type CommentDraftStore, type StoredCommentDraft } from './utils/commentDraftStore';
import { setGlobalCommentLabels, type GlobalCommentLabels } from './utils/globalCommentLabels';
import { setUsageCount } from './utils/usageCount';

// One-stop type barrel: every seam contract a host implements is importable
// from this module, next to configurePlannotatorUI itself.
export type { BylineWho, CommentCardLayout } from './utils/commentCardPolicy';
export type {
  ImageSrcResolver,
  DocPreviewFetcher,
  DocPreviewResult,
  StorageBackend,
  UploadTransport,
  UploadResult,
  IdentityProvider,
  FileTreeBackend,
  VaultNode,
  DraftTransport,
  ExternalAnnotationTransport,
  ExternalAnnotationEvent,
  AITransport,
  SkillCatalogTransport,
  SkillContentTransport,
  ServerSyncFn,
  WebMcpPolicy,
  MathRenderer,
  MathRendererLoader,
  IdentityGenerator,
  AlertIconRenderer,
  FenceThemeResolver,
  RefCardTransport,
  RefCardAction,
  CodeHighlightWorker,
  CommentDraftStore,
  StoredCommentDraft,
  GlobalCommentLabels,
};

type ExternalAnnotationBase = { id: string; source?: string };

export interface PlannotatorUIConfig {
  imageSrcResolver?: ImageSrcResolver;
  storageBackend?: StorageBackend;
  uploadTransport?: UploadTransport;
  docPreviewFetcher?: DocPreviewFetcher;
  fileTreeBackend?: FileTreeBackend;
  identityProvider?: IdentityProvider;
  draftTransport?: DraftTransport;
  /**
   * Base-constraint transport. If your annotation type extends the base
   * constraint ({ id: string; source?: string }) with extra fields, call
   * setExternalAnnotationTransport<YourType>() directly for full type safety —
   * this front-door field intentionally pins the base constraint for ergonomics.
   */
  externalAnnotationTransport?: ExternalAnnotationTransport<ExternalAnnotationBase>;
  aiTransport?: AITransport;
  /** Skill-reference catalog request. Default: `GET /api/skills` on the page origin. */
  skillCatalogTransport?: SkillCatalogTransport;
  /** Human-only skill contents request for feedback injection. Default: `GET /api/skills/content?name=` on the page origin. */
  skillContentTransport?: SkillContentTransport;
  /**
   * Register the fetched skill catalog for the per-comment feedback export
   * (each comment's "Skills referenced" list). Default: true. A host that
   * composes one block per message itself passes false, so a comment's
   * `$name` stays plain text in its export.
   */
  skillReferenceExport?: boolean;
  /**
   * Defer `useSkillReferenceAutocomplete`'s catalog fetch until the field's
   * text holds a `/` or `$` trigger (instead of fetching on mount and every
   * `reloadSkillCatalog()`). Default: false, today's behavior unchanged. The
   * Plannotator Inbox passes true so opening or switching threads never
   * requests skills until the person types `/` or `$`.
   */
  deferSkillCatalogFetch?: boolean;
  /**
   * What a composer's "Includes skill instructions" line says a human-only
   * skill's instructions go with. Default: "your feedback". The Plannotator
   * Inbox, where a comment rides a reply, says "your reply".
   */
  skillInstructionsDestination?: string;
  serverSync?: ServerSyncFn;
  /**
   * WebMCP provider policy: `{ enabled, namePrefix }`. Default: enabled
   * whenever the browser exposes `document.modelContext`, with the
   * `plannotator.` prefix. There is no confirmation seam because the catalog
   * exposes nothing consequential: no tool decides, submits or closes.
   */
  webmcp?: WebMcpPolicy;
  /**
   * How the math renderer is loaded when no renderer is registered before the
   * first math node renders. Default: `import('katex')` (JS only; the
   * stylesheet stays the host's job). A host that wants KaTeX and its CSS on
   * one lazy chunk passes a loader that imports both. Hosts that want math
   * typeset on the first commit instead import `@plannotator/ui/utils/math-eager`.
   */
  mathRendererLoader?: MathRendererLoader;
  /**
   * Synchronous generator for the default "tater" display name, used only when
   * no `identityProvider` is installed. Default: a small built-in pool of the
   * same `adjective-noun-tater` shape. Plannotator registers the full
   * dictionary by importing `@plannotator/ui/utils/identity-tater`.
   */
  identityGenerator?: IdentityGenerator;
  /**
   * Resolve a GitHub alert title line's `<!-- icon: name -->` to a React node.
   * Default: null for every name, so alerts keep the type's own icon exactly as
   * today; the package bundles no icon set. A host with one registers a renderer.
   */
  alertIconRenderer?: AlertIconRenderer;
  /**
   * Pick the Shiki theme code fences render in, per (palette id, resolved
   * mode). Return `undefined` to keep the default resolution (the palette's
   * `SHIKI_THEME_MAP` entry, else `pierre-dark` / `pierre-light`). Applies to
   * every fence-style surface (Viewer fences, the code-file hover preview, the
   * plan diff view, code review suggestion snippets); the code-review diff
   * pane keeps its own pair. An unknown theme name renders plain text.
   */
  fenceTheme?: FenceThemeResolver;
  /**
   * Draw ui's own hover text (the annotation panel's and toolbar's buttons, a
   * question card's decision tag, a host-resolved local link's
   * `LocalLinkResolution.title`) as ui's `Tooltip` instead of a native
   * `title` (`components/HostTitle`). Default: false, native titles exactly
   * as before. The Plannotator Inbox passes true.
   */
  componentTooltips?: boolean;
  /**
   * Render a digit-only 6/8-digit `#123456` (word boundary, no leading zero)
   * as an issue ref instead of a hex colour swatch, when a ref link can be
   * built (a repo on a known forge). Default: false, swatches exactly as
   * before. The Plannotator Inbox passes true (#1932).
   */
  digitHexIssueRefs?: boolean;
  /**
   * Link an `owner/repo#123` ref where the text's caller names no repo of
   * its own (`InlineMarkdown` without `githubRepo`). `true`: on github.com.
   * `{ host }`: on that host, by `forgeRefLinks`' rule (GitLab's
   * `/-/issues/N`; a host it cannot form a link for leaves refs plain).
   * Default: false, such refs stay plain text exactly as before. A caller
   * that names its repo is unchanged, and bare `#123` still needs that repo.
   * May be called again later: mounted text re-renders with the new host.
   * The Plannotator Inbox passes the host most of its projects use.
   */
  crossRepoRefsWithoutRepo?: CrossRepoRefsWithoutRepo;
  /**
   * Make the selection toolbar's Copy button (Viewer and HtmlViewer) copy rich
   * text: text/html plus text/plain in one clipboard write, and show Copy
   * where `hideCopyButton` hid it (the Viewer on desktop). Default: false,
   * Copy exactly as before. Plannotator's plan review, annotate, code review
   * and Inbox pass true (#1972, `utils/richCopyPolicy`).
   */
  richCopy?: boolean;
  /**
   * When the person copies selected text (Ctrl/Cmd+C, the browser's Copy), a
   * soft band of light crosses the selection's highlight once: a pale tint of
   * `--primary` in a dark theme, the highlight deepening in a light one, none
   * with reduced motion (`utils/copyShimmer`). The copy itself
   * is untouched and Copy buttons are not affected. Default: false, nothing
   * new on copy. Plannotator's plan review, annotate, code review and Inbox
   * pass true.
   */
  copyShimmer?: boolean;
  /**
   * Draw `CommentPopover` as the small comment card (no header line, no
   * blurred page behind, a chevron that closes and keeps the words, a solid
   * "Comment" button at the row's right end). Import
   * `@plannotator/ui/comment-card.css` with it. An object turns it on and
   * names, as CSS selectors, the host's pane (where a docked card spans),
   * the things at its foot the card never covers, and the column a card by
   * the words stays inside (`bounds`), and may hold `bylineMark`, a small
   * mark (12 px) before the author's name on every card's "author · time"
   * line, first comments and replies alike. Default: false, the popover
   * exactly as before. The Plannotator Inbox turns it on
   * (`utils/commentCardPolicy`).
   */
  commentCard?: boolean | CommentCardLayout;
  /**
   * Keep a closed text-selection comment that holds words visible: a pale
   * highlight and a floating "Draft" badge under the words' end, a press on
   * either reopening the box (Viewer). Default: false, a closed box leaves no
   * mark, as before. The Plannotator Inbox passes true.
   */
  visibleCommentDrafts?: boolean;
  /**
   * Keep every comment box's unsent words in the host's own synchronous
   * store (`utils/commentDraftStore`): a box on words, a picture region, a
   * code line, an HTML page, a global comment, a diagram part's card. Keys
   * are `comment:<hash>` / `diagram:<hash>` and hold no document text.
   * `resetCommentDrafts()` calls its `reset()`. Default: none, the words wait
   * in this window's memory exactly as before. Pass null to remove it.
   */
  commentDraftStore?: CommentDraftStore | null;
  /**
   * On a touch screen (main pointer a finger), put the selection toolbar
   * (`AnnotationToolbar`) below the selection, where iOS Safari's own edit
   * menu does not go, keep it inside the visible screen with an 8px margin
   * and the safe-area insets, and give its buttons 44px targets
   * (`utils/touchToolbarPlacement`).
   * Default: false, the toolbar placed and sized exactly as before. With it
   * on, nothing changes with a mouse or trackpad. Plannotator's plan review,
   * annotate, code review and Inbox pass true.
   */
  touchSelectionToolbar?: boolean;
  /**
   * Read the hidden `?touch-select=new|today` switch from the page's address
   * (remembered per browser) for the second way to select with a finger
   * (`utils/touchSelectionSwitch`). Default: false, the address is never read
   * and the Viewer selects exactly as before. Plannotator's plan review /
   * annotate window and the Inbox pass true.
   */
  touchSelectionAddressSwitch?: boolean;
  /**
   * Mark the page's root while a part a theme.css or comments.css `:has()` on
   * `html` or `body` keys on is there: `<body data-pn-popout>` while a popout
   * dialog is open, `<html data-pn-selection-chooser>` while the diff's
   * selection chooser shows (`utils/pageMarks`). For a host that rewrites
   * those `:has()` selectors to the marks in its build: on a long page each
   * such `:has()` costs a style pass over the whole document on every DOM
   * change. Default: false, nothing is marked. The Plannotator Inbox passes
   * true (build/inbox-page-marks.ts).
   */
  pageMarks?: boolean;
  /**
   * Click a word: in the Viewer's Select input method one click on a word
   * highlights it (after 300 ms, so double and triple click stay the
   * browser's), through the same path as a drag over that word
   * (`hooks/useClickWord`, `utils/clickAWordPolicy`). Default: true. False: a
   * click on text makes nothing, as before. A Viewer's own `clickAWord` prop
   * wins over this. Read when a Viewer mounts.
   */
  clickAWord?: boolean;
  /**
   * Fetch an issue / PR / MR hover card's data (`components/RefHoverCard`).
   * Default: none, so no card is drawn and nothing is requested. The
   * Plannotator Inbox passes one over its `/api/inbox/ref` route.
   */
  refCardTransport?: RefCardTransport;
  /**
   * Bitbucket Cloud pull request links get a hover card too. Default: off, so
   * they stay plain links. The Inbox turns it on: its server reads them.
   */
  refCardBitbucket?: boolean;
  /**
   * Forgejo and Gitea pull request links (`https://<host>/<owner>/<repo>/pulls/N`) get a hover card too. Default: off,
   * so they stay plain links. The Inbox turns it on: its server reads them on a host the person holds a token for.
   */
  refCardForgejo?: boolean;
  /**
   * The host's own link on a ref card, left of "Open on GitHub" (`utils/refCardAction`): `(ref, result) => { label,
   * open } | null`, asked each time a card draws. Default: none, only the forge's link. The Inbox gives "Open in
   * Reviews" for a pull request its Reviews lists.
   */
  refCardAction?: RefCardAction | null;
  /**
   * A plain click, tap, Enter or Space on an issue / PR / MR reference written in prose (a `#12`, an `owner/repo#12`,
   * a bare pasted URL to the page itself) opens its card pinned instead of following the link (`utils/refCardClick`).
   * Default false: a click follows the link, as before. Any other link follows its href either way.
   */
  refCardClick?: boolean;
  /**
   * Highlight a code fence only when it comes near the screen (a screen
   * above or below it), and the rest in idle time, nearest first
   * (`utils/codeHighlight`). A fence on screen is still highlighted before
   * it is drawn (unless `codeHighlightWorker` makes it); one farther away keeps its plain text (the same characters
   * and size) until then. For a host that shows many fences at once (a long
   * thread), where highlighting all of them at once blocks the page for
   * seconds. Default: false, every fence highlighted when it mounts, as
   * before. The Inbox, plan review and annotate pass true.
   */
  deferOffscreenCodeHighlight?: boolean;
  /**
   * With `deferOffscreenCodeHighlight`: make every fence's markup off the
   * main thread (`utils/codeHighlight` `CodeHighlightWorker`, e.g. a Web
   * Worker with its own Shiki core). A fence shows its plain text until the
   * answer, the ones on screen first; markup already made is there at once.
   * It must always answer: null, and the page highlights that fence itself.
   * Default: none, every fence's tokens made on the page. The Inbox, plan
   * review and annotate pass one (`packages/fence-worker`).
   */
  codeHighlightWorker?: CodeHighlightWorker;
  /**
   * Whether a rendered diagram may load anything from another host: a
   * label's picture or media, a style's `url()`, a picture node. Default:
   * true, as before (the page's own policy decides). False, for a host that
   * must never let a diagram call another host: Mermaid's label pass and the
   * sanitizer keep only `#fragment` references and `data:` pictures
   * (png, jpeg, gif, webp, avif), drop every style declaration and attribute
   * that fetches, and directives and front matter can no longer set CSS
   * (`themeCSS`, the font families). Some sources still load while Mermaid
   * draws, before any sanitizer: a diagram's own `style` / `classDef`
   * statements, which Mermaid applies itself (seen in state, class, block and
   * treemap diagrams), plus picture nodes and sequence actor icons. For a
   * guarantee the page's CSP is REQUIRED, not optional:
   * `img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:`
   * (HANDOFF.md "Diagrams that load nothing from another host"). Read at each render.
   */
  diagramRemoteLoads?: boolean;
  /**
   * Says when the server a film's `src` is on can be reached again: a film
   * that failed then loads again at its moment. Default: it stays failed.
   */
  mediaBack?: MediaBack;
  /**
   * Replace the words for a whole-page ("global") comment
   * (`utils/globalCommentLabels`). Strings only, shown as given: pass final,
   * already-translated text. `type` ("Global"): the card chip and the start
   * of a contents-rail mark's name. `label` ("Global comment"): the Viewer
   * toolbar button's words, the comment box's heading and its `aria-label`.
   * `addTitle` ("Add global comment"): the toolbar button's hover title
   * (Viewer, HtmlViewer). `placeholder` ("Add a global comment…"): the empty
   * box's placeholder. A missing key or a blank string keeps today's words.
   * Default: none, every surface exactly as before. Export and agent-facing
   * text never change. Read at each render.
   */
  globalCommentLabels?: GlobalCommentLabels;
  /**
   * Count annotation-toolbar actions (comment, delete, label, copy, Ask AI…)
   * for Plannotator's anonymous usage totals and post them in small batches
   * to `POST /api/usage-count` on the page's own server (`utils/usageCount`).
   * Default: false: no request, no timer, no listener. Only Plannotator's own
   * plan review, annotate and code review pages, whose servers have that
   * route, pass true.
   */
  usageCount?: boolean;
  /** Re-hydrate settings from the installed (SYNCHRONOUS) storageBackend after install. */
  loadSettingsFromBackend?: boolean;
}

export function configurePlannotatorUI(config: PlannotatorUIConfig): void {
  if (config.imageSrcResolver) setImageSrcResolver(config.imageSrcResolver);
  if (config.storageBackend) setStorageBackend(config.storageBackend);
  if (config.uploadTransport) setUploadTransport(config.uploadTransport);
  if (config.docPreviewFetcher) setDocPreviewFetcher(config.docPreviewFetcher);
  if (config.fileTreeBackend) setFileTreeBackend(config.fileTreeBackend);
  if (config.identityProvider) setIdentityProvider(config.identityProvider);
  if (config.draftTransport) setDraftTransport(config.draftTransport);
  if (config.externalAnnotationTransport) setExternalAnnotationTransport(config.externalAnnotationTransport);
  if (config.aiTransport) setAITransport(config.aiTransport);
  if (config.skillCatalogTransport) setSkillCatalogTransport(config.skillCatalogTransport);
  if (config.skillContentTransport) setSkillContentTransport(config.skillContentTransport);
  if (config.skillReferenceExport !== undefined) setSkillCatalogExportRegistration(config.skillReferenceExport);
  if (config.deferSkillCatalogFetch !== undefined) setSkillCatalogDeferFetch(config.deferSkillCatalogFetch);
  if (config.skillInstructionsDestination) setSkillInstructionsDestination(config.skillInstructionsDestination);
  if (config.serverSync) configStore.setServerSync(config.serverSync);
  if (config.webmcp) setWebMcpPolicy(config.webmcp);
  if (config.mathRendererLoader) setMathRendererLoader(config.mathRendererLoader);
  if (config.identityGenerator) setIdentityGenerator(config.identityGenerator);
  if (config.alertIconRenderer) setAlertIconRenderer(config.alertIconRenderer);
  if (config.fenceTheme) setFenceThemeResolver(config.fenceTheme);
  if (config.componentTooltips !== undefined) setComponentTooltips(config.componentTooltips);
  if (config.digitHexIssueRefs !== undefined) setDigitHexIssueRefs(config.digitHexIssueRefs);
  if (config.crossRepoRefsWithoutRepo !== undefined) setCrossRepoRefsWithoutRepo(config.crossRepoRefsWithoutRepo);
  if (config.richCopy !== undefined) setRichCopyEnabled(config.richCopy);
  if (config.copyShimmer !== undefined) setCopyShimmer(config.copyShimmer);
  if (config.commentCard !== undefined) setCommentCardEnabled(config.commentCard);
  if (config.visibleCommentDrafts !== undefined) setVisibleCommentDrafts(config.visibleCommentDrafts);
  if (config.commentDraftStore !== undefined) setCommentDraftStore(config.commentDraftStore);
  if (config.touchSelectionToolbar !== undefined) setTouchSelectionToolbar(config.touchSelectionToolbar);
  if (config.touchSelectionAddressSwitch !== undefined) setTouchSelectionAddressSwitch(config.touchSelectionAddressSwitch);
  if (config.pageMarks !== undefined) setPageMarks(config.pageMarks);
  if (config.clickAWord !== undefined) setClickAWord(config.clickAWord);
  if (config.diagramRemoteLoads !== undefined) setDiagramRemoteLoads(config.diagramRemoteLoads);
  if (config.mediaBack !== undefined) setMediaBack(config.mediaBack);
  if (config.refCardTransport) setRefCardTransport(config.refCardTransport);
  if (config.refCardBitbucket !== undefined) setRefCardBitbucket(config.refCardBitbucket);
  if (config.refCardForgejo !== undefined) setRefCardForgejo(config.refCardForgejo);
  if (config.refCardAction !== undefined) setRefCardAction(config.refCardAction);
  if (config.refCardClick !== undefined) setRefCardClick(config.refCardClick);
  if (config.deferOffscreenCodeHighlight !== undefined) setDeferOffscreenCodeHighlight(config.deferOffscreenCodeHighlight);
  if (config.codeHighlightWorker) setCodeHighlightWorker(config.codeHighlightWorker);
  if (config.globalCommentLabels !== undefined) setGlobalCommentLabels(config.globalCommentLabels);
  if (config.usageCount !== undefined) setUsageCount(config.usageCount);
  // Re-hydrate AFTER storageBackend is installed (load-bearing order — gated last).
  if (config.loadSettingsFromBackend) configStore.loadFromBackend();
}
