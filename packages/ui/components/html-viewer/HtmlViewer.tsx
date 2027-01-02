import { isGuestFrame, listenBridgeMessages, loadGuestBridge } from "./guestFrame";
import {
  parseHtmlDisplayedContextAttributes,
  type HtmlDisplayedContext,
  type HtmlDisplayedContextAttribute,
} from "@plannotator/core/html-anchor";
import { SERVED_FRAME_GONE } from "@plannotator/core/html-embed";
import type { ArtifactAction, ArtifactActionResult } from "@plannotator/core/artifact-action";
import type { ArtifactActionHandler, PageFiles } from "./artifactPort";
import {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { createPortal } from "react-dom";
import { useVimDocumentFocus } from "../../hooks/useVimDocumentFocus";
import {
  isVimSelectionActionId,
  type VimSelectionHudContext,
} from "../../shortcuts";
import type { Annotation, EditorMode, HostDraft, ImageAttachment, InputMethod } from "../../types";
import { AnnotationType } from "../../types";
import { copyTextPreservingFocus } from "../../utils/clipboard";
import { getRichCopyEnabled } from "../../utils/richCopyPolicy";
import { useHighlightCopy } from "../../utils/highlightCopy";
import { elementIdentityForAskAI } from "../../utils/parser";
import { getIdentity } from "../../utils/identity";
import { THUMBS_UP_LABEL } from "../../utils/quickLabels";
import { hashDraftScope } from "../../utils/draftScopeHash";
import {
  createVimHudCommand,
  getVimHudPhase,
  type VimHudCommand,
} from "../../utils/vimHud";
import { AnnotationToolbar } from "../AnnotationToolbar";
import type { SelectionAction, SelectionActionContext } from "../../utils/selectionActions";
import type { MentionSource } from "../../utils/mentions";
import { AttachmentsButton } from "../AttachmentsButton";
import {
  CommentPopover,
  type CommentAskAIHandler,
  type CommentTargetChip,
} from "../CommentPopover";
import { VimKeyHud } from "../VimKeyHud";
import type { ViewerHandle } from "../Viewer";
import {
  computeComposerYield,
  distanceToRect,
  type ComposerYieldState,
} from "./composerYield";
import { buildSyncNumbering } from "./annotationNumbering";
import { mergeUnanchoredIds } from "./unanchored";
import {
  MAX_PAGE_URL_LENGTH,
  checkBridgeProtocolVersion,
  parseBridgeMessage,
  formatBridgeProtocolWarning,
  bridgeWindowOf,
  rejectsLiveMessage,
  resolveFrameScale,
  useHtmlAnnotation,
  type HtmlContentWidth,
  type HtmlLiveSession,
  type HtmlScrollClear,
} from "./useHtmlAnnotation";
import { globalCommentLabel, hasGlobalCommentLabel } from "../../utils/globalCommentLabels";
import {
  THEME_TOKENS,
  applySelfContainedPolicy,
  buildSrcdocInjection,
  buildThemeTokenPayload,
  hasHostThemeOptIn,
  hasNoNetworkMarker,
  injectIntoHead,
  injectLinkGuard,
  injectNoNetworkCsp,
  injectPrintDefaults,
  injectSandboxShim,
  resolveBridgeScriptUrl,
} from "./srcdoc";
import { newLinkKey, withLinkKey } from "./linkGuard";

const PREFIX = "plannotator-bridge-";

function readThemeTokens(): Record<string, string> {
  const style = getComputedStyle(document.documentElement);
  const tokens: Record<string, string> = {};
  for (const key of THEME_TOKENS) {
    const val = style.getPropertyValue(key).trim();
    if (val) tokens[key] = val;
  }
  return tokens;
}

function isLightTheme(): boolean {
  return document.documentElement.classList.contains("light");
}

function isBridgeReadyMessage(value: unknown): boolean {
  return typeof value === "object"
    && value !== null
    && "type" in value
    && value.type === `${PREFIX}ready`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function parseVimSelectionHudContext(
  value: unknown,
): VimSelectionHudContext | null {
  return value === "inactive"
    || value === "block"
    || value === "inline"
    || value === "text"
    || value === "visual"
    || value === "visual-block"
    || value === "action"
    ? value
    : null;
}

interface VimBridgeCommand {
  readonly actionId: Parameters<typeof createVimHudCommand>[1];
  readonly key: string;
  readonly context: VimSelectionHudContext;
}

function parseVimBridgeCommand(value: unknown): VimBridgeCommand | null {
  if (
    !isRecord(value)
    || value.type !== `${PREFIX}vim-command`
    || !isVimSelectionActionId(value.actionId)
    || typeof value.key !== "string"
  ) {
    return null;
  }
  const context = parseVimSelectionHudContext(value.context);
  return context
    ? { actionId: value.actionId, key: value.key, context }
    : null;
}

function parseVimBridgeState(value: unknown): VimSelectionHudContext | null {
  return isRecord(value) && value.type === `${PREFIX}vim-state`
    ? parseVimSelectionHudContext(value.phase)
    : null;
}

function parseVimBridgeHelp(value: unknown): boolean | null {
  return isRecord(value)
    && value.type === `${PREFIX}vim-help`
    && typeof value.open === "boolean"
    ? value.open
    : null;
}

const MAX_VIM_COPY_TEXT_LENGTH = 2 * 1024 * 1024;

/**
 * The srcdoc frame's sandbox. `allow-modals` lets the page's alert, confirm
 * and prompt open (#2063: people's own pages and local sites). Never
 * `allow-same-origin`: the page stays at an opaque origin, away from the
 * session's API. Live-app mode is unsandboxed and does not use this.
 */
export const HTML_VIEWER_SANDBOX = "allow-scripts allow-modals";

/**
 * The srcdoc frame's `sandbox` attribute: the `sandbox` prop's value as given,
 * plus `allow-popups` when `hostNavigates` needs it and the value lacks it.
 * Anything that is not a string (`undefined`, and also `null` from a host's
 * unset config, which a destructuring default does not catch) becomes
 * `HTML_VIEWER_SANDBOX`, so the frame always carries a sandbox: React would
 * drop a `null` attribute and run the page unsandboxed.
 */
function srcdocSandbox(sandbox: unknown, hostNavigates: boolean): string {
  const value = typeof sandbox === "string" ? sandbox : HTML_VIEWER_SANDBOX;
  if (!hostNavigates || value.split(/\s+/).includes("allow-popups")) return value;
  return value.trim() ? `${value} allow-popups` : "allow-popups";
}

/** Default wait for the bridge's `ready` on the `bridgeScriptUrl` path. */
export const DEFAULT_BRIDGE_READY_TIMEOUT_MS = 5000;

/**
 * Why the bridge could not be established on the `bridgeScriptUrl` path.
 * Never produced on the inline path (the bridge and the parent are one
 * bundle there, and no ready timer runs).
 */
export type BridgeUnavailableInfo =
  | {
      kind: "timeout";
      url: string;
      /** The wait that elapsed without a `ready`. */
      timeoutMs: number;
    }
  | {
      kind: "version-mismatch";
      url: string;
      expectedVersion: number;
      /** Absent when the ready carried no stamp (a pre-stamp asset). */
      reportedVersion?: number;
    };

/** User-facing message for the in-surface error banner. */
export function formatBridgeUnavailableMessage(info: BridgeUnavailableInfo): string {
  if (info.kind === "timeout") {
    return `Annotation tools did not load: the bridge script at ${info.url} sent no ready signal within ${info.timeoutMs} ms. The page is shown without annotation. Check that the URL is reachable and that your Content Security Policy allows script-src for that origin.`;
  }
  const reported = info.reportedVersion === undefined ? "no version" : `version ${info.reportedVersion}`;
  return `Annotation tools may not work: this viewer expects bridge protocol version ${info.expectedVersion}, but the script at ${info.url} reported ${reported}. Serve the bridge-script asset from the same @plannotator/ui version as the viewer.`;
}

function parseVimBridgeCopy(value: unknown): string | null {
  return isRecord(value)
    && value.type === `${PREFIX}vim-copy`
    && typeof value.text === "string"
    && value.text.length > 0
    && value.text.length <= MAX_VIM_COPY_TEXT_LENGTH
    ? value.text
    : null;
}

export type HtmlResourcePolicy = "self-contained";

/** Inputs for the sandboxed raw-HTML viewer and its parent-side annotation UI. */
/** The fewest milliseconds between two honored `step` messages from the page. */
export const STEP_MESSAGE_MIN_INTERVAL_MS = 150;

/** How long a restore-draft (`reopenComment`) waits for the bridge's answer before the host gets the words back. */
const REOPEN_ANSWER_MS = 3000;

export interface HtmlViewerProps {
  /** Restrict srcdoc resources to inline code/styles and data images/fonts.
   * Requires the inline bridge and sandbox="allow-scripts" (or "allow-scripts allow-forms"); conflicts throw.
   * Changing this option reloads the frame. Navigation is not blocked. */
  resourcePolicy?: HtmlResourcePolicy;
  rawHtml: string;
  /** Root data attributes to snapshot when a target is selected or a global composer opens. */
  displayedContextAttributes?: readonly HtmlDisplayedContextAttribute[];
  /**
   * Optional: a `sandbox` for the live (`src`) frame. Absent: no sandbox, as
   * annotate's live mode has always run. A host that passes one keeps the
   * app working with `allow-scripts allow-same-origin allow-forms` and takes
   * away what it leaves out (`allow-top-navigation`: the app cannot navigate
   * the host's window).
   */
  liveSandbox?: string;
  /** `src` loads in Plannotator Desktop's browser panel, an Electron `<webview>` (guestFrame.ts), with no proxy.
   *  The bridge goes into each page only while Annotate is on; `liveSession.origin` is `GUEST_BRIDGE_ORIGIN`. */
  webview?: boolean;
  /** Live proxied-app mode: render `src` (no sandbox, no srcdoc) instead of
   *  rawHtml. The caller must also set `fullViewport` and `liveSession`. */
  src?: string;
  /** Live session credentials paired with `src`: proxy origin + per-session
   *  token, validated on every inbound message and stamped on every post. */
  liveSession?: HtmlLiveSession;
  /** Current page (pathname + search) in a live multi-page session. Restore
   *  filters annotations to this page; changing it re-applies the filter. */
  currentPageUrl?: string;
  /** Live-mode page navigation reports (ready pageUrl + page-change). */
  onPageChange?: (pageUrl: string) => void;
  /** A link the framed srcdoc document swallowed rather than navigating to.
   *  A srcdoc document's base URL is the PARENT page's, so an unhandled
   *  `<a href="other.html">` would load the host app inside the frame; the
   *  bridge suppresses every such navigation and relays the RAW href here
   *  (bounded and screened at the trust boundary) for the host to resolve —
   *  see `resolveHtmlLinkIntent`. In-page `#fragment` links are scrolled by
   *  the bridge and never reported. Never fires in live (`src`) sessions,
   *  which navigate the proxied app for real.
   *
   *  The second argument (`frame`) is for a host that serves the frame
   *  (`frameUrl`): `frame.reload("?x=1", "#h")` loads the page's OWN served
   *  document again with that query and fragment, in place (no history
   *  entry), so the page's scripts read them in `location.search` and
   *  `location.hash`, as in a tab. A host calls it for a link to the page
   *  itself (`?variant=2`, `page.html?variant=2`). It answers false and does
   *  nothing in srcdoc mode, which has no URL to carry a query. Hosts that
   *  read only `href` are unchanged. */
  onOpenLink?: (href: string, frame?: HtmlViewerFrame) => void;
  /**
   * Opt-in: a person's action in the page (`data-pn-action`, a `<form data-pn-action>`, or `plannotator.send()` in
   * the page's own handler; @plannotator/core/artifact-action), taken on the link guard's port of this load only, and
   * never while Annotate is on (there a press pins). What it answers goes back to the page (nothing: it landed).
   * Absent: the guard has no actions and the page is as before.
   */
  onArtifactAction?: ArtifactActionHandler;
  /** With `onArtifactAction`: the pictures of the page's message, which it draws by name (artifactPort.ts). */
  pageFiles?: PageFiles;
  /**
   * Opt-in: the page's own navigation works as in a tab, for a person's
   * click (never in Annotate, where a press pins and a link follows as
   * before; never in live mode):
   * - a form's submit button: the frame's sandbox has no `allow-forms`, so
   *   the browser neither fires `submit` nor submits. The bridge fires
   *   `submit` itself (the page's own handlers run, and may cancel it), and
   *   a GET form that was not cancelled is reported through `onOpenLink` as
   *   its address with the fields as the query (`?q=shoes`, or
   *   `results.html?q=shoes` for a form with an `action`). Nothing is ever
   *   posted;
   * - an in-page `#` link still scrolls in the bridge, and also sets the
   *   page's own `location.hash` (no history entry) and fires `hashchange`,
   *   so a page that routes on its hash (tabs, steps) follows it.
   * Absent → unchanged (a form does nothing; the hash stays).
   */
  pageNavigation?: boolean;
  /**
   * Opt-in, for a host that serves the frame (`frameUrl`): the query and
   * fragment the page first loads with (`"?variant=2"`, `"#step-2"`,
   * `"?variant=2#step-2"`), as a tab opened at `page.html?variant=2` would,
   * so the page's scripts read them in `location.search` and `location.hash`.
   * Only the served URL's query and fragment change (`servedFrameReloadUrl`);
   * anything that is not a query and a fragment is ignored. A new value loads
   * the page again with it. Srcdoc mode has no URL to carry it: ignored.
   * Absent → unchanged.
   */
  frameStart?: string;
  /** Fragment to scroll to once this document's bridge is ready, for a
   *  linked document opened from a `#`-carrying link. Bare id, no `#`. */
  initialFragment?: string;
  annotations: Annotation[];
  onAddAnnotation: (ann: Annotation) => void;
  onSelectAnnotation: (id: string | null) => void;
  selectedAnnotationId: string | null;
  mode: EditorMode;
  /** Input method: 'drag' = text selection, 'pinpoint' = click an element. */
  inputMethod: InputMethod;
  /** Interact/Annotate toggle for HTML and live-app surfaces. While false
   *  the bridge keeps clicks native (no pinpoint capture, no hover outline)
   *  and clicks/forms/navigation reach the page untouched. Text
   *  drag-selection commenting stays live in BOTH modes, and committed
   *  markers stay visible and clickable in BOTH modes. Default true (armed)
   *  on both surface kinds. */
  annotateModeActive?: boolean;
  /** Temporarily hide saved on-page highlight tints and numbered pins without deleting annotations. */
  marksHidden?: boolean;
  /** Esc final rung (bridge-side or the parent-side listener here): the user
   *  asked to leave Annotate for Interact. The host owns the mode state. */
  onAnnotateModeExit?: () => void;
  /** Mod+Shift+A pressed while focus lived inside the iframe. */
  onAnnotateModeToggle?: () => void;
  /** Mod+Shift+X pressed while focus lived inside the iframe: show/hide the
   *  host's floating tools over the page. The host owns that state. */
  onToolsToggle?: () => void;
  /** A plain `]` (1) or `[` (-1) pressed inside the page while the surface is
   *  armed (Annotate) and the page's focus is not in a text field: the host's
   *  next / previous file (the Inbox steps through a thread's attachments).
   *  In Interact it is honored only with `stepInInteract`; the page still
   *  gets the key. Honored only while the frame holds focus, and at most once per
   *  STEP_MESSAGE_MIN_INTERVAL_MS. Absent: the message is ignored, as before. */
  onStep?: (dir: 1 | -1) => void;
  /** Also honor `onStep` in Interact, for a `]` or `[` the page did not use
   *  itself (no handler of the page cancelled it or stopped it on its way up),
   *  as `onPageEscape` is for Escape. The same focus and interval rules apply.
   *  Absent: nothing steps in Interact. */
  stepInInteract?: boolean;
  /** Escape pressed inside the page in Interact that the page did not use
   *  itself (no handler of the page cancelled it or stopped it, and focus was
   *  not in one of its text fields): the host may close something of its own
   *  (the Inbox leaves full screen). Never sent in Annotate, whose Escape is
   *  `onAnnotateModeExit`. Honored only while the frame holds focus, and at
   *  most once per STEP_MESSAGE_MIN_INTERVAL_MS. Absent: ignored, as before. */
  onPageEscape?: () => void;
  /** Opt-in Vim-style keyboard selection. Default false for compatibility. */
  vimModeEnabled?: boolean;
  /** Replace the iframe-local compact badge with the shared live key HUD. */
  vimHudEnabled?: boolean;
  /** Show the parent key panel without affecting the iframe HUD reticle. */
  vimHudKeyPanelEnabled?: boolean;
  /** Persist a user request to hide the parent key panel. */
  onVimHudKeyPanelChange?: (enabled: boolean) => void;
  globalAttachments?: ImageAttachment[];
  onAddGlobalAttachment?: (image: ImageAttachment) => void;
  onRemoveGlobalAttachment?: (path: string) => void;
  maxWidth?: number | null;
  /** Render edge-to-edge: fill the viewport, drop the card chrome + action bar,
   *  and let the iframe own the full height instead of auto-resizing to content. */
  fullViewport?: boolean;
  /** Hide the floating doc-level controls (attachments + global comment) in
   *  full-viewport mode, so the user can read the page unobstructed. */
  hideControls?: boolean;
  /** A version diff (vs the previous version) is available to toggle. */
  diffAvailable?: boolean;
  /** Whether the diff-highlighted HTML is currently shown. */
  diffActive?: boolean;
  /** Toggle the diff-highlighted view on/off. */
  onToggleDiff?: () => void;
  onAskAI?: CommentAskAIHandler;
  /** Disable every annotation mutation entry point while preserving reading and navigation. */
  readOnly?: boolean;
  /** Reports the full set of annotation ids with no live representation on
   *  the page (fail-closed anchors hide markers rather than guess). Called
   *  with the complete current set whenever it changes, including back to
   *  empty on recovery. Fires in readOnly mode too. Complete over the
   *  `annotations` prop: page rows with nothing to restore by (no quoted
   *  text, no element anchor) are reported even though the bridge never
   *  sees them, and an id this viewer minted for a local comment that the
   *  host swapped out of `annotations` for its own id is not reported. */
  onUnanchoredChange?: (ids: string[]) => void;
  /** Product cap on additional (shift-click) targets per comment, 0..16.
   *  Enforced at the trust boundary, on submit and on restore, and carried
   *  to the bridge so the in-page toggle stops at the same number. Default
   *  16 (the package cap); absent leaves every message unchanged. */
  maxAdditionalTargets?: number;
  /** Opt-in host capability, passed straight through to the selection
   *  toolbar: the host's own commands for the current selection, rendered as
   *  one wand button that opens the package's dropdown. Absent → unchanged. */
  selectionActions?: SelectionAction[];
  /** Opt-in host capability: the glyph on the `selectionActions` button.
   *  Absent → the package's own wand. */
  selectionActionsIcon?: ReactNode;
  /** Opt-in host capability: the selection toolbar's "Side" button, which
   *  hands the host the selected text and its context (AnnotationToolbar
   *  `onSide`). Absent → no button: unchanged. */
  onSide?: (text: string, context: SelectionActionContext) => void;
  /** Opt-in host capability: how that button is drawn (AnnotationToolbar
   *  `sideButton`: an icon-only button with the host's glyph and tooltip).
   *  Absent → the two bubbles and the word "Side": unchanged. */
  sideButton?: { icon?: ReactNode; label: string; off?: string; offAction?: { label: string; onPress: () => void } };
  /** Opt-in host capability, forwarded to BOTH comment composers this viewer
   *  mounts (the pinpoint/selection composer and the global one): the `@`
   *  mention source for the composer's picker. The picked ids ride onto the
   *  created annotation as `Annotation.mentions`. Absent → unchanged. */
  mentionSource?: MentionSource;
  /** scrollIntoView behavior when a selected annotation is scrolled into
   *  view inside the page. Default 'smooth'; pass 'auto' to carry the
   *  parent's reduced-motion preference across the iframe boundary. */
  scrollBehavior?: 'smooth' | 'auto';
  /** Opt-in: where the host's own panel floats over the frame's right side
   *  (frame pixels: its left edge, top and bottom), read as an annotation is
   *  selected. A mark under the panel scrolls clear of it, below it, where
   *  the page can scroll. Absent or null → centred, as before. */
  scrollClear?: () => HtmlScrollClear | null;
  /** Accessible iframe title. */
  title?: string;
  /**
   * Opt-in: load the annotation bridge into the srcdoc document through a
   * classic `<script src>` from this URL (the package's generated
   * `components/html-viewer/bridge-script.asset.js`, served by the host)
   * instead of inlining the 185 KB script into every document. Absent (the
   * default, and Plannotator's only path): inline, unchanged. The tag lands
   * where the inline script does, at the end of `<head>`, before the body.
   * The URL is resolved against THIS document's base (`document.baseURI`)
   * before it is written, never against the framed page, so a page's own
   * `<base href>` cannot redirect it. The srcdoc frame is an opaque origin,
   * so the script needs no CORS and no `crossorigin` attribute is set; a CSP
   * header on the host page is inherited by the frame and must allow
   * `script-src` for the asset origin, and the asset must not be served with
   * `Cross-Origin-Resource-Policy: same-origin`. Ignored in live (`src`)
   * mode, where the proxy injects the bridge.
   */
  bridgeScriptUrl?: string;
  /**
   * How long to wait for the bridge's `ready` after each document load on
   * the `bridgeScriptUrl` path before the surface shows an error state.
   * Default 5000 ms. No timer runs on the inline path.
   */
  bridgeReadyTimeoutMs?: number;
  /** The bridge could not be established on the `bridgeScriptUrl` path (no
   *  ready within the timeout, or a protocol version mismatch). The surface
   *  shows its own banner as well unless `bridgeErrorDisplay` is `'none'`;
   *  this lets the host react (telemetry, a retry affordance). Never called
   *  on the inline path. */
  onBridgeUnavailable?: (info: BridgeUnavailableInfo) => void;
  /**
   * Who renders the bridge-failure strip on the `bridgeScriptUrl` path.
   * `'banner'` (default): the package renders its `[data-bridge-error]`
   * strip over the frame, as in 0.33.0. `'none'`: no strip is rendered and
   * the host owns the display through `onBridgeUnavailable`, which fires
   * exactly as before (and a version mismatch still logs its one console
   * warning). Meaningless on the inline path, which never shows a strip.
   */
  bridgeErrorDisplay?: "banner" | "none";
  /**
   * Opt-in host capability: the composer handed to the host (see
   * `HostDraft`). A text selection reports `intent: 'selection'` and a pin
   * `intent: 'compose'` with the element's label, instead of opening the
   * toolbar or the composer; the selection clearing reports null. With it the
   * handle's `stepPin` moves a pinned draft to the element around it or back
   * in. The host saves the comment and draws it through `annotations` /
   * `applySharedAnnotations`. Ignored when `readOnly`. Absent → unchanged.
   */
  onHostDraft?: (draft: HostDraft | null) => void;
  /**
   * Opt-in: how much the host scales this viewer on screen (a CSS transform
   * on an ancestor; the Inbox's phone "Desktop size" lays the page out wide
   * and scales it to fit). The bridge measures in the page's own pixels, so
   * the selection anchor, the composer's yield and `revealPin`'s
   * `clearBottom` convert through it, and with `onPageScrollUp`/`onPageTap`
   * the bridge measures a scroll or a tap's movement on screen through it.
   * Absent → 1, unchanged.
   */
  frameScale?: number;
  /**
   * Opt-in: how wide the page lays out against the frame's own width, in the
   * page's pixels, reported by the bridge after it loads and whenever either
   * changes (a page wider than its frame was made for a wider screen).
   * Delivered in readOnly mode too. Absent → the bridge is never asked
   * (`set-page-reports`), so it neither measures nor posts.
   */
  onContentWidth?: (report: HtmlContentWidth) => void;
  /**
   * Opt-in: the person scrolled the page (or a scroller in it) back up, at
   * least a little, reported by the bridge. For a host control that fades over
   * the page and comes back on a scroll up. Absent → ignored.
   */
  onPageScrollUp?: () => void;
  /**
   * Opt-in: a tap on the page (a press and a lift close together), with where
   * it landed as a `clientY` in this window (through `frameScale`). For a host
   * control that comes back on a tap near it. The tap still reaches the page.
   * With neither this nor `onPageScrollUp`, the bridge is never asked and adds
   * no listeners.
   */
  onPageTap?: (clientY: number) => void;
  /**
   * Opt-in: on a touch screen (`pointer: coarse`), a text selection made with
   * a finger counts, read from `selectionchange` once it rests (a long press
   * sends no mouseup). The Inbox's phone layout turns it on. Absent → only a
   * mouseup reports a selection, unchanged.
   */
  touchSelection?: boolean;
  /**
   * Opt-in host capability for a native shell whose web view decides every
   * navigation itself (the Inbox surface in the iPhone app). A link the
   * person taps in Interact opens as a new window (`window.open`, the sandbox
   * gains `allow-popups`) instead of being reported through the frame
   * protocol (`onOpenLink` does not fire for it); the host's web view hands
   * that window to its own delegate, which decides it. A scripted click opens
   * nothing. In-page `#` links still scroll here, and an armed pinpoint tap
   * still pins. Absent → unchanged.
   */
  hostNavigates?: boolean;
  /**
   * The srcdoc frame's whole `sandbox` attribute value, for a host whose
   * documents must not open dialogs: `"allow-scripts"` keeps a shared page's
   * `alert`, `confirm` and `prompt` from drawing over the host's origin. Used
   * as given, except that `hostNavigates` still adds `allow-popups`, which it
   * needs. Never add `allow-same-origin` beside `allow-scripts`: the page
   * could then remove its own sandbox. Live-app (`src`) mode has no sandbox
   * and ignores this. Absent, or any non-string such as `null` →
   * `HTML_VIEWER_SANDBOX` (`"allow-scripts allow-modals"`), unchanged.
   *
   * `""` (or only spaces) is kept as given: the strictest frame, with no
   * scripts, so the annotation bridge never starts and the page cannot be
   * annotated. It never falls back to the wider default.
   *
   * Read when the frame loads a document: browsers apply a changed `sandbox`
   * only on the frame's next navigation (a new `rawHtml`, for example). To
   * apply a new value to the document already shown, remount the viewer (for
   * example, key it on the value).
   */
  sandbox?: string;
  /**
   * Opt-out: `false` draws the page's comment boxes (a pin, a selection, the
   * global comment) with no image button, for a host whose upload refuses
   * every image (the Plannotator Inbox). Absent → `true`, the image button as
   * always.
   */
  allowCommentImages?: boolean;
  /**
   * Opt-in: frame the document from a URL the host serves instead of as a
   * srcdoc. The viewer builds the same document (the page, theme, print
   * defaults, the inline annotation bridge) and hands it here; the host keeps
   * it and answers the URL of a page it serves under its OWN CSP (the Inbox:
   * web pictures in an attached page while its window loads none, because a
   * srcdoc frame inherits the host page's CSP and can only narrow it). The
   * frame keeps the same `sandbox`, so it is still an opaque origin and the
   * bridge speaks as before. Called again whenever the document changes, and
   * once more when the served page says it is gone
   * (`{ type: "plannotator-frame-gone" }`, a host restart). Null or a failure:
   * the frame stays empty; never a srcdoc fallback, which would load under
   * the host's policy. Ignored in live (`src`) mode. Absent → srcdoc, unchanged.
   */
  frameUrl?: (document: string) => Promise<string | null>;
  /** Opt-in: the document a comment's unsent words belong to. */
  draftScope?: string;
  /** While a host-served viewer is hidden, release its browsing context but keep the prepared document URL. */
  parkFrame?: boolean;
  /**
   * Opt-in: the page sits in the host's own text, as tall as the host says,
   * with none of the viewer's own chrome around it (the Plannotator Inbox: a
   * live `html` block of a message, commented in place). With it:
   * - no card (background, rounded corners, shadow), no bar above the frame
   *   (the global Comment button, attachments, the diff toggle) and no ring
   *   while Annotate is armed: the host shows the mode itself;
   * - the frame is `height` pixels tall. The host measures the page (its own
   *   script in the document reports it) and the bridge's own measure is
   *   not used, so the frame is exactly as tall as the host's other frame of
   *   the same page;
   * - the frame's `color-scheme` is `colorScheme`, and its background is
   *   transparent: a page with a transparent background shows the host's
   *   text behind it only when the two schemes match.
   * - a pin's comment box opens beside its element and ends above the
   *   frame's foot (`CommentPopover` `placement: 'side'` with `keepAbove`),
   *   so it never covers what the host draws under the frame; its header
   *   names the element by tag and label ("rect · Pro, W3"), and the row of
   *   target chips shows only from the second element on;
   * - the pinned element's box is a ring a little off its edge, and a
   *   comment's marker sits above its element, on its top edge at the
   *   clicked x (the clicked point where that edge does not show), so
   *   neither hides a small element such as a chart's bar;
   * - with Annotate on and focus outside the page, Escape runs
   *   `onAnnotateModeExit` first (capture phase) and is used, so the host's
   *   own Escape (closing what the page sits in) does not also run; while the
   *   host has a dialog, sheet, menu, list of choices or popover open
   *   anywhere in the window, Escape is left to the host (a side window,
   *   `data-chat-window`, only while focus is in it).
   * Ignored with `fullViewport` and in live (`src`) mode. Absent → unchanged.
   */
  inline?: HtmlViewerInline;
  /**
   * Opt-in, and a promise the host makes: the document shown is, byte for
   * byte, the one every annotation in `annotations` was made on (the
   * Plannotator Inbox checks a live `html` block's source hash before it
   * hands a comment over). Then an element with no text and no stable id (an
   * SVG chart's bar) is anchored by its place in the document, a child-index
   * path from the root element, together with its signature (tag, namespace,
   * its own attributes): `HtmlElementAnchor.structure`. Restore follows the
   * path and takes the element only when the signature is exactly the same;
   * otherwise the comment is unanchored. It never takes an element nearby.
   * A page that builds its DOM differently on each load fails the check and
   * is unanchored. Absent → such an element gets no anchor, as before, and a
   * `structure` a page posts is dropped.
   */
  structuralAnchors?: boolean;
  /**
   * Opt-in: the host owns the comments' markers. A `selected` comment's
   * marker is drawn in `--pn-marker-selected` (its number in
   * `--pn-marker-selected-ink`) and its element keeps a ring of that colour
   * (its words stay highlighted) for as long as it is selected; a `resolved`
   * one in `--pn-marker-resolved` / `--pn-marker-resolved-ink`; every other
   * marker in `--pn-marker` / `--pn-marker-ink` (default: the accent and
   * white). The colours are CSS custom properties read where the viewer sits,
   * so a host sets them on any ancestor. With it, `annotations` is the whole
   * set: a comment added after the page loaded is drawn, one removed is taken
   * away, with no `applySharedAnnotations` or `removeHighlight`. Absent →
   * unchanged.
   */
  markerStates?: Readonly<Record<string, HtmlMarkerState>>;
  /**
   * Opt-in: where each comment's marker is and the box of the comment
   * `markerStates` marks `selected`, in the frame's own pixels, once the page
   * has drawn and whenever they move (a scroll, a resize, the page
   * changing), for a host that draws its own card by a marker. Only the
   * comments in `annotations` with a marker inside the frame are listed, the
   * box is cut to the frame, and the host hears at most once a frame: the
   * page reports these numbers, so they are never trusted beyond the frame.
   * Delivered in readOnly mode too. Absent → the bridge is never asked.
   */
  onMarkerLayout?: (layout: HtmlMarkerLayout) => void;
}

/** `HtmlViewer` `markerStates`: how the host shows one comment's marker. */
export type HtmlMarkerState = "selected" | "resolved";

/** `HtmlViewer` `onMarkerLayout`, in the frame's own pixels (its viewport, before a host's `frameScale`). */
export interface HtmlMarkerLayout {
  /** Each comment's marker, by its centre. */
  markers: ReadonlyMap<string, { x: number; y: number }>;
  /** The selected comment's element (or words), while it shows. */
  selected: { left: number; top: number; width: number; height: number } | null;
}

/** A page's marker report cut to the frame (`width` × `height`, its own pixels) and to the host's comments. */
export function clampMarkerLayout(
  placed: readonly [string, number, number][],
  selected: HtmlMarkerLayout["selected"],
  annotations: readonly Annotation[],
  width: number,
  height: number,
): HtmlMarkerLayout {
  const known = new Set(annotations.map((a) => a.id));
  const inside = (n: number, max: number) => Number.isFinite(n) && n >= 0 && n <= max;
  const markers = new Map<string, { x: number; y: number }>();
  for (const [id, x, y] of placed) if (known.has(id) && inside(x, width) && inside(y, height)) markers.set(id, { x, y });
  let box: HtmlMarkerLayout["selected"] = null;
  if (selected && [selected.left, selected.top, selected.width, selected.height].every(Number.isFinite)) {
    const left = Math.max(0, selected.left);
    const top = Math.max(0, selected.top);
    const right = Math.min(width, selected.left + Math.max(0, selected.width));
    const bottom = Math.min(height, selected.top + Math.max(0, selected.height));
    if (right > left && bottom > top) box = { left, top, width: right - left, height: bottom - top };
  }
  return { markers, selected: box };
}

/** The colours `markerStates` reads where the viewer sits and hands to the page. */
const MARKER_TOKENS = [
  "--pn-marker",
  "--pn-marker-ink",
  "--pn-marker-selected",
  "--pn-marker-selected-ink",
  "--pn-marker-resolved",
  "--pn-marker-resolved-ink",
];

/** `inline`: the pinned element's box, drawn as a ring 2 px off the element instead of a border on its edge. */
const INLINE_PIN_BOX_CSS = `<style>html [data-plannotator-pinpoint-box][data-pinned]{border-color:transparent;background:transparent;outline:2px solid var(--pn-accent,#d97757);outline-offset:2px}</style>`;

/** What a host may have open over its text (`inline`'s Escape steps aside for it): a dialog, modal or not, a sheet, a
 *  menu, a list of choices, an open popover. */
const HOST_OVERLAYS = [
  'dialog[open]',
  '[aria-modal="true"]',
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="menu"]',
  '[role="listbox"]',
  '[aria-haspopup]:not([aria-haspopup="false"])[aria-expanded="true"]',
  '[data-popover-layer]',
].join(', ');

/** A window that stays open beside the host's text (an Ask AI window, a floating draft), as hosts mark it. */
const SIDE_WINDOW = '[data-chat-window]';

/** Something of the host's is open: modal to the page, or holding the focus. A side window (`SIDE_WINDOW`) the
 *  person is not in does not count: it may stay open beside the text for as long as they like. */
function hostOverlayOpen(): boolean {
  const active = document.activeElement;
  const counts = (el: Element) => {
    const side = el.closest(SIDE_WINDOW);
    return !side || (active !== null && side.contains(active));
  };
  for (const el of Array.from(document.querySelectorAll(HOST_OVERLAYS))) if (counts(el)) return true;
  try {
    for (const el of Array.from(document.querySelectorAll(':popover-open'))) if (counts(el)) return true;
  } catch {
    // An engine with no `:popover-open`: nothing is open that way.
  }
  return false;
}

/** How a host draws the viewer in its own text (`HtmlViewer` `inline`). */
export interface HtmlViewerInline {
  /** The frame's height, in pixels. */
  height: number;
  /** The frame's `color-scheme`. Absent: `auto`, as without `inline`. */
  colorScheme?: "light" | "dark";
}

/** What a host's served frame document says when it is no longer kept (`frameUrl`). */
export const HTML_VIEWER_FRAME_GONE = SERVED_FRAME_GONE;

/** The frame a link was clicked in, as `onOpenLink` hands it to the host. */
export interface HtmlViewerFrame {
  /**
   * Load the page's own served document again with this query (`""` or
   * `?…`) and fragment (`""` or `#…`), replacing the current entry. False,
   * and nothing happens, when the frame is not served (srcdoc), not loaded
   * yet, or the values are not a query and a fragment.
   */
  reload(search: string, hash?: string): boolean;
}

/**
 * The served frame's own URL with a new query and fragment, or null. Only
 * the query and fragment change: the result is always the served document's
 * own path on its own origin, whatever `search` and `hash` hold.
 */
export function servedFrameReloadUrl(servedUrl: string | undefined, base: string, search: string, hash = ""): string | null {
  if (!servedUrl || servedUrl === "about:blank") return null;
  if (typeof search !== "string" || typeof hash !== "string") return null;
  if (search !== "" && !search.startsWith("?")) return null;
  if (hash !== "" && !hash.startsWith("#")) return null;
  if (search.includes("#") || /[\u0000-\u001f\u007f]/.test(search + hash)) return null;
  let own: URL;
  try {
    own = new URL(servedUrl, base);
  } catch {
    return null;
  }
  if (own.protocol !== "http:" && own.protocol !== "https:") return null;
  const next = new URL(own.href);
  next.search = search;
  next.hash = hash;
  return next.origin === own.origin && next.pathname === own.pathname ? next.href : null;
}


/**
 * The served frame's first address (`frameStart`): its own URL with the query
 * and fragment `start` names (`?variant=2`, `#step-2`, both), or the served URL
 * unchanged when `start` is not a query and a fragment.
 */
export function servedFrameStartUrl(servedUrl: string, base: string, start: string): string {
  const at = start.indexOf("#");
  const search = at < 0 ? start : start.slice(0, at);
  const hash = at < 0 ? "" : start.slice(at);
  return servedFrameReloadUrl(servedUrl, base, search === "?" ? "" : search, hash === "#" ? "" : hash) ?? servedUrl;
}

/**
 * Render arbitrary HTML in a sandbox and adapt its validated bridge messages
 * to the same annotation controls used by the Markdown viewer.
 */
export const HtmlViewer = forwardRef<ViewerHandle, HtmlViewerProps>(
  (
    {
      rawHtml,
      resourcePolicy,
      displayedContextAttributes,
      liveSandbox,
      webview,
      src,
      liveSession,
      currentPageUrl,
      onPageChange,
      onOpenLink,
      onArtifactAction,
      pageFiles,
      initialFragment,
      annotations,
      onAddAnnotation,
      onSelectAnnotation,
      selectedAnnotationId,
      mode,
      inputMethod,
      annotateModeActive = true,
      marksHidden = false,
      onAnnotateModeExit,
      onAnnotateModeToggle,
      onToolsToggle,
      onStep,
      stepInInteract = false,
      onPageEscape,
      vimModeEnabled = false,
      vimHudEnabled = false,
      vimHudKeyPanelEnabled = true,
      onVimHudKeyPanelChange,
      globalAttachments = [],
      onAddGlobalAttachment,
      onRemoveGlobalAttachment,
      maxWidth,
      fullViewport,
      hideControls,
      diffAvailable,
      diffActive,
      onToggleDiff,
      onAskAI,
      readOnly = false,
      onUnanchoredChange,
      maxAdditionalTargets,
      selectionActions,
      selectionActionsIcon,
      onSide,
      sideButton,
      mentionSource,
      scrollBehavior,
      scrollClear,
      title = "HTML Plan Viewer",
      bridgeScriptUrl,
      bridgeReadyTimeoutMs = DEFAULT_BRIDGE_READY_TIMEOUT_MS,
      onBridgeUnavailable,
      bridgeErrorDisplay = "banner",
      onHostDraft,
      frameScale,
      onContentWidth,
      onPageScrollUp,
      onPageTap,
      touchSelection = false,
      hostNavigates = false,
      sandbox,
      allowCommentImages = true,
      frameUrl,
      draftScope,
      parkFrame = false,
      pageNavigation = false,
      frameStart,
      inline,
      structuralAnchors = false,
      markerStates,
      onMarkerLayout,
    },
    ref,
  ) => {
    if (resourcePolicy) {
      const conflicts = { src, liveSession, liveSandbox, bridgeScriptUrl, frameUrl };
      for (const [prop, value] of Object.entries(conflicts)) {
        if (value !== undefined) {
          throw new Error(`HtmlViewer resourcePolicy is incompatible with ${prop}`);
        }
      }
      if (hostNavigates) throw new Error("HtmlViewer resourcePolicy is incompatible with hostNavigates");
      // Forms may submit (a page's `<form data-pn-action>`): the self-contained policy's form-action 'none' and the
      // guard keep a submit from navigating. Never allow-same-origin.
      if (sandbox !== undefined && sandbox !== "allow-scripts" && sandbox !== "allow-scripts allow-forms") {
        throw new Error('HtmlViewer resourcePolicy requires sandbox="allow-scripts" or "allow-scripts allow-forms"');
      }
    }
    const iframeRef = useRef<HTMLIFrameElement>(null);
    const globalCommentButtonRef = useRef<HTMLButtonElement>(null);
    const [iframeHeight, setIframeHeight] = useState(600);
    // Increment on every bridge-ready event so srcdoc navigations re-send
    // state even though the iframe element and its WindowProxy are reused.
    const [iframeReadyVersion, setIframeReadyVersion] = useState(0);
    // Displayed context only: counts bridge-ready events as they arrive, so a
    // reply from an earlier bridge is told apart before the next render.
    const readyGenerationRef = useRef(0);
    const displayedContextConfig = useMemo(
      () => parseHtmlDisplayedContextAttributes(displayedContextAttributes),
      [displayedContextAttributes],
    );
    const captureDisplayedContext = !!displayedContextConfig?.length;
    const warnedDisplayedContextRef = useRef(false);
    useEffect(() => {
      if (displayedContextAttributes === undefined || displayedContextConfig || warnedDisplayedContextRef.current) return;
      warnedDisplayedContextRef.current = true;
      console.warn("HtmlViewer: invalid displayedContextAttributes; displayed context capture is off.");
    }, [displayedContextAttributes, displayedContextConfig]);

    // Only one global composer can be open; its request slot also holds the reply until submit.
    const globalContextSequenceRef = useRef(0);
    const globalContextRef = useRef<{
      id: string;
      generation: number;
      reply?: { snapshot: HtmlDisplayedContext | undefined };
    } | null>(null);
    const [printReady, setPrintReady] = useState(false);
    const [iframeFocused, setIframeFocused] = useState(false);
    const [vimBridgePhase, setVimBridgePhase] =
      useState<VimSelectionHudContext>("inactive");
    const [vimHudCommand, setVimHudCommand] = useState<VimHudCommand | null>(null);
    const [vimHelpOpen, setVimHelpOpen] = useState(false);
    const vimHudSequenceRef = useRef(0);
    const vimHudActive = !readOnly && vimModeEnabled && vimHudEnabled;
    const [globalCommentPopover, setGlobalCommentPopover] = useState<{
      anchorEl: HTMLElement;
      contextText: string;
      draftKey: string;
    } | null>(null);

    // Live proxied-app mode: the iframe navigates a real origin, so the
    // srcdoc pipeline is skipped entirely and its messages carry credentials.
    const liveMode = !!src;
    const liveSessionRef = useRef<HtmlLiveSession | null>(liveSession ?? null);
    liveSessionRef.current = liveSession ?? null;
    const onPageChangeRef = useRef(onPageChange);
    onPageChangeRef.current = onPageChange;
    const onAnnotateModeExitRef = useRef(onAnnotateModeExit);
    onAnnotateModeExitRef.current = onAnnotateModeExit;
    const onAnnotateModeToggleRef = useRef(onAnnotateModeToggle);
    onAnnotateModeToggleRef.current = onAnnotateModeToggle;
    const onToolsToggleRef = useRef(onToolsToggle);
    onToolsToggleRef.current = onToolsToggle;
    const onStepRef = useRef(onStep);
    onStepRef.current = onStep;
    // The step message is honored only while the host has the surface armed, or in Interact when it opted in.
    const annotateModeActiveRef = useRef(annotateModeActive);
    annotateModeActiveRef.current = annotateModeActive;
    const loadGuestRef = useRef<(() => void) | null>(null);
    useEffect(() => {
      const el = iframeRef.current;
      if (!webview || !isGuestFrame(el)) return;
      let loaded = false;
      const load = () => {
        const live = liveSessionRef.current;
        if (loaded || !live || !annotateModeActiveRef.current) return;
        loaded = true;
        loadGuestBridge(el, live.token);
      };
      const onDomReady = () => {
        loaded = false;
        load();
      };
      const onNavigate = (event: Event) => {
        const { url, isMainFrame } = event as Event & { url: string; isMainFrame?: boolean };
        if (isMainFrame === false || !URL.canParse(url)) return;
        const at = new URL(url);
        onPageChangeRef.current?.((at.pathname + at.search).slice(0, 2048));
      };
      el.addEventListener("dom-ready", onDomReady);
      el.addEventListener("did-navigate", onNavigate);
      el.addEventListener("did-navigate-in-page", onNavigate);
      loadGuestRef.current = load;
      return () => {
        el.removeEventListener("dom-ready", onDomReady);
        el.removeEventListener("did-navigate", onNavigate);
        el.removeEventListener("did-navigate-in-page", onNavigate);
        loadGuestRef.current = null;
      };
    }, [webview]);
    useEffect(() => {
      if (annotateModeActive) loadGuestRef.current?.();
    }, [annotateModeActive]);
    // A webview's page is never told the pointer left it. The pointer over this page's own content is not over the guest.
    useEffect(() => {
      if (!webview || !annotateModeActive) return;
      const onOver = (event: PointerEvent) => {
        if (event.target !== iframeRef.current) postToBridge({ type: `${PREFIX}pointer-left` });
      };
      document.addEventListener("pointerover", onOver, true);
      return () => document.removeEventListener("pointerover", onOver, true);
    }, [webview, annotateModeActive]); // eslint-disable-line react-hooks/exhaustive-deps
    const stepInInteractRef = useRef(stepInInteract);
    stepInInteractRef.current = stepInInteract;
    const lastStepAtRef = useRef(0);
    const onPageEscapeRef = useRef(onPageEscape);
    onPageEscapeRef.current = onPageEscape;
    const lastPageEscapeAtRef = useRef(0);

    /** Single choke point for direct-to-bridge posts: live sessions get the
     *  token + concrete targetOrigin, srcdoc keeps "*" and no token. */
    const postToBridge = useCallback((msg: Record<string, unknown>) => {
      const win = bridgeWindowOf(iframeRef.current, liveSessionRef.current);
      if (!win) return;
      const live = liveSessionRef.current;
      if (live) {
        // Browsers silently drop posts whose targetOrigin does not match the
        // receiving window (mid-navigation frames); some DOM environments
        // throw instead, so align with the browser semantics explicitly.
        try {
          win.postMessage({ ...msg, token: live.token }, live.origin);
        } catch {
          // Dropped, matching browser behavior for unmatched target origins.
        }
      } else {
        win.postMessage(msg, "*");
      }
    }, []);
    const pointerLeft = () => postToBridge({ type: `${PREFIX}pointer-left` });

    // In the host's own text (`inline`), never with `fullViewport` or in live mode.
    const inlineMode = !fullViewport && !liveMode && !!inline;

    // Host theming is opt-in per document (Plannotator-generated artifacts tag
    // themselves); arbitrary HTML renders untouched, like a standalone tab.
    const hostTheme = useMemo(() => !liveMode && hasHostThemeOptIn(rawHtml), [liveMode, rawHtml]);

    // The URL path is srcdoc-only: live mode has the proxy inject the bridge.
    // Resolved against THIS document's base before it is written into the
    // srcdoc, so a framed page's own <base href> can never re-anchor it.
    const bridgeUrl = useMemo(
      () => (!liveMode && bridgeScriptUrl
        ? resolveBridgeScriptUrl(bridgeScriptUrl, document.baseURI)
        : undefined),
      [liveMode, bridgeScriptUrl],
    );
    const bridgeUrlRef = useRef(bridgeUrl);
    bridgeUrlRef.current = bridgeUrl;

    // The frame's document and the key of its link guard (linkGuard.ts), new
    // for every document built: the host takes links only on the port the
    // guard offers with this key, once.
    // A host that takes the page's actions: the guard sends them on the same port (absent: as before).
    const actionsOn = onArtifactAction !== undefined;
    const filesOn = actionsOn && pageFiles !== undefined;
    // The names go in the document, so the guard knows them before the page's first picture is parsed.
    const fileNames = filesOn ? JSON.stringify(pageFiles.list) : "";
    const onArtifactActionRef = useRef(onArtifactAction);
    onArtifactActionRef.current = onArtifactAction;
    const takeArtifactAction = useCallback((action: ArtifactAction): Promise<ArtifactActionResult> | ArtifactActionResult | void => {
      const frame = iframeRef.current;
      // Annotate on: a press pins its element, never acts.
      if (!frame || annotateModeActiveRef.current) return { ok: false, reason: "annotating" };
      return onArtifactActionRef.current?.(action, frame);
    }, []);
    const framedDocument = useMemo(() => {
      if (liveMode) return undefined; // src mode: the proxy injects the bridge
      const linkKey = newLinkKey();
      const injection = buildSrcdocInjection({
        tokens: readThemeTokens(),
        isLight: isLightTheme(),
        hostTheme,
        diffActive: !!diffActive,
        bridgeScriptUrl: bridgeUrl,
        linkKey,
        // The page starts in the mode showing now (read, not a dependency: a
        // mode switch posts set-annotate-mode and never rebuilds the page).
        startInteract: !annotateModeActiveRef.current,
      });
      // In the host's text the pinned element's box is a ring around it, a little off its edge, so it shows
      // on an element of the accent's own colour (a chart's bar) in either theme.
      const page = injectIntoHead(injectPrintDefaults(rawHtml, { sectionBreaks: hostTheme }), inlineMode ? injection + INLINE_PIN_BOX_CSS : injection);
      // Inline path: history and storage are safe before the page's own head
      // scripts run, and the link guard runs before every script (the shim
      // too). The URL path gets both from the bridge asset.
      const framed = bridgeUrl ? page : injectLinkGuard(injectSandboxShim(page), linkKey, { actions: actionsOn, files: fileNames ? (JSON.parse(fileNames) as PageFiles["list"]) : false });
      // The opt-in policy already covers the server marker's connection restrictions.
      const html = resourcePolicy ? applySelfContainedPolicy(framed)
        : hasNoNetworkMarker(rawHtml) ? injectNoNetworkCsp(framed) : framed;
      return { html, linkKey };
    }, [liveMode, rawHtml, hostTheme, diffActive, bridgeUrl, inlineMode, resourcePolicy, actionsOn, fileNames]);
    const srcdoc = framedDocument?.html;

    useLayoutEffect(() => {
      setPrintReady(false);
    }, [srcdoc]);

    // The host-served frame (`frameUrl`): the URL of the document last built.
    // The previous one stays in the frame until the next is known, as a
    // srcdoc change reloads in place. A gone page asks again, at most twice
    // per document: the count resets only when the document changes, never on
    // the bridge's `ready`, because the page runs in the same frame and could
    // otherwise post "gone" after every load and re-post forever.
    const servesFrame = !liveMode && !!frameUrl;
    const frameUrlRef = useRef(frameUrl);
    frameUrlRef.current = frameUrl;
    const [servedUrl, setServedUrl] = useState<string | undefined>(undefined);
    const [frameAsk, setFrameAsk] = useState(0);
    const goneAsksRef = useRef(0);
    const goneAsksDocRef = useRef<string | undefined>(undefined);
    useEffect(() => {
      if (!servesFrame || srcdoc === undefined) return;
      if (goneAsksDocRef.current !== srcdoc) {
        goneAsksDocRef.current = srcdoc;
        goneAsksRef.current = 0;
      }
      let cancelled = false;
      void (async () => {
        let next: string | null = null;
        try {
          next = (await frameUrlRef.current?.(srcdoc)) ?? null;
        } catch {
          next = null;
        }
        if (!cancelled && next !== null) setServedUrl(next);
      })();
      return () => {
        cancelled = true;
      };
    }, [servesFrame, srcdoc, frameAsk]);
    const servesFrameRef = useRef(servesFrame);
    servesFrameRef.current = servesFrame;
    // The frame's address: the served document, with the query and fragment
    // it starts at (`frameStart`), and a new link key for this load (`__pnk`,
    // which the guard reads and removes before the page's scripts run).
    const parked = servesFrame && parkFrame;
    const framedSrc = useMemo(() => {
      if (parked) return undefined;
      const start = servedUrl && frameStart && typeof window !== "undefined" ? servedFrameStartUrl(servedUrl, window.location.href, frameStart) : servedUrl;
      if (start === undefined) return undefined;
      if (start === "about:blank" || typeof window === "undefined") return { src: start, linkKey: null };
      // A new key for every serve, on any scheme. An address that cannot carry
      // one (not a URL) cannot load the page either: no link is taken there.
      const linkKey = newLinkKey();
      const src = withLinkKey(start, linkKey, window.location.href);
      return { src, linkKey: src === start ? null : linkKey };
    }, [servedUrl, frameStart, parked]);
    const frameSrc = framedSrc?.src;
    // The key the frame's next link offer must carry: the srcdoc's, or the
    // served address's. Armed when it changes, which is every load the host
    // starts (a reload arms its own, below).
    const armLinkOfferRef = useRef<(key: string | null) => void>(() => {});
    const expectedLinkKey = liveMode ? null : servesFrame ? framedSrc?.linkKey ?? null : framedDocument?.linkKey ?? null;
    useLayoutEffect(() => {
      armLinkOfferRef.current(expectedLinkKey);
    }, [expectedLinkKey]);

    // Error state for the bridgeScriptUrl path only: the inline path never
    // sets it (no timer, and a version mismatch there can only be a forged
    // message, which is warned about and otherwise ignored).
    const [bridgeError, setBridgeError] = useState<BridgeUnavailableInfo | null>(null);
    // A version-mismatch banner is dismissible (the older bridge keeps
    // working); reset whenever the error itself changes.
    const [bridgeErrorDismissed, setBridgeErrorDismissed] = useState(false);
    const readyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const onBridgeUnavailableRef = useRef(onBridgeUnavailable);
    onBridgeUnavailableRef.current = onBridgeUnavailable;
    // The timeout is read through a ref at arming time: the timer is armed
    // once per document load (URL or srcdoc change), never re-armed by a
    // later prop change, so a host adjusting bridgeReadyTimeoutMs after the
    // bridge is ready can never produce a false timeout.
    const bridgeReadyTimeoutMsRef = useRef(bridgeReadyTimeoutMs);
    bridgeReadyTimeoutMsRef.current = bridgeReadyTimeoutMs;
    useEffect(() => {
      if (parked || !bridgeUrl || srcdoc === undefined) return;
      setBridgeError(null);
      setBridgeErrorDismissed(false);
      const url = bridgeUrl;
      const timeoutMs = bridgeReadyTimeoutMsRef.current;
      readyTimerRef.current = setTimeout(() => {
        readyTimerRef.current = null;
        setBridgeError({ kind: "timeout", url, timeoutMs });
      }, timeoutMs);
      return () => {
        if (readyTimerRef.current !== null) clearTimeout(readyTimerRef.current);
        readyTimerRef.current = null;
      };
    }, [bridgeUrl, srcdoc, parked]);
    useEffect(() => {
      setBridgeErrorDismissed(false);
      if (bridgeError) onBridgeUnavailableRef.current?.(bridgeError);
    }, [bridgeError]);

    const handleResize = useCallback((height: number) => {
      if (liveMode) return; // live surfaces are full-viewport; height is ignored
      setIframeHeight(height);
    }, [liveMode]);

    // Composer yield while shift-selecting (multi-target drafts): fade the
    // composer as the pointer approaches, click-through when over it. Pointer
    // positions arrive from parent mousemoves AND from the bridge (the iframe
    // consumes moves over the page, so the bridge relays them).
    const [composerYield, setComposerYield] = useState<ComposerYieldState>("none");
    const composerYieldRef = useRef(composerYield);
    composerYieldRef.current = composerYield;
    const shiftHeldRef = useRef(false);
    const frameScaleRef = useRef(resolveFrameScale(frameScale));
    frameScaleRef.current = resolveFrameScale(frameScale);

    const handleYieldPointer = useCallback((clientX: number, clientY: number) => {
      if (!shiftHeldRef.current) return;
      const popover = document.querySelector("[data-comment-popover]");
      if (!popover) return;
      const rect = popover.getBoundingClientRect();
      const next = computeComposerYield(
        composerYieldRef.current,
        distanceToRect(clientX, clientY, rect),
      );
      if (next !== composerYieldRef.current) setComposerYield(next);
    }, []);

    const handleBridgePointer = useCallback(
      (x: number, y: number, shift: boolean) => {
        // The bridge is the only observer of Shift while the pointer lives
        // inside the sandbox (parent keydowns don't fire there, and window
        // blur clears our local flag when focus enters the iframe) — so the
        // relayed shift state arms/disarms the yield directly.
        shiftHeldRef.current = shift;
        if (!shift) {
          setComposerYield("none");
          return;
        }
        const iframeRect = iframeRef.current?.getBoundingClientRect();
        if (!iframeRect) return;
        const s = frameScaleRef.current;
        handleYieldPointer(iframeRect.left + x * s, iframeRect.top + y * s);
      },
      [handleYieldPointer],
    );

    // Unanchored union: the bridge reports ids with no live representation,
    // completed here with what the bridge cannot see (textless page rows it
    // was never asked to restore) and minus locally minted ids the host
    // swapped out of `annotations`. Bridge reports deliver as they arrive
    // (pass-through timing); a prop-side change delivers only when the union
    // actually changes, so a viewer with nothing to complete delivers exactly
    // the bridge list, exactly when the bridge posts it.
    const onUnanchoredChangeRef = useRef(onUnanchoredChange);
    onUnanchoredChangeRef.current = onUnanchoredChange;
    const annotationsRef = useRef(annotations);
    annotationsRef.current = annotations;
    const bridgeUnanchoredRef = useRef<readonly string[]>([]);
    const lastDeliveredUnanchoredRef = useRef("[]");
    const createdIdsRef = useRef<ReadonlySet<string>>(new Set());
    // The bridge's first report for the current document is the one that
    // follows the restore batch (the parent asks for it with
    // report-unanchored, and the bridge answers after its next complete
    // pass, empty set included). Nothing is delivered before it: a host
    // that acknowledges "the first report after a reload" must get the
    // post-restore set, never a prop-side set computed at mount.
    const bridgeReportedRef = useRef(false);
    // An in-place document swap (rawHtml or src changes on one instance):
    // the old document may still emit through the same contentWindow before
    // the new one is ready. From the swap until the next ready, bridge
    // reports belong to the old document and are dropped, and the
    // last-delivered key is reset so the new document's first answer is
    // delivered even when it equals the old one. First mount is not a swap.
    const awaitingReadyRef = useRef(false);
    const documentIdentityRef = useRef<{ rawHtml: string; src: string | undefined } | null>(null);
    const previousIdentity = documentIdentityRef.current;
    if (previousIdentity && (previousIdentity.rawHtml !== rawHtml || previousIdentity.src !== src)) {
      awaitingReadyRef.current = true;
      bridgeReportedRef.current = false;
      lastDeliveredUnanchoredRef.current = "[]";
      bridgeUnanchoredRef.current = [];
    }
    documentIdentityRef.current = { rawHtml, src };
    const deliverUnanchored = useCallback((ids: string[], onlyIfChanged: boolean) => {
      const key = JSON.stringify(ids);
      if (onlyIfChanged && key === lastDeliveredUnanchoredRef.current) return;
      lastDeliveredUnanchoredRef.current = key;
      onUnanchoredChangeRef.current?.(ids);
    }, []);
    const handleBridgeUnanchored = useCallback((ids: string[]) => {
      if (awaitingReadyRef.current) return;
      bridgeUnanchoredRef.current = ids;
      bridgeReportedRef.current = true;
      deliverUnanchored(
        mergeUnanchoredIds({
          bridgeIds: ids,
          annotations: annotationsRef.current,
          createdIds: createdIdsRef.current,
        }),
        false,
      );
    }, [deliverUnanchored]);

    // A link the bridge handed over, with the frame it was clicked in: a host
    // serving the frame can load the page's own document again with a new
    // query (`HtmlViewerFrame.reload`), in place, so no history entry is added
    // (setting the frame's `src` would push one). Read through refs: the
    // served URL is the one the frame was last given.
    const onOpenLinkRef = useRef(onOpenLink);
    onOpenLinkRef.current = onOpenLink;
    const servedUrlRef = useRef<string | undefined>(servedUrl);
    servedUrlRef.current = servedUrl;
    const openLinkWithFrame = useCallback((href: string) => {
      const frame: HtmlViewerFrame = {
        reload: (search, hash = "") => {
          const target = servesFrameRef.current ? servedFrameReloadUrl(servedUrlRef.current, window.location.href, search, hash) : null;
          const win = iframeRef.current?.contentWindow;
          if (!target || !win) return false;
          // A new load: its own link key, so the document being replaced can
          // never offer a port for the next one.
          const linkKey = newLinkKey();
          try {
            armLinkOfferRef.current(linkKey);
            win.location.replace(withLinkKey(target, linkKey, window.location.href));
            return true;
          } catch {
            return false;
          }
        },
      };
      onOpenLinkRef.current?.(href, frame);
    }, []);

    const captureDisplayedContextRef = useRef(captureDisplayedContext);
    captureDisplayedContextRef.current = captureDisplayedContext;
    const canCaptureDisplayedContext = useCallback(
      () => captureDisplayedContextRef.current && !awaitingReadyRef.current,
      [],
    );
    const onMarkerLayoutRef = useRef(onMarkerLayout);
    onMarkerLayoutRef.current = onMarkerLayout;
    // The page writes these numbers: only what lies inside the frame reaches the host, at most once a frame.
    const markerLayoutRef = useRef<{ placed: [string, number, number][]; selected: HtmlMarkerLayout["selected"] } | null>(null);
    const markerLayoutFrameRef = useRef(0);
    useEffect(() => () => cancelAnimationFrame(markerLayoutFrameRef.current), []);
    const handleMarkerLayout = useCallback(
      (placed: [string, number, number][], selected: HtmlMarkerLayout["selected"]) => {
        markerLayoutRef.current = { placed, selected };
        if (markerLayoutFrameRef.current) return;
        markerLayoutFrameRef.current = requestAnimationFrame(() => {
          markerLayoutFrameRef.current = 0;
          const report = markerLayoutRef.current;
          const frame = iframeRef.current;
          markerLayoutRef.current = null;
          if (!report || !frame) return;
          onMarkerLayoutRef.current?.(clampMarkerLayout(report.placed, report.selected, annotationsRef.current, frame.clientWidth, frame.clientHeight));
        });
      },
      [],
    );
    const hook = useHtmlAnnotation({
      canCaptureDisplayedContext,
      iframeRef,
      enabled: !readOnly,
      annotations,
      onAddAnnotation,
      onSelectAnnotation,
      selectedAnnotationId,
      mode,
      onResize: handleResize,
      live: liveSession,
      onPageChange,
      onLinkClick: onOpenLink ? openLinkWithFrame : undefined,
      onArtifactAction: actionsOn ? takeArtifactAction : undefined,
      pageFiles: filesOn ? pageFiles : undefined,
      onBridgePointer: handleBridgePointer,
      onUnanchoredChange: handleBridgeUnanchored,
      maxAdditionalTargets,
      scrollBehavior,
      scrollClear,
      onHostDraft: readOnly ? undefined : onHostDraft,
      frameScale,
      onContentWidth,
      onPageScrollUp,
      onPageTap,
      onMarkerLayout: handleMarkerLayout,
      structuralAnchors: structuralAnchors && !liveMode,
      anchorSize: inlineMode,
      draftScope,
      draftDocument: () => (src ? `src:${currentPageUrl ?? src}` : `doc:${hashDraftScope(rawHtml)}`),
    });
    createdIdsRef.current = hook.createdAnnotationIds;
    armLinkOfferRef.current = hook.armLinkOffer;
    const { clearDisplayedContext } = hook;
    useLayoutEffect(() => {
      globalContextRef.current = null;
      clearDisplayedContext();
    }, [rawHtml, src, clearDisplayedContext]);

    useEffect(() => {
      if (!bridgeReportedRef.current) return;
      deliverUnanchored(
        mergeUnanchoredIds({
          bridgeIds: bridgeUnanchoredRef.current,
          annotations,
          createdIds: hook.createdAnnotationIds,
        }),
        true,
      );
    }, [annotations, hook.createdAnnotationIds, deliverUnanchored]);

    const multiSelectActive = !readOnly && !!hook.commentPopover && hook.draftTargets.length > 0;

    // Track Shift while a multi-select draft composer is open; releasing it
    // (or losing window focus) always restores the composer.
    useEffect(() => {
      if (!multiSelectActive) {
        shiftHeldRef.current = false;
        setComposerYield("none");
        return;
      }
      const down = (e: KeyboardEvent) => {
        if (e.key === "Shift") shiftHeldRef.current = true;
      };
      const release = () => {
        shiftHeldRef.current = false;
        setComposerYield("none");
      };
      const up = (e: KeyboardEvent) => {
        if (e.key === "Shift") release();
      };
      const move = (e: MouseEvent) => {
        // Parent-side pointer (over app chrome or the composer itself).
        if (e.shiftKey) shiftHeldRef.current = true;
        handleYieldPointer(e.clientX, e.clientY);
      };
      window.addEventListener("keydown", down);
      window.addEventListener("keyup", up);
      window.addEventListener("blur", release);
      window.addEventListener("mousemove", move);
      return () => {
        window.removeEventListener("keydown", down);
        window.removeEventListener("keyup", up);
        window.removeEventListener("blur", release);
        window.removeEventListener("mousemove", move);
      };
    }, [multiSelectActive, handleYieldPointer]);

    // Chip data for the composer: semantic label + short excerpt per target.
    const targetChips = useMemo<CommentTargetChip[] | undefined>(() => {
      if (!hook.draftTargets.length) return undefined;
      return hook.draftTargets.map((t) => ({
        key: t.key,
        label: t.label,
        excerpt: t.text.replace(/\s+/g, " ").trim().slice(0, 80),
      }));
    }, [hook.draftTargets]);

    // In the host's text (`inline`): a pin on one element is named in the box's header by its tag and its
    // label ("rect · Pro, W3"; the bridge's quote for an element with no text is "[element: Pro, W3]"), and
    // the row of chips shows only once a second element is added (shift-click).
    const inlinePinHeader = useMemo(() => {
      const first = hook.draftTargets[0];
      if (!inlineMode || !first) return undefined;
      const tag = (first.context?.tag ?? first.anchor?.tagName ?? "").toLowerCase();
      const words = first.text.replace(/\s+/g, " ").trim();
      const named = /^\[element: ([^\]]*)\]$/.exec(words);
      const label = (named ? named[1]!.trim() : words) || first.label || "";
      const short = label.length > 80 ? `${label.slice(0, 80)}…` : label;
      return [tag, short].filter(Boolean).join(" · ") || undefined;
    }, [inlineMode, hook.draftTargets]);
    const shownChips = inlineMode && (targetChips?.length ?? 0) < 2 ? undefined : targetChips;

    // Ask AI from a pinpoint draft: which element(s) the question is about,
    // in the identity lines the feedback export prints (no outline).
    const askAIElementDetail = useMemo(
      () => elementIdentityForAskAI(hook.draftTargets) || undefined,
      [hook.draftTargets],
    );

    // Registered in the commit that inserts the iframe (a layout effect), so
    // the bridge's `ready` can never arrive before anyone listens: a passive
    // effect can run after a fast srcdoc frame has already posted it, and a
    // lost ready leaves the bridge unconfigured for good (seen on a Linux
    // WebKit runner, the Inbox surface's proof).
    useLayoutEffect(() => {
      function handler(e: MessageEvent<unknown>) {
        if (!e.source || e.source !== bridgeWindowOf(iframeRef.current, liveSessionRef.current)) return;
        // Live sessions verify origin + token before reading anything.
        const live = liveSessionRef.current;
        if (live && rejectsLiveMessage(live, e.origin, e.data)) return;
        if (
          servesFrameRef.current
          && typeof e.data === "object"
          && e.data !== null
          && (e.data as { type?: unknown }).type === HTML_VIEWER_FRAME_GONE
        ) {
          if (goneAsksRef.current < 2) {
            goneAsksRef.current += 1;
            // Blank first, so the same URL kept again (the host had pushed it out) still navigates.
            setServedUrl("about:blank");
            setFrameAsk((n) => n + 1);
          }
          return;
        }
        if (isBridgeReadyMessage(e.data)) {
          // Protocol stamp: one console warning on drift, naming both
          // versions. The ready is still honored (an older bridge answers
          // every message shape it knows); on the bridgeScriptUrl path the
          // surface additionally shows its error banner, because there the
          // drift is a real deployment state (a cached asset from a previous
          // package version) rather than a forged message.
          const verdict = checkBridgeProtocolVersion(e.data);
          const url = bridgeUrlRef.current;
          if (!verdict.ok) {
            console.warn(formatBridgeProtocolWarning(verdict, url));
          }
          if (url) {
            if (readyTimerRef.current !== null) {
              clearTimeout(readyTimerRef.current);
              readyTimerRef.current = null;
            }
            setBridgeError(
              verdict.ok
                ? null
                : {
                    kind: "version-mismatch",
                    url,
                    expectedVersion: verdict.expected,
                    reportedVersion: verdict.reported,
                  },
            );
          }
          globalContextRef.current = null;
          clearDisplayedContext();
          readyGenerationRef.current += 1;
          setIframeReadyVersion((version) => version + 1);
          setPrintReady(true);
          setVimBridgePhase("inactive");
          setVimHudCommand(null);
          setVimHelpOpen(false);
          // Live ready carries the page identity (validated like page-change)
          // so reloads and cross-page navigations re-anchor the restore filter.
          if (live && isRecord(e.data)) {
            const pageUrl = e.data.pageUrl;
            if (
              typeof pageUrl === "string"
              && pageUrl.length > 0
              && pageUrl.length <= MAX_PAGE_URL_LENGTH
            ) {
              onPageChangeRef.current?.(pageUrl);
            }
          }
          return;
        }
        if (isRecord(e.data) && e.data.type === `${PREFIX}displayed-context`) {
          const request = globalContextRef.current;
          if (!request || request.reply || request.generation !== readyGenerationRef.current || !canCaptureDisplayedContext()) return;
          const message = parseBridgeMessage(e.data);
          if (message?.type === `${PREFIX}displayed-context` && message.id === request.id) {
            request.reply = { snapshot: message.displayedContext };
          }
          return;
        }
        // Interact/Annotate mode messages ride the same authenticated path:
        // live sessions already rejected wrong-origin/tokenless data above.
        if (isRecord(e.data) && e.data.type === `${PREFIX}annotate-exit`) {
          onAnnotateModeExitRef.current?.();
          return;
        }
        if (isRecord(e.data) && e.data.type === `${PREFIX}annotate-toggle`) {
          onAnnotateModeToggleRef.current?.();
          return;
        }
        if (isRecord(e.data) && e.data.type === `${PREFIX}tools-toggle`) {
          onToolsToggleRef.current?.();
          return;
        }
        if (isRecord(e.data) && e.data.type === `${PREFIX}step`) {
          // The page itself can post this message, so it is honored only for
          // a key the person pressed: the frame holds focus, the surface is
          // armed (or the host takes steps in Interact), and at most one step
          // per STEP_MESSAGE_MIN_INTERVAL_MS (a page cannot push itself out of
          // view by posting in a loop).
          const dir = e.data.dir;
          if (!(annotateModeActiveRef.current || stepInInteractRef.current) || (dir !== 1 && dir !== -1)) return;
          if (document.activeElement !== iframeRef.current) return;
          const now = Date.now();
          if (now - lastStepAtRef.current < STEP_MESSAGE_MIN_INTERVAL_MS) return;
          lastStepAtRef.current = now;
          onStepRef.current?.(dir);
          return;
        }
        if (isRecord(e.data) && e.data.type === `${PREFIX}page-escape`) {
          // Like a step, the page could post this itself: honored only for a
          // key pressed in the frame, in Interact, at most once per interval.
          if (annotateModeActiveRef.current) return;
          if (document.activeElement !== iframeRef.current) return;
          const now = Date.now();
          if (now - lastPageEscapeAtRef.current < STEP_MESSAGE_MIN_INTERVAL_MS) return;
          lastPageEscapeAtRef.current = now;
          onPageEscapeRef.current?.();
          return;
        }
        const vimCopy = parseVimBridgeCopy(e.data);
        if (vimCopy !== null) {
          const iframe = iframeRef.current;
          if (
            !readOnly
            && vimModeEnabled
            && iframe
            && document.activeElement === iframe
          ) {
            copyTextPreservingFocus(vimCopy, iframe);
          }
          return;
        }
        if (!vimHudActive) return;
        const vimHelp = parseVimBridgeHelp(e.data);
        if (vimHelp !== null) {
          setVimHelpOpen(vimHelp);
          return;
        }
        const vimState = parseVimBridgeState(e.data);
        if (vimState) {
          setVimBridgePhase(vimState);
          return;
        }
        const vimCommand = parseVimBridgeCommand(e.data);
        if (vimCommand) {
          vimHudSequenceRef.current += 1;
          setVimHudCommand(createVimHudCommand(
            vimHudSequenceRef.current,
            vimCommand.actionId,
            vimCommand.key,
            vimCommand.context,
          ));
        }
      }
      return listenBridgeMessages(handler);
    }, [readOnly, vimHudActive, vimModeEnabled, canCaptureDisplayedContext, clearDisplayedContext]);

    useEffect(() => {
      if (vimHudActive) return;
      setVimBridgePhase("inactive");
      setVimHudCommand(null);
      setVimHelpOpen(false);
    }, [vimHudActive]);

    const handleVimHelpOpenChange = useCallback((open: boolean) => {
      setVimHelpOpen(open);
      postToBridge(
        { type: `${PREFIX}set-vim-help`, open },
      );
    }, []);

    const handleVimHudFocusLeave = useCallback(() => {
      if (iframeRef.current === document.activeElement) return;
      setIframeFocused(false);
    }, []);

    const focusVimDocument = useCallback((): boolean => {
      const iframe = iframeRef.current;
      if (readOnly || !vimModeEnabled || !iframe) return false;
      if (document.activeElement === iframe) return false;
      iframe.focus({ preventScroll: true });
      if (document.activeElement !== iframe) return false;
      postToBridge(
        { type: `${PREFIX}focus-vim` },
      );
      return true;
    }, [readOnly, vimModeEnabled]);

    // A composer hidden with its target (a slide the page hid) is not on
    // screen: it neither blocks Vim's document focus nor counts as an open
    // overlay. Escape still closes it, as its own rung (below).
    const composerShown = !!hook.commentPopover && hook.pinVisible;
    const composerHidden = !!hook.commentPopover && !hook.pinVisible;

    // The composer's textarea has the focus, out of the page's frame, so the
    // browser's copy has no selection: Ctrl+C copies the selected words (or a
    // pinned element's text). The person's own selection still wins.
    useHighlightCopy(!readOnly && composerShown ? hook.commentPopover?.selectedText : null);

    useVimDocumentFocus({
      enabled: !readOnly && vimModeEnabled,
      blocked: !!hook.toolbarState || composerShown || !!hook.quickLabelPicker,
      focusDocument: focusVimDocument,
    });

    // Restore filter for live multi-page sessions: only annotations made on
    // the current page (or without page identity) are pushed for restoration.
    // Numbering (sync-annotations) still ships the FULL list: numbers are
    // parent-authoritative and global across pages, matching export.
    const forCurrentPage = useCallback(
      (anns: Annotation[]) =>
        anns.filter((a) => !a.pageUrl || a.pageUrl === currentPageUrl),
      [currentPageUrl],
    );

    useEffect(() => {
      if (iframeReadyVersion === 0) return;
      const restorable = forCurrentPage(annotations);
      if (restorable.length > 0) {
        hook.applyAnnotations(restorable);
      }
      // A fresh document: the bridge starts from an empty set and would stay
      // silent when everything restores. Ask for one complete report after
      // this restore batch (posted after it, so the answering pass sees it),
      // which becomes this document's first delivery, empty set included.
      awaitingReadyRef.current = false;
      bridgeReportedRef.current = false;
      postToBridge({ type: `${PREFIX}report-unanchored` });
    }, [iframeReadyVersion]); // eslint-disable-line react-hooks/exhaustive-deps

    // reopenComment asked before the bridge was ready: posted once it is,
    // after the saved annotations above are drawn.
    const pendingReopenRef = useRef<Record<string, unknown> | null>(null);
    // A bridge that never answers restore-draft (an older cached asset): after
    // REOPEN_ANSWER_MS the host gets the words back through its onMissing.
    const postReopenRef = useRef<(message: Record<string, unknown>) => void>(() => {});
    const reopenTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>());
    postReopenRef.current = (message: Record<string, unknown>) => {
      postToBridge(message);
      const id = typeof message.id === "string" ? message.id : null;
      if (!id) return;
      const timer = setTimeout(() => {
        reopenTimersRef.current.delete(timer);
        hook.expireReopen(id);
      }, REOPEN_ANSWER_MS);
      reopenTimersRef.current.add(timer);
    };
    // Gone before the answer: the host is not told later (it kept the words as the viewer went).
    useEffect(() => {
      const timers = reopenTimersRef.current;
      return () => {
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
      };
    }, []);
    const iframeReadyRef = useRef(iframeReadyVersion);
    iframeReadyRef.current = iframeReadyVersion;
    useEffect(() => {
      if (iframeReadyVersion === 0 || !pendingReopenRef.current) return;
      const message = pendingReopenRef.current;
      pendingReopenRef.current = null;
      postReopenRef.current(message);
    }, [iframeReadyVersion, postToBridge]);

    // A linked document opened from a `#`-carrying link: the srcdoc document
    // has no URL, so the fragment is replayed once its bridge is ready.
    useEffect(() => {
      if (iframeReadyVersion === 0 || !initialFragment) return;
      postToBridge({ type: `${PREFIX}scroll-to-fragment`, fragment: initialFragment });
    }, [iframeReadyVersion, initialFragment, postToBridge]);

    // Live page navigation with a ready iframe: explicitly clear the previous
    // page's marks, then re-apply the filtered set. Relying on dead anchors to
    // hide pins would risk cross-page text-search false matches and waste
    // reconcile budget.
    const lastAppliedPageRef = useRef<string | undefined>(currentPageUrl);
    useEffect(() => {
      if (lastAppliedPageRef.current === currentPageUrl) return;
      lastAppliedPageRef.current = currentPageUrl;
      if (iframeReadyVersion === 0) return;
      postToBridge({ type: `${PREFIX}clear-marks` });
      const restorable = forCurrentPage(annotations);
      if (restorable.length > 0) {
        hook.applyAnnotations(restorable);
      }
      // clear-marks drops the bridge's synced numbering; re-establish it so
      // restored markers keep their export-matching global numbers.
      postToBridge({
        type: `${PREFIX}sync-annotations`,
        annotations: buildSyncNumbering(annotations),
      });
      // A new page is a new restore batch: report its complete set once, and
      // deliver nothing computed against the previous page's report until
      // that answer arrives.
      bridgeReportedRef.current = false;
      postToBridge({ type: `${PREFIX}report-unanchored` });
    }, [currentPageUrl, iframeReadyVersion]); // eslint-disable-line react-hooks/exhaustive-deps

    // Placed-marker numbering is parent-authoritative and matches the
    // numbers exportAnnotations writes into the submitted feedback: the full
    // list INCLUDING globals is numbered by ARRAY position (the export's
    // effective order — its sort keys tie for raw-HTML annotations), and
    // globals then ship no entry (no page location) — see buildSyncNumbering
    // for the contract. Renumbers on delete; the bridge's own registration
    // order is only a pre-sync fallback.
    useEffect(() => {
      if (iframeReadyVersion === 0) return;
      postToBridge(
        { type: `${PREFIX}sync-annotations`, annotations: buildSyncNumbering(annotations) },
      );
    }, [iframeReadyVersion, annotations]);

    // Tell the bridge the current input method (drag vs pinpoint). Re-posts on
    // ready (fresh iframe) and whenever the user switches it in the toolstrip.
    useEffect(() => {
      if (iframeReadyVersion === 0) return;
      postToBridge(
        { type: `${PREFIX}set-input-method`, method: inputMethod },
      );
    }, [iframeReadyVersion, inputMethod]);

    const displayedContextConfiguredRef = useRef(false);
    useEffect(() => {
      if (iframeReadyVersion === 0 || (!captureDisplayedContext && !displayedContextConfiguredRef.current)) return;
      displayedContextConfiguredRef.current = captureDisplayedContext;
      postToBridge({ type: `${PREFIX}set-displayed-context`, attributes: displayedContextConfig ?? [] });
    }, [iframeReadyVersion, displayedContextConfig, captureDisplayedContext, postToBridge]);

    // Tell the bridge whether Annotate is armed. Same re-post pattern as
    // set-input-method, so the mode survives live page changes / HMR reloads
    // and bridge re-injection without ever reloading the iframe.
    useEffect(() => {
      if (iframeReadyVersion === 0) return;
      postToBridge(
        { type: `${PREFIX}set-annotate-mode`, active: annotateModeActive },
      );
    }, [iframeReadyVersion, annotateModeActive]);

    useEffect(() => {
      if (iframeReadyVersion === 0) return;
      postToBridge(
        { type: `${PREFIX}set-marks-hidden`, hidden: marksHidden },
      );
    }, [iframeReadyVersion, marksHidden, postToBridge]);

    // The page's forms and in-page links work as in a tab (`pageNavigation`).
    useEffect(() => {
      if (iframeReadyVersion === 0 || !pageNavigation || liveMode) return;
      postToBridge({ type: `${PREFIX}set-page-navigation`, active: true });
    }, [iframeReadyVersion, pageNavigation, liveMode]);

    // A native host decides link navigations itself (`hostNavigates`).
    useEffect(() => {
      if (iframeReadyVersion === 0 || !hostNavigates) return;
      postToBridge({ type: `${PREFIX}set-host-navigates`, active: true });
    }, [iframeReadyVersion, hostNavigates]);

    // The page reports a host's own controls read (`onContentWidth`,
    // `onPageScrollUp`, `onPageTap`), and the scale the bridge needs to measure
    // a tap or a scroll in screen pixels. A viewer that never asked posts
    // nothing, and the bridge then neither listens nor reports.
    const wantsContentWidth = !!onContentWidth;
    const wantsScrollUp = !!onPageScrollUp;
    const wantsTap = !!onPageTap;
    const reportScale = resolveFrameScale(frameScale);
    const pageReportsAskedRef = useRef(false);
    useEffect(() => {
      const wants = wantsContentWidth || wantsScrollUp || wantsTap;
      if (iframeReadyVersion === 0 || (!wants && !pageReportsAskedRef.current)) return;
      pageReportsAskedRef.current = wants;
      postToBridge({
        type: `${PREFIX}set-page-reports`,
        contentWidth: wantsContentWidth,
        scrollUp: wantsScrollUp,
        tap: wantsTap,
        scale: reportScale,
      });
    }, [iframeReadyVersion, wantsContentWidth, wantsScrollUp, wantsTap, reportScale]);

    // Selections made with a finger (`touchSelection`). A viewer that never
    // asked posts nothing.
    const touchSelectionAskedRef = useRef(false);
    useEffect(() => {
      if (iframeReadyVersion === 0 || (!touchSelection && !touchSelectionAskedRef.current)) return;
      touchSelectionAskedRef.current = touchSelection;
      postToBridge({ type: `${PREFIX}set-touch-selection`, active: touchSelection });
    }, [iframeReadyVersion, touchSelection]);

    // Structural anchors (`structuralAnchors`): the bridge builds one for an element it could not anchor
    // otherwise. A viewer that never asked posts nothing. (Restore carries its own flag on each message.)
    const structuralAskedRef = useRef(false);
    useEffect(() => {
      const active = structuralAnchors && !liveMode;
      if (iframeReadyVersion === 0 || (!active && !structuralAskedRef.current)) return;
      structuralAskedRef.current = active;
      postToBridge({ type: `${PREFIX}set-structural-anchors`, active });
    }, [iframeReadyVersion, structuralAnchors, liveMode]);

    // In the host's text (`inline`) a marker sits above its element, on its top edge, so it never covers a
    // small one (a chart's bar). Every other viewer never asks: the clicked point, as always.
    useEffect(() => {
      if (iframeReadyVersion === 0 || !inlineMode) return;
      postToBridge({ type: `${PREFIX}set-markers-above`, active: true });
    }, [iframeReadyVersion, inlineMode]);

    // The host's look per comment (`markerStates`). A viewer that never asked posts nothing.
    const ownsMarkers = markerStates !== undefined;
    const markerStatesKey = ownsMarkers ? JSON.stringify(markerStates) : null;
    const markerStatesAskedRef = useRef(false);
    useEffect(() => {
      if (iframeReadyVersion === 0 || (!ownsMarkers && !markerStatesAskedRef.current)) return;
      markerStatesAskedRef.current = ownsMarkers;
      postToBridge({ type: `${PREFIX}set-marker-states`, states: markerStates ?? null });
    }, [iframeReadyVersion, markerStatesKey, ownsMarkers]); // eslint-disable-line react-hooks/exhaustive-deps

    // With `markerStates`, `annotations` is the whole set: what came or went since the page drew is drawn or taken
    // away. A new document (or live page) was drawn whole by the restore above.
    const drawnRef = useRef<{ load: string; ids: Set<string> }>({ load: "", ids: new Set() });
    useEffect(() => {
      if (iframeReadyVersion === 0 || !ownsMarkers) return;
      const drawable = forCurrentPage(annotations).filter((a) => a.type !== AnnotationType.GLOBAL_COMMENT);
      const ids = new Set(drawable.map((a) => a.id));
      const load = `${iframeReadyVersion}|${currentPageUrl ?? ""}`;
      const drawn = drawnRef.current;
      drawnRef.current = { load, ids };
      if (drawn.load !== load) return;
      for (const id of drawn.ids) if (!ids.has(id)) hook.removeHighlight(id);
      const added = drawable.filter((a) => !drawn.ids.has(a.id) && !hook.createdAnnotationIds.has(a.id));
      if (added.length > 0) hook.applyAnnotations(added);
    }, [iframeReadyVersion, currentPageUrl, annotations, ownsMarkers]); // eslint-disable-line react-hooks/exhaustive-deps

    // Where the markers are (`onMarkerLayout`). A viewer that never asked posts nothing, and the bridge never measures.
    const wantsMarkerLayout = !!onMarkerLayout;
    const markerLayoutAskedRef = useRef(false);
    useEffect(() => {
      if (iframeReadyVersion === 0 || (!wantsMarkerLayout && !markerLayoutAskedRef.current)) return;
      markerLayoutAskedRef.current = wantsMarkerLayout;
      postToBridge({ type: `${PREFIX}set-marker-layout`, active: wantsMarkerLayout });
    }, [iframeReadyVersion, wantsMarkerLayout]);

    // The hidden composer's Escape rung: with focus outside the iframe,
    // Escape closes the hidden draft (its text stays in the draft store) and
    // is used, so the next press reaches the rest of the ladder. Capture
    // phase, so it runs before the Vim document-focus rung. Inside the
    // iframe the bridge closes the draft and the hook closes the composer.
    const handleCommentCloseRef = useRef(hook.handleCommentClose);
    handleCommentCloseRef.current = hook.handleCommentClose;
    useEffect(() => {
      if (readOnly || !composerHidden) return;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return;
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
        if (document.querySelector('[data-plannotator-confirm-dialog="true"]')) return;
        e.preventDefault();
        handleCommentCloseRef.current();
      };
      window.addEventListener('keydown', onKeyDown, true);
      return () => window.removeEventListener('keydown', onKeyDown, true);
    }, [readOnly, composerHidden]);

    // Parent-side Esc rung: with focus outside the iframe the bridge never
    // sees the keydown. Any open composer/toolbar/picker still closes first —
    // their state is read from this render's closure, so an Esc that closed
    // one this same keydown is not double-consumed here.
    useEffect(() => {
      if (readOnly || !annotateModeActive || !onAnnotateModeExit) return;
      const overlayOpen =
        !!hook.toolbarState || !!hook.commentPopover || !!hook.quickLabelPicker || !!globalCommentPopover;
      const onKeyDown = (e: KeyboardEvent) => {
        if (e.key !== 'Escape' || e.defaultPrevented) return;
        // A hidden composer is closed by its own rung above.
        if (overlayOpen) return;
        // A text field or dialog owns its own Escape.
        const target = e.target as HTMLElement | null;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return;
        if (document.querySelector('[data-plannotator-confirm-dialog="true"]')) return;
        if (inlineMode) {
          // In the host's text: something of the host's that is open anywhere in the window (a menu, a list, a
          // dialog, a sheet, a popover) closes first, wherever the focus is.
          if (e.isComposing || hostOverlayOpen()) return;
          // This Escape is used: the host's own ladder (the thread under the page) does not also run.
          e.preventDefault();
          e.stopPropagation();
        }
        onAnnotateModeExit();
      };
      // In the host's text the rung runs first (capture), ahead of the host's own window listeners.
      window.addEventListener('keydown', onKeyDown, inlineMode);
      return () => window.removeEventListener('keydown', onKeyDown, inlineMode);
    }, [
      readOnly,
      annotateModeActive,
      onAnnotateModeExit,
      inlineMode,
      hook.toolbarState,
      hook.commentPopover,
      hook.quickLabelPicker,
      globalCommentPopover,
    ]);

    useEffect(() => {
      if (iframeReadyVersion === 0) return;
      const iframe = iframeRef.current;
      postToBridge(
        {
          type: `${PREFIX}set-vim-mode`,
          enabled: !readOnly && vimModeEnabled,
          hudEnabled: vimHudEnabled,
          mode,
        },
      );
      if (!readOnly && vimModeEnabled && iframe && iframe === document.activeElement) {
        // The initial parent focus can land before the sandbox bridge is ready.
        // Reassert it after configuration so raw HTML enters BLOCK immediately,
        // matching the Markdown surface instead of waiting for the first key.
        postToBridge(
          { type: `${PREFIX}focus-vim` },
        );
      }
    }, [iframeReadyVersion, mode, readOnly, vimHudEnabled, vimModeEnabled]);

    const vimOverlayWasOpenRef = useRef(false);
    useEffect(() => {
      const overlayOpen = !!hook.toolbarState || composerShown || !!hook.quickLabelPicker;
      const wasOpen = vimOverlayWasOpenRef.current;
      vimOverlayWasOpenRef.current = overlayOpen;
      if (
        !readOnly
        && vimModeEnabled
        && wasOpen
        && !overlayOpen
        && (document.activeElement === document.body || document.activeElement === null)
      ) {
        iframeRef.current?.focus({ preventScroll: true });
        postToBridge(
          { type: `${PREFIX}focus-vim` },
        );
      }
    }, [composerShown, hook.quickLabelPicker, hook.toolbarState, readOnly, vimModeEnabled]);

    useEffect(() => {
      if (iframeReadyVersion === 0) return;
      function sendTheme() {
        const tokens = buildThemeTokenPayload(readThemeTokens(), hostTheme);
        if (ownsMarkers && iframeRef.current) {
          const style = getComputedStyle(iframeRef.current);
          for (const key of MARKER_TOKENS) {
            const value = style.getPropertyValue(key).trim();
            if (value) tokens[key] = value;
          }
        }
        postToBridge(
          {
            type: `${PREFIX}theme`,
            tokens,
            isLight: isLightTheme(),
            hostTheme,
          },
        );
      }
      sendTheme();
      const observer = new MutationObserver(sendTheme);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style"],
      });
      return () => observer.disconnect();
    }, [iframeReadyVersion, hostTheme, ownsMarkers]);

    useImperativeHandle(ref, () => ({
      removeHighlight: hook.removeHighlight,
      clearAllHighlights: hook.clearAllHighlights,
      print: !liveMode && printReady ? () => postToBridge({ type: `${PREFIX}print` }) : undefined,
      // Shared/draft restores respect the live page filter too.
      applySharedAnnotations: (anns: Annotation[]) =>
        hook.applyAnnotations(forCurrentPage(anns)),
      stepPin: (direction: "parent" | "child") =>
        postToBridge({ type: `${PREFIX}step-pin`, direction }),
      revealPin: (options?: { clearBottom?: number }) =>
        postToBridge({
          type: `${PREFIX}reveal-pin`,
          // Measured in the parent; the bridge reads the page's own pixels.
          ...(options?.clearBottom ? { clearBottom: options.clearBottom / frameScaleRef.current } : {}),
        }),
      // A comment being written when its file closed, put back by the host:
      // the bridge pins its element again (or selects its words again) and
      // the composer opens holding its words. Not in live sessions.
      reopenComment: (annotation: Annotation, onMissing?: () => void) => {
        if (readOnly || liveMode) return false;
        const message = hook.prepareReopen(annotation, onMissing);
        if (!message) return false;
        if (iframeReadyRef.current > 0) postReopenRef.current(message);
        else pendingReopenRef.current = message;
        return true;
      },
      peekComment: () => (readOnly || liveMode ? null : hook.peekComment()),
    }));

    const closeGlobalComment = useCallback(() => {
      globalContextRef.current = null;
      setGlobalCommentPopover(null);
    }, []);

    const handleGlobalCommentSubmit = useCallback(
      (text: string, images?: ImageAttachment[], mentions?: readonly string[]) => {
        if (readOnly) return;
        const displayedContext = captureDisplayedContextRef.current
          ? globalContextRef.current?.reply?.snapshot
          : undefined;
        onAddAnnotation({
          id: `global-${Date.now()}`,
          blockId: "",
          startOffset: 0,
          endOffset: 0,
          type: AnnotationType.GLOBAL_COMMENT,
          text: text.trim(),
          originalText: "",
          author: getIdentity(),
          createdA: Date.now(),
          images,
          ...(mentions && mentions.length > 0 ? { mentions } : {}),
          ...(displayedContext ? { displayedContext } : {}),
        });
        // Closed only after the host took the comment: an add that throws
        // leaves the composer open with the words.
        closeGlobalComment();
      },
      [closeGlobalComment, onAddAnnotation, readOnly],
    );

    useEffect(() => {
      if (readOnly) closeGlobalComment();
    }, [closeGlobalComment, readOnly]);

    // In the host's text (`inline`): no chrome of the viewer's own.
    const inlineFrame = !fullViewport && !liveMode && inline ? inline : null;
    const hasActionButtons = !inlineFrame && (!readOnly || Boolean(diffAvailable && onToggleDiff));

    // Document-level controls (attachments + global comment). Shared between the
    // normal layout (bar above the card) and full-viewport (floating overlay), so
    // edge-to-edge HTML keeps these affordances rather than dropping them.
    const actionButtons = (
      <>
        {diffAvailable && onToggleDiff && (
          <button
            onClick={onToggleDiff}
            className={`flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded-md transition-colors cursor-pointer ${diffActive ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground bg-muted/50 hover:bg-muted"}`}
            title={diffActive ? "Hide changes vs previous version" : "Show changes vs previous version"}
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 21L3 16.5m0 0L7.5 12M3 16.5h13.5m0-9L21 3m0 0l-4.5 4.5M21 3H7.5" />
            </svg>
            <span>{diffActive ? "Hide changes" : "Show changes"}</span>
          </button>
        )}
        {!readOnly && onAddGlobalAttachment && onRemoveGlobalAttachment && (
          <AttachmentsButton
            images={globalAttachments}
            onAdd={onAddGlobalAttachment}
            onRemove={onRemoveGlobalAttachment}
            variant="toolbar"
          />
        )}
        {!readOnly && (
          <button
            ref={globalCommentButtonRef}
            onClick={() => {
              const anchorEl = globalCommentButtonRef.current;
              if (!anchorEl) return;
              // One kept draft per live-app URL (src), else per document: a
              // hash of its text, taken only when the composer opens, so two
              // documents never share a draft.
              const draftKey = `html:global:${src ? `src:${src}` : `doc:${hashDraftScope(rawHtml)}`}`;
              setGlobalCommentPopover({ anchorEl, contextText: "", draftKey });
              globalContextRef.current = null;
              if (canCaptureDisplayedContext()) {
                const id = `global-context-${++globalContextSequenceRef.current}`;
                globalContextRef.current = { id, generation: readyGenerationRef.current };
                postToBridge({ type: `${PREFIX}displayed-context-request`, id });
              }
            }}
            className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-muted-foreground hover:text-foreground bg-muted/50 hover:bg-muted rounded-md transition-colors cursor-pointer"
            title={globalCommentLabel("addTitle", "Add global comment")}
            // print.css hides this button by today's title; a host's title keeps it hidden through this mark.
            data-print-hide={hasGlobalCommentLabel("addTitle") ? "" : undefined}
          >
            <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.087.16 2.185.283 3.293.369V21l4.076-4.076a1.526 1.526 0 011.037-.443 48.282 48.282 0 005.68-.494c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0012 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018z" />
            </svg>
            <span>Comment</span>
          </button>
        )}
      </>
    );

    return (
      <>
        <div
          data-print-html={liveMode ? undefined : ""}
          className={`relative w-full${fullViewport ? " h-full flex flex-col" : ""}`}
          style={fullViewport ? undefined : { maxWidth: maxWidth ?? undefined }}
        >
          {/* Action bar — above the iframe in normal mode (outside overflow:hidden). */}
          {!fullViewport && hasActionButtons && (
            <div data-print-hide className="flex justify-end gap-1 md:gap-2 mb-2">
              {actionButtons}
            </div>
          )}

          <article
            data-print-region="article"
            className={fullViewport ? "relative overflow-hidden w-full flex-1" : inlineFrame ? "relative overflow-hidden w-full" : "relative bg-card rounded-xl shadow-xl overflow-hidden w-full"}
          >
            {/* Armed affordance: a subtle accent ring floats over the iframe
                while Annotate is armed (hosts that wire the toggle only).
                Overlaid + pointer-transparent, so it never shifts layout and
                never eats a click; an inset shadow on the article itself
                would paint UNDER the covering iframe. */}
            {!readOnly && !inlineFrame && annotateModeActive && (onAnnotateModeExit || onAnnotateModeToggle) && (
              <div
                aria-hidden
                data-print-hide
                data-annotate-armed-ring
                className="pointer-events-none absolute inset-0 z-10"
                style={{ boxShadow: "inset 0 0 0 2px color-mix(in srgb, var(--primary) 45%, transparent)" }}
              />
            )}
            {/* Full-viewport mode has no card chrome, so float the same controls
                over the top-right of the iframe (with a backdrop so they read over
                any HTML). The selection toolbar is portaled separately. */}
            {fullViewport && !hideControls && hasActionButtons && (
              <div
                data-print-hide
                className="absolute top-3 right-3 z-10 flex items-center gap-1 md:gap-2 rounded-lg border border-border/50 bg-background/80 px-1.5 py-1 shadow-md backdrop-blur-sm"
              >
                {actionButtons}
              </div>
            )}
            {/* bridgeScriptUrl path only: the bridge did not come up (no
                ready within the timeout, or a stale asset's version). Floated
                over the top of the iframe so it never changes the layout the
                page renders in; the page itself stays visible. A host that
                renders its own notice from onBridgeUnavailable passes
                bridgeErrorDisplay="none" and no strip is rendered at all. */}
            {bridgeError && !bridgeErrorDismissed && bridgeErrorDisplay !== "none" && (
              <div
                role="alert"
                data-print-hide
                data-bridge-error={bridgeError.kind}
                className="absolute inset-x-0 top-0 z-20 border-b border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive backdrop-blur-sm"
                style={{ display: "flex", alignItems: "flex-start", gap: 8 }}
              >
                <span style={{ flex: 1 }}>{formatBridgeUnavailableMessage(bridgeError)}</span>
                {/* Only the mismatch state is dismissible: the older bridge
                    still works there. A timeout leaves a dead surface, so
                    that banner stays. Inline styles on purpose: hosts that
                    build the guides.show viewer scan this file for utility
                    classes, and this banner must not grow that stylesheet. */}
                {bridgeError.kind === "version-mismatch" && (
                  <button
                    type="button"
                    data-bridge-error-dismiss
                    aria-label="Dismiss"
                    style={{ flexShrink: 0, borderRadius: 4, padding: "2px 6px", fontWeight: 500, cursor: "pointer", background: "transparent", border: "1px solid currentColor", color: "inherit" }}
                    onClick={() => setBridgeErrorDismissed(true)}
                  >
                    Dismiss
                  </button>
                )}
              </div>
            )}
            {/* Live proxied-app mode navigates a real loopback origin: no
                sandbox (the user's own app needs cookies, storage, and
                same-origin XHR) and no srcdoc, unless a host passes `liveSandbox`. A host-served frame
                (`frameUrl`) keeps the srcdoc frame's sandbox. Srcdoc mode is
                unchanged. */}
            {webview && src ? (
              <webview
                ref={iframeRef as unknown as Ref<HTMLWebViewElement>}
                src={src}
                style={{ width: "100%", height: "100%", border: "none", display: "flex" }}
                title={title}
                onFocus={() => setIframeFocused(true)}
                onBlur={() => setIframeFocused(false)}
              />
            ) : !parked && <iframe
              key={resourcePolicy ?? "default"}
              ref={iframeRef}
              allowFullScreen
              {...(src
                ? { src, ...(liveSandbox ? { sandbox: liveSandbox } : {}) }
                : servesFrame
                  ? { src: frameSrc, sandbox: srcdocSandbox(sandbox, hostNavigates) }
                  : { srcDoc: srcdoc, sandbox: resourcePolicy ? (sandbox ?? "allow-scripts") : srcdocSandbox(sandbox, hostNavigates) })}
              style={{
                width: "100%",
                height: fullViewport ? "100%" : `${inlineFrame ? inlineFrame.height : iframeHeight}px`,
                ...(!liveMode ? { "--pn-html-print-height": `${inlineFrame ? inlineFrame.height : iframeHeight}px` } : {}),
                border: "none",
                display: "block",
                colorScheme: inlineFrame?.colorScheme ?? "auto",
                ...(inlineFrame ? { background: "transparent" } : {}),
                outline: !readOnly && vimModeEnabled ? "none" : undefined,
              }}
              title={title}
              onMouseLeave={pointerLeft}
              onFocus={() => setIframeFocused(true)}
              onBlur={(event) => {
                if (
                  event.relatedTarget instanceof Element
                  && event.relatedTarget.closest('[data-vim-key-hud]')
                ) {
                  return;
                }
                setIframeFocused(false);
              }}
            />}
          </article>
        </div>

        {vimHudActive
          && (vimHelpOpen || (
            vimHudKeyPanelEnabled
            && vimBridgePhase !== "inactive"
          ))
          && (iframeFocused || vimBridgePhase === "action" || vimHelpOpen)
          && createPortal(
            <VimKeyHud
              command={vimHudCommand}
              phase={getVimHudPhase(vimBridgePhase, vimHudCommand?.actionId)}
              inputMethod={inputMethod}
              expanded={vimHelpOpen}
              onExpandedChange={handleVimHelpOpenChange}
              onHide={
                onVimHudKeyPanelChange
                  ? () => {
                    handleVimHelpOpenChange(false);
                    onVimHudKeyPanelChange(false);
                  }
                  : undefined
              }
              onFocusLeave={handleVimHudFocusLeave}
            />,
            document.body,
          )}

        {/* Toolbar portal */}
        {!readOnly && hook.toolbarState &&
          createPortal(
            <AnnotationToolbar
              positionMode="center-above"
              element={hook.toolbarState.element}
              copyText={hook.toolbarState.selectionText}
              getRichCopy={getRichCopyEnabled() ? hook.toolbarState.getRichCopy : undefined}
              touchAnchorRect={hook.toolbarState.getAnchorRect}
              // HTML/live surfaces are comment-only: no Delete, no label
              // picker, no Alt+digit labels (commentOnly). Exactly ONE label
              // affordance is restored: the hardcoded 👍 "Looks good". The
              // wrapper filters by id as defense in depth, so no present or
              // future toolbar path can emit an arbitrary label here.
              commentOnly
              selectionActions={selectionActions}
              selectionActionsIcon={selectionActionsIcon}
              onSide={onSide}
              sideButton={sideButton}
              onQuickLabel={(label) => {
                if (label.id === THUMBS_UP_LABEL.id) hook.handleQuickLabel(label);
              }}
              onAnnotate={hook.handleAnnotate}
              onRequestComment={hook.handleRequestComment}
              onClose={hook.handleToolbarClose}
            />,
            document.body,
          )}

        {/* Hidden with its target (a slide the page hid): CommentPopover's draft
            store keeps the text and images, and shown again it does not take
            focus from where the person is. */}
        {!readOnly && hook.pinVisible && hook.commentPopover &&
          createPortal(
            <CommentPopover
              // Another comment is another box: it opens, and takes the focus, as the first one did.
              key={`${hook.commentPopover.opening ?? ''}:${hook.commentPopover.draftKey}`}
              anchorEl={hook.commentPopover.anchorEl}
              contextText={hook.commentPopover.contextText}
              initialText={hook.commentPopover.initialText}
              isGlobal={false}
              draftKey={hook.commentPopover.draftKey}
              onSubmit={hook.handleCommentSubmit}
              allowImages={allowCommentImages}
              // In the host's text the box opens beside the element (right, else left), not under it over the
              // lines the host draws below the frame.
              placement={inlineFrame ? "side" : undefined}
              // ...and it ends above the frame's foot: what the host draws there (the block's caption and its
              // pen) is never under the box.
              keepAbove={inlineFrame ? iframeRef.current : undefined}
              // One element: the header names it ("rect · Pro, W3"). The chips are for a comment on several.
              headerText={inlineFrame ? inlinePinHeader : undefined}
              mentionSource={mentionSource}
              // A pinpoint click opens this composer directly (never the
              // selection toolbar), so it carries the surface's one-click 👍.
              // It also shows when the composer opens from a text selection's
              // Comment button: a harmless duplicate of the toolbar 👍.
              onQuickLookGood={hook.handleCommentLooksGood}
              onClose={hook.handleCommentClose}
              skillReferences
              onAskAI={onAskAI}
              askAIContext={{
                kind: "selection",
                label: "Selected HTML",
                text: hook.commentPopover.selectedText ?? hook.commentPopover.contextText,
                ...(askAIElementDetail ? { detail: askAIElementDetail } : {}),
              }}
              targetChips={shownChips}
              onRemoveTargetChip={targetChips ? hook.removeDraftTarget : undefined}
              onHoverTargetChip={targetChips ? hook.flashDraftTarget : undefined}
              refocusToken={targetChips ? hook.composerFocusToken : undefined}
              autoFocus={hook.composerAutoFocus}
              captureStrayKeys={multiSelectActive}
              yieldState={multiSelectActive ? composerYield : undefined}
            />,
            document.body,
          )}

        {/* Global comment popover portal */}
        {!readOnly && globalCommentPopover &&
          createPortal(
            <CommentPopover
              anchorEl={globalCommentPopover.anchorEl}
              contextText={globalCommentPopover.contextText}
              isGlobal={true}
              // The words typed survive a close (Escape, X) and come back on reopen.
              draftKey={globalCommentPopover.draftKey}
              onSubmit={handleGlobalCommentSubmit}
              allowImages={allowCommentImages}
              onClose={() => closeGlobalComment()}
              mentionSource={mentionSource}
              skillReferences
              onAskAI={onAskAI}
              askAIContext={{ kind: "general", label: "Document" }}
            />,
            document.body,
          )}
      </>
    );
  },
);

HtmlViewer.displayName = "HtmlViewer";
