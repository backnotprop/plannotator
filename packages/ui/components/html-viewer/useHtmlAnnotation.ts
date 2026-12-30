import { guestPortOf, isGuestFrame, listenBridgeMessages } from "./guestFrame";
import { useState, useEffect, useLayoutEffect, useCallback, useRef, type RefObject } from "react";
import { AnnotationType, type Annotation, type EditorMode, type HostDraft, type HtmlAnnotationTarget, type HtmlElementAnchor, type HtmlElementContext, type ImageAttachment } from "../../types";
import { THUMBS_UP_LABEL, type QuickLabel } from "../../utils/quickLabels";
import { openingId, openTyped } from "../../utils/typedOpening";
import { isArriving, joinCommentBoxDraft, returningMark, type DraftMark } from "../../utils/commentDraftStore";
import { htmlCommentDraftKey } from "./htmlCommentDraft";
import { getIdentity } from "../../utils/identity";
import type {
  ToolbarState,
  CommentPopoverState,
  QuickLabelPickerState,
  UseAnnotationHighlighterReturn,
} from "../../hooks/useAnnotationHighlighter";
import { BRIDGE_PROTOCOL_VERSION } from "./bridge-script";
import { ARTIFACT_ACTION_MESSAGE, readArtifactAction, type ArtifactAction, type ArtifactActionResult } from "@plannotator/core/artifact-action";
import { answerArtifactAction, servePageFiles, watchFocusIn, type PageFiles } from "./artifactPort";
import {
  MAX_RICH_CLIPBOARD_HTML_LENGTH,
  MAX_RICH_CLIPBOARD_OUTPUT_LENGTH,
  sanitizeRichHtml,
  type RichCopySource,
} from "../../utils/richClipboard";
import {
  parseHtmlElementContext,
  parseHtmlAnchorStructure,
  parseHtmlDisplayedContext,
  type HtmlDisplayedContext,
  MAX_ELEMENT_CONTEXT_BYTES,
  MAX_PAGE_URL_LENGTH,
} from "@plannotator/core/html-anchor";

const PREFIX = "plannotator-bridge-";
/** How long after the first letter a key the frame sends still belongs to the comment it opened. */
const LATE_KEY_MS = 300;
/** How many: the focus leaves the frame with the first letter, so only the few on their way then. */
const LATE_KEYS = 3;

/** Outcome of comparing a bridge `ready` message's stamp with this parent. */
export interface BridgeProtocolVerdict {
  ok: boolean;
  /** The version this parent bundle speaks (`BRIDGE_PROTOCOL_VERSION`). */
  expected: number;
  /** The version the bridge reported; `undefined` when the ready carried none
   *  (a bridge asset built before the stamp existed, or a forged message). */
  reported: number | undefined;
}

/**
 * Compare a `ready` message against the parent's protocol version. A missing
 * stamp counts as a mismatch: the only way it can be absent is a bridge asset
 * older than the parent (or a page forging the message), which is exactly
 * the drift this check exists to name.
 */
export function checkBridgeProtocolVersion(data: unknown): BridgeProtocolVerdict {
  const raw = isRecord(data) ? data.protocolVersion : undefined;
  const reported = typeof raw === "number" && Number.isFinite(raw) ? raw : undefined;
  return {
    ok: reported === BRIDGE_PROTOCOL_VERSION,
    expected: BRIDGE_PROTOCOL_VERSION,
    reported,
  };
}

/** The one console warning a mismatch produces; names both versions. */
export function formatBridgeProtocolWarning(
  verdict: BridgeProtocolVerdict,
  bridgeScriptUrl?: string,
): string {
  const reported = verdict.reported === undefined ? "none" : String(verdict.reported);
  const source = bridgeScriptUrl ? `the bridge script at ${bridgeScriptUrl}` : "the bridge script";
  return `[plannotator] HTML bridge protocol version mismatch: this viewer expects ${verdict.expected}, ${source} reported ${reported}. Serve the bridge-script asset from the same @plannotator/ui version as the viewer.`;
}

// Collision-proof annotation ids. `Date.now()` alone repeats within a millisecond,
// so two quick annotations could share a data-bind-id and clobber each other.
let htmlAnnSeq = 0;
// Ids for a host's reopenComment requests (restore-draft), unique per page.
let htmlReopenSeq = 0;
let htmlOpenSeq = 0;
function nextHtmlAnnId(): string {
  return `html-ann-${Date.now().toString(36)}-${(htmlAnnSeq++).toString(36)}`;
}

// Ids minted for locally created annotations (create-mark) live per hook
// instance (mintedIdsRef below), not per module: the unanchored union only
// consults them against the bridge of the instance that minted them (a
// remounted viewer restores from the host's list and never reports an id it
// was not asked for), and a module-wide set leaked every id ever minted into
// unrelated later instances of a long-lived host page.

interface BridgeSelectionMessage {
  type: `${typeof PREFIX}selection`;
  text: string;
  rect: BridgeRect;
  modeOverride?: EditorMode;
  /** Serialized element anchor (pinpoint clicks) — validated, size-capped. */
  anchor?: HtmlElementAnchor;
  /** True when the selection came from a pinpoint click on an element. */
  pinpoint?: boolean;
  /** Bridge-assigned key for the primary target (multi-select bookkeeping). */
  targetKey?: string;
  /** Semantic label from the pinpoint hover cascade (chips + export). */
  targetLabel?: string;
  /** Agent-facing element description (pinpoint clicks) — validated, size-capped. */
  context?: HtmlElementContext;
  displayedContext?: HtmlDisplayedContext;
  /** The bridge answers `rich-copy-request` for this text selection. */
  richCopy?: boolean;
  /** `text` was cut to MAX_SELECTION_TEXT_LENGTH (the page's selection is longer). */
  textCut?: boolean;
  /** The `restore-draft` this selection answers (a host's `reopenComment`). */
  restoreId?: string;
}

/** The bridge's answer to `rich-copy-request`: the pending range's markup
 *  (sanitized again here) and its text up to 256 KiB (`truncated` past it),
 *  or too large for rich text. */
interface BridgeRichCopyMessage {
  type: `${typeof PREFIX}rich-copy`;
  id: string;
  html: string;
  text: string;
  truncated: boolean;
  tooLarge: boolean;
}

/** How long the rich-text Copy waits for the bridge before copying the quote as plain text. */
export const RICH_COPY_TIMEOUT_MS = 1500;

/** A host panel floating over the frame's right side, in frame pixels: from
 *  `left` to the frame's right edge, between `top` and `bottom`. */
export interface HtmlScrollClear {
  left: number;
  top: number;
  bottom: number;
}

/** One draft target in an in-flight multi-select comment. Index 0 is primary. */
export interface HtmlDraftTarget {
  key: string;
  label?: string;
  text: string;
  anchor: HtmlElementAnchor | null;
  context?: HtmlElementContext;
  displayedContext?: HtmlDisplayedContext;
}

function composerAdditionalTargets(targets: HtmlDraftTarget[], max: number): HtmlAnnotationTarget[] | undefined {
  if (targets.length <= 1) return undefined;
  return targets.slice(1, 1 + max).map((target) => ({
    label: target.label,
    text: target.text,
    anchor: target.anchor ?? undefined,
    ...(target.context ? { context: target.context } : {}),
    ...(target.displayedContext ? { displayedContext: target.displayedContext } : {}),
  }));
}

interface BridgeMultiTargetAddedMessage {
  type: `${typeof PREFIX}multi-target-added`;
  key: string;
  label?: string;
  text: string;
  anchor?: HtmlElementAnchor;
  context?: HtmlElementContext;
  displayedContext?: HtmlDisplayedContext;
}

interface BridgeRect {
  top: number;
  left: number;
  width: number;
  height: number;
}

type BridgeMessage =
  | BridgeSelectionMessage
  | BridgeRichCopyMessage
  | BridgeMultiTargetAddedMessage
  | { type: `${typeof PREFIX}displayed-context`; id: string; displayedContext?: HtmlDisplayedContext }
  | { type: `${typeof PREFIX}multi-target-removed`; key: string }
  | { type: `${typeof PREFIX}pointer`; x: number; y: number; shift: boolean }
  | { type: `${typeof PREFIX}selection-clear` }
  | { type: `${typeof PREFIX}pin-visibility`; visible: boolean }
  | { type: `${typeof PREFIX}selection-rect`; rect: BridgeRect }
  | { type: `${typeof PREFIX}keytype`; key: string }
  | { type: `${typeof PREFIX}mark-click`; id: string }
  | { type: `${typeof PREFIX}unanchored`; ids: string[] }
  | { type: `${typeof PREFIX}marker-layout`; markers: [string, number, number][]; selected: BridgeRect | null }
  | { type: `${typeof PREFIX}resize`; height: number }
  | { type: `${typeof PREFIX}content-width`; width: number; viewport: number }
  | { type: `${typeof PREFIX}page-scroll-up` }
  | { type: `${typeof PREFIX}page-tap`; y: number }
  | { type: `${typeof PREFIX}page-change`; pageUrl: string }
  | { type: `${typeof PREFIX}link-click`; href: string }
  | { type: `${typeof PREFIX}restore-draft-missing`; id: string };

/** Live proxied-app session credentials: the proxy origin messages must come
 * from, and the per-session token every message must echo. */
export interface HtmlLiveSession {
  origin: string;
  token: string;
  /**
   * Optional: the frame loads a same-origin wrapper page whose only frame is
   * the proxied app (a host whose own page policy names no proxy port; its
   * proxy composes the bridge with `nested`), so the bridge's window is the
   * wrapper's `frames[0]`. Absent: the frame's own window, as always.
   */
  nested?: boolean;
}

/** The bridge's window behind `iframe`: the frame's own, or a nested live session's wrapper's only frame. */
export function bridgeWindowOf(iframe: HTMLIFrameElement | null | undefined, live?: HtmlLiveSession | null): Window | null {
  if (isGuestFrame(iframe)) return guestPortOf(iframe);
  const win = iframe?.contentWindow ?? null;
  if (!win || !live?.nested) return win;
  return win.frames[0] ?? null;
}

/** Cap for a link href relayed out of the framed document. */
const MAX_LINK_HREF_LENGTH = 2048;
/** Control characters never appear in a real href; they are how structure gets smuggled. */
const LINK_CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/** True when a live-session message event fails the origin or token check.
 * Exported for protocol tests. */
export function rejectsLiveMessage(
  live: HtmlLiveSession,
  origin: string,
  data: unknown,
): boolean {
  if (origin !== live.origin) return true;
  if (!isRecord(data) || data.token !== live.token) return true;
  return false;
}

/** Dependencies and callbacks for the sandboxed HTML annotation bridge. */
export interface UseHtmlAnnotationOptions {
  iframeRef: RefObject<HTMLIFrameElement | null>;
  /** Whether selection bridge messages may open composers or create annotations. */
  enabled?: boolean;
  canCaptureDisplayedContext?: () => boolean;
  annotations: Annotation[];
  onAddAnnotation?: (ann: Annotation) => void;
  onSelectAnnotation?: (id: string | null) => void;
  selectedAnnotationId: string | null;
  mode: EditorMode;
  onResize?: (height: number) => void;
  /** Live proxied-app session: reject messages that fail the origin or token
   *  check before parsing, and stamp token + concrete targetOrigin on every
   *  outbound post. Absent for srcdoc sessions (behavior unchanged). */
  live?: HtmlLiveSession;
  /** Live-mode page navigation reports (validated, capped at 2048 chars). */
  onPageChange?: (pageUrl: string) => void;
  /** Validated pointer positions relayed from inside the iframe while a
   *  pinpoint draft is open (iframe-local viewport coordinates), with the
   *  Shift state observed by the iframe (the parent cannot see modifiers
   *  held while the pointer lives in the sandbox). Drives the composer-yield
   *  fade in the host component. */
  onBridgePointer?: (x: number, y: number, shift: boolean) => void;
  /** Reports the full set of annotation ids that currently have NO live
   *  representation on the page — every target dead, or the restore never
   *  resolved (fail-closed anchors hide markers rather than guess). Called
   *  with the complete current set whenever it changes, including back to
   *  empty on recovery. Delivered in readOnly mode too: view-only surfaces
   *  are exactly where silently missing markers would go unnoticed. */
  onUnanchoredChange?: (ids: string[]) => void;
  /** Product cap on additional (shift-click) targets per comment, 0..16.
   *  Applied at the trust boundary, on submit, on restore, and carried to
   *  the bridge on arm-multi-select so the in-page toggle stops at the
   *  same number. Absent: the package's 16, and the arm message is unchanged. */
  maxAdditionalTargets?: number;
  /** A link the framed document swallowed rather than navigating to. The raw
   *  href, already bounded and screened; the host resolves it (see
   *  `resolveHtmlLinkIntent`). Delivered in readOnly mode too — navigating is
   *  a read action — and never fired in live sessions, which navigate the
   *  proxied app for real. Arrives only on the link guard's port, taken
   *  once per load the host started (`armLinkOffer`), never from a window
   *  message. */
  onLinkClick?: (href: string) => void;
  /** A person's action in the page (core artifact-action.ts), on the same port as links, checked by `readArtifactAction`. */
  onArtifactAction?: (action: ArtifactAction) => Promise<ArtifactActionResult> | ArtifactActionResult | void;
  /** With `onArtifactAction`: the pictures of the page's message, served on the same port (artifactPort.ts). */
  pageFiles?: PageFiles;
  /** scrollIntoView behavior for scroll-to (selecting an annotation).
   *  Absent: smooth, as before; pass 'auto' to honor reduced motion. */
  scrollBehavior?: 'smooth' | 'auto';
  /** Where a host's own panel floats over the frame's right side, in frame
   *  pixels (the panel's left edge, top and bottom), read when an annotation
   *  is selected: a mark under it scrolls clear of it where the page can
   *  scroll. Absent or null: centred, as before. */
  scrollClear?: () => HtmlScrollClear | null;
  /** The composer handed to the host (see `HostDraft` and HtmlViewer's
   *  `onHostDraft`): a selection or a pin reports a draft instead of opening
   *  the toolbar or the composer. Absent: unchanged. */
  onHostDraft?: (draft: HostDraft | null) => void;
  /** How much the host scales the frame on screen (a CSS transform on an
   *  ancestor, as the Inbox's phone "Desktop size" does). What the bridge
   *  measures is in the page's own pixels; anything placed in the parent from
   *  it is multiplied by this, and parent distances sent to the bridge
   *  (`scrollClear`) are divided by it. Absent: 1, unchanged. */
  frameScale?: number;
  /** How wide the page lays out against the frame's width (the bridge's
   *  `content-width`, in the page's own pixels), each time either changes.
   *  Delivered in readOnly mode too. Absent: ignored. */
  onContentWidth?: (report: HtmlContentWidth) => void;
  /** The person scrolled the page (or a scroller in it) back up. Delivered in
   *  readOnly mode too. Absent: ignored. */
  onPageScrollUp?: () => void;
  /** A tap on the page, with where it landed as a `clientY` in the parent
   *  (converted through `frameScale`). Delivered in readOnly mode too.
   *  Absent: ignored. */
  onPageTap?: (clientY: number) => void;
  /** Where each comment's marker is and the selected comment's box (the
   *  bridge's `marker-layout`, in the page's own pixels), each time they
   *  change. Delivered in readOnly mode too. Absent: ignored. */
  onMarkerLayout?: (markers: [string, number, number][], selected: BridgeRect | null) => void;
  /**
   * The host vouches that the document is, byte for byte, the one every
   * annotation given was made on (`HtmlViewer` `structuralAnchors`). Then an
   * element with no text and no stable id is anchored by its place and its
   * signature (`HtmlElementAnchor.structure`). Default false: such an anchor
   * from the page is dropped, and none is asked for on restore.
   */
  structuralAnchors?: boolean;
  /**
   * The composer's anchor carries the size of the element (or selection) it
   * is for (`data-pin-width`, `data-pin-height`, on screen), so a comment card
   * placed beside it clears the whole element and not only its top middle
   * (`HtmlViewer` `inline`). Default false: a point, as before.
   */
  anchorSize?: boolean;
  /** `HtmlViewer` `draftScope`, and without one a name for the page shown (`htmlCommentDraftKey`). */
  draftScope?: string;
  draftDocument?: () => string;
}

/** The page's laid-out width and the frame's own width, in the page's pixels. */
export interface HtmlContentWidth {
  width: number;
  viewport: number;
}

/** A host's frame scale as a usable factor: anything not a positive finite number is 1. */
export function resolveFrameScale(value: number | undefined): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : 1;
}

/** Clamp a host cap into the package's bound; anything unusable is the default. */
export function resolveMaxAdditionalTargets(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return MAX_ADDITIONAL_TARGETS;
  return Math.max(0, Math.min(MAX_ADDITIONAL_TARGETS, Math.floor(value)));
}

function postToIframe(
  iframe: HTMLIFrameElement | null,
  msg: Record<string, unknown>,
  live?: HtmlLiveSession | null,
) {
  if (live) {
    // Live proxied-app sessions: token on every message, concrete targetOrigin.
    // Browsers silently DROP a post whose targetOrigin does not match the
    // receiving window (mid-navigation frames); some DOM environments throw
    // instead, so align with the browser semantics explicitly.
    try {
      bridgeWindowOf(iframe, live)?.postMessage({ ...msg, token: live.token }, live.origin);
    } catch {
      // Dropped, matching browser behavior for unmatched target origins.
    }
    return;
  }
  iframe?.contentWindow?.postMessage(msg, "*");
}

function parseEditorMode(value: unknown): EditorMode | undefined {
  return value === "selection"
    || value === "comment"
    || value === "redline"
    || value === "quickLabel"
    ? value
    : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Size caps for the anchor DTO — the bridge script runs inside a sandboxed
// iframe rendering arbitrary HTML, so everything it posts is validated and
// bounded before it can reach React state or the annotation model.
const MAX_ANCHOR_SELECTOR_LENGTH = 1024;
const MAX_ANCHOR_TAG_LENGTH = 64;
const MAX_ANCHOR_TEXT_LENGTH = 400;
// Multi-select caps: the additional-target array is bounded at the trust
// boundary (a hostile page cannot grow a draft past this), and the bridge's
// short target keys / 40-char hover labels get generous-but-hard ceilings.
export const MAX_ADDITIONAL_TARGETS = 16;
const MAX_TARGET_KEY_LENGTH = 64;
const MAX_TARGET_LABEL_LENGTH = 64;
// Selection text is page-controlled too (a pinpoint click posts the element's
// entire textContent), so it gets the same treatment: truncated here — not
// rejected, a legitimate huge selection still annotates — before it can reach
// React state, drafts, exported feedback, or a share URL. Mirrors
// MAX_SELECTION_TEXT in bridge-script.ts; this side is the authoritative one.
export const MAX_SELECTION_TEXT_LENGTH = 10000;

/** Truncate to the cap without ever splitting a UTF-16 surrogate pair (a
 * lone high surrogate becomes U+FFFD once UTF-8-encoded downstream). */
export function capSelectionText(text: string): string {
  if (text.length <= MAX_SELECTION_TEXT_LENGTH) return text;
  let cut = MAX_SELECTION_TEXT_LENGTH;
  const last = text.charCodeAt(cut - 1);
  if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
  return text.slice(0, cut);
}

/**
 * Validate a bridge-posted normalized marker point. Fail-closed but additive:
 * a malformed point is DROPPED (the marker falls back to the target-rect
 * default) without rejecting the anchor it rides on; finite values are
 * clamped into the normalized 0..1 range.
 */
function parseAnchorPoint(value: unknown): { x: number; y: number } | undefined {
  if (!isRecord(value)) return undefined;
  const { x, y } = value;
  if (
    typeof x !== "number" || !Number.isFinite(x)
    || typeof y !== "number" || !Number.isFinite(y)
  ) {
    return undefined;
  }
  return {
    x: Math.min(1, Math.max(0, x)),
    y: Math.min(1, Math.max(0, y)),
  };
}

/** Validate a bridge-posted element anchor. Exported for protocol tests. */
export function parseHtmlElementAnchor(value: unknown): HtmlElementAnchor | null {
  if (!isRecord(value)) return null;
  const { selector, tagName, text } = value;
  if (
    typeof selector !== "string"
    || selector.length === 0
    || selector.length > MAX_ANCHOR_SELECTOR_LENGTH
    || typeof tagName !== "string"
    || tagName.length === 0
    || tagName.length > MAX_ANCHOR_TAG_LENGTH
  ) {
    return null;
  }
  const point = parseAnchorPoint(value.point);
  // A structural anchor (core's caps: path depth, attribute count and length).
  // One that is not valid rejects the whole anchor: it has nothing else to be
  // found by. Whether this viewer takes structural anchors at all is decided
  // where the message is handled (`structuralAnchors`).
  let structure: HtmlElementAnchor["structure"];
  if (value.structure !== undefined) {
    const parsed = parseHtmlAnchorStructure(value.structure);
    if (!parsed) return null;
    structure = parsed;
  }
  const more = { ...(point ? { point } : {}), ...(structure ? { structure } : {}) };
  if (text === undefined) return { selector, tagName, ...more };
  if (typeof text !== "string" || text.length > MAX_ANCHOR_TEXT_LENGTH) return null;
  return { selector, tagName, text, ...more };
}

/** Correlation IDs minted by the host and echoed by the bridge. */
function parseBridgeRequestId(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 64 ? value : null;
}

function parseTargetKey(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= MAX_TARGET_KEY_LENGTH
    ? value
    : null;
}

function parseTargetLabel(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  // Labels derive from page-controlled attributes (aria-label etc.), so a
  // hostile page can embed newlines that would become real markdown structure
  // in the exported feedback — collapse ALL whitespace at the trust boundary.
  const collapsed = value.replace(/\s+/g, " ").trim();
  if (!collapsed) return undefined;
  return collapsed.length > MAX_TARGET_LABEL_LENGTH
    ? collapsed.slice(0, MAX_TARGET_LABEL_LENGTH)
    : collapsed;
}

// Re-exported so `components/html-viewer` stays the one import site a host
// needs for the parent trust boundary; the definitions live in
// `@plannotator/core/html-anchor`, never mirrored here.
export {
  parseHtmlElementContext,
  MAX_ELEMENT_CONTEXT_BYTES,
  MAX_PAGE_URL_LENGTH,
};

function parseBridgeRect(value: unknown): BridgeRect | null {
  if (!isRecord(value)) return null;
  const { top, left, width, height } = value;
  return typeof top === "number" && Number.isFinite(top)
    && typeof left === "number" && Number.isFinite(left)
    && typeof width === "number" && Number.isFinite(width)
    && typeof height === "number" && Number.isFinite(height)
    ? { top, left, width, height }
    : null;
}

/** Validate any bridge message. Exported for protocol tests. */
export function parseBridgeMessage(value: unknown): BridgeMessage | null {
  if (!isRecord(value) || typeof value.type !== "string") return null;

  switch (value.type) {
    case `${PREFIX}selection`: {
      const rect = parseBridgeRect(value.rect);
      if (typeof value.text !== "string" || !rect) return null;
      const displayedContext = parseHtmlDisplayedContext(value.displayedContext);
      const restoreId = parseBridgeRequestId(value.restoreId);
      return {
        type: value.type,
        text: capSelectionText(value.text),
        ...(value.richCopy === true ? { richCopy: true } : {}),
        ...(value.textCut === true ? { textCut: true } : {}),
        rect,
        modeOverride: parseEditorMode(value.modeOverride),
        anchor: parseHtmlElementAnchor(value.anchor) ?? undefined,
        pinpoint: value.pinpoint === true,
        targetKey: parseTargetKey(value.targetKey) ?? undefined,
        targetLabel: parseTargetLabel(value.targetLabel),
        context: parseHtmlElementContext(value.context),
        ...(displayedContext ? { displayedContext } : {}),
        ...(restoreId ? { restoreId } : {}),
      };
    }
    case `${PREFIX}displayed-context`: {
      const id = parseBridgeRequestId(value.id);
      return id ? { type: value.type, id, displayedContext: parseHtmlDisplayedContext(value.displayedContext) } : null;
    }
    case `${PREFIX}restore-draft-missing`: {
      const id = parseBridgeRequestId(value.id);
      return id ? { type: value.type, id } : null;
    }
    case `${PREFIX}multi-target-added`: {
      const key = parseTargetKey(value.key);
      if (!key || typeof value.text !== "string") return null;
      const displayedContext = parseHtmlDisplayedContext(value.displayedContext);
      return {
        type: value.type,
        key,
        label: parseTargetLabel(value.label),
        text: capSelectionText(value.text),
        anchor: parseHtmlElementAnchor(value.anchor) ?? undefined,
        context: parseHtmlElementContext(value.context),
        ...(displayedContext ? { displayedContext } : {}),
      };
    }
    case `${PREFIX}multi-target-removed`: {
      const key = parseTargetKey(value.key);
      return key ? { type: value.type, key } : null;
    }
    case `${PREFIX}pointer`:
      return typeof value.x === "number" && Number.isFinite(value.x)
        && typeof value.y === "number" && Number.isFinite(value.y)
        ? { type: value.type, x: value.x, y: value.y, shift: value.shift === true }
        : null;
    case `${PREFIX}selection-clear`:
      return { type: value.type };
    case `${PREFIX}rich-copy`: {
      // Oversized or malformed markup reads as none (plain text is copied).
      const id = parseBridgeRequestId(value.id);
      if (!id) return null;
      const text = typeof value.text === "string" && value.text.length <= MAX_RICH_CLIPBOARD_HTML_LENGTH
        ? value.text : "";
      const html = typeof value.html === "string" && value.html.length <= MAX_RICH_CLIPBOARD_HTML_LENGTH
        ? value.html : "";
      return {
        type: value.type,
        id,
        html,
        text,
        truncated: value.truncated === true,
        tooLarge: value.tooLarge === true,
      };
    }
    case `${PREFIX}pin-visibility`:
      return typeof value.visible === 'boolean' ? { type: value.type, visible: value.visible } : null;
    case `${PREFIX}selection-rect`: {
      const rect = parseBridgeRect(value.rect);
      return rect ? { type: value.type, rect } : null;
    }
    case `${PREFIX}keytype`:
      return typeof value.key === "string"
        ? { type: value.type, key: value.key }
        : null;
    case `${PREFIX}mark-click`:
      // The id is page-controlled like every other bridge string: cap it like
      // the bridge's own sync validation does (256) so a hostile page cannot
      // ship an unbounded string into parent state via a forged mark-click.
      return typeof value.id === "string" && value.id.length <= 256
        ? { type: value.type, id: value.id }
        : null;
    case `${PREFIX}unanchored`: {
      // Bounded like the bridge's own emission (512 ids, 256 chars each); any
      // out-of-contract entry rejects the whole report — the real bridge
      // never sends one, so a violation means a forged message.
      if (!Array.isArray(value.ids) || value.ids.length > 512) return null;
      const unanchoredIds: string[] = [];
      for (const entry of value.ids) {
        if (typeof entry !== "string" || entry.length > 256) return null;
        unanchoredIds.push(entry);
      }
      return { type: value.type, ids: unanchoredIds };
    }
    case `${PREFIX}marker-layout`: {
      // Bounded like the bridge's emission (512 markers, ids of 256 chars);
      // anything out of contract rejects the whole report.
      if (!Array.isArray(value.markers) || value.markers.length > 512) return null;
      const near = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= 1_000_000;
      const markers: [string, number, number][] = [];
      for (const entry of value.markers) {
        if (!Array.isArray(entry) || entry.length !== 3) return null;
        const [id, x, y] = entry as unknown[];
        if (typeof id !== "string" || id.length > 256 || !near(x) || !near(y)) return null;
        markers.push([id, x, y]);
      }
      const selected = value.selected === null ? null : parseBridgeRect(value.selected);
      if (value.selected !== null && !selected) return null;
      return { type: value.type, markers, selected };
    }
    case `${PREFIX}resize`:
      return typeof value.height === "number" && Number.isFinite(value.height)
        ? { type: value.type, height: value.height }
        : null;
    case `${PREFIX}content-width`: {
      const { width, viewport } = value;
      const fits = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0 && n <= 1_000_000;
      return fits(width) && fits(viewport) ? { type: value.type, width, viewport } : null;
    }
    case `${PREFIX}page-scroll-up`:
      return { type: value.type };
    case `${PREFIX}page-tap`:
      return typeof value.y === "number" && Number.isFinite(value.y) && Math.abs(value.y) <= 1_000_000
        ? { type: value.type, y: value.y }
        : null;
    case `${PREFIX}link-click`: {
      // The raw href of a link the framed document just swallowed. It is
      // page-controlled text, so it is bounded and screened here — the trust
      // boundary — before the host resolves it into a path or a URL.
      if (typeof value.href !== "string") return null;
      const href = value.href.trim();
      if (!href || href.length > MAX_LINK_HREF_LENGTH) return null;
      if (LINK_CONTROL_CHARS.test(href)) return null;
      return { type: value.type, href };
    }
    case `${PREFIX}page-change`:
      // Live-mode SPA navigation report. Bounded like every bridge string.
      return typeof value.pageUrl === "string"
        && value.pageUrl.length > 0
        && value.pageUrl.length <= MAX_PAGE_URL_LENGTH
        ? { type: value.type, pageUrl: value.pageUrl }
        : null;
    default:
      return null;
  }
}

/**
 * Adapt source-validated iframe messages to the existing annotation UI.
 *
 * Malformed bridge payloads are ignored; annotations are posted back through
 * the iframe protocol and reported through the supplied callbacks.
 */
export function useHtmlAnnotation({
  iframeRef,
  enabled = true,
  canCaptureDisplayedContext,
  onAddAnnotation,
  onSelectAnnotation,
  selectedAnnotationId,
  mode,
  onResize,
  live,
  onPageChange,
  onLinkClick,
  onArtifactAction,
  pageFiles,
  onBridgePointer,
  onUnanchoredChange,
  maxAdditionalTargets,
  scrollBehavior,
  scrollClear,
  onHostDraft,
  frameScale,
  onContentWidth,
  onPageScrollUp,
  onPageTap,
  onMarkerLayout,
  structuralAnchors = false,
  anchorSize = false,
  draftScope,
  draftDocument = () => "",
}: UseHtmlAnnotationOptions): Omit<
  UseAnnotationHighlighterReturn,
  "highlighterRef" | "highlightRange" | "highlightMathElement" | "commentDrafts" | "reopenCommentDraft" | "reopenComment"
> & {
  /** Whether any pinned draft target is still displayed by the page. Always
   *  true while no composer is open. */
  pinVisible: boolean;
  /** False once this draft's composer was hidden with its target: shown
   *  again, it must not take focus from where the person is. */
  composerAutoFocus: boolean;
  /** In-flight multi-select targets (index 0 = primary); empty outside pinpoint drafts. */
  draftTargets: HtmlDraftTarget[];
  /** Remove one draft target (chip X). Removing the last cancels the draft. */
  removeDraftTarget: (key: string) => void;
  /** Flash a draft target's pinned outline in the page (chip hover). */
  flashDraftTarget: (key: string) => void;
  /** Bumped after every target add/remove so the composer can refocus its textarea. */
  composerFocusToken: number;
  /** Composer one-click 👍: submits the hardcoded positive label with the
   *  same anchor and multi-select targets a typed comment would carry. */
  handleCommentLooksGood: () => void;
  /** Ids this module minted for locally created annotations (create-mark),
   *  for the unanchored union: a minted id the host never listed is a
   *  swapped-out local mark, not a host row. Read-only, stable identity. */
  createdAnnotationIds: ReadonlySet<string>;
  /** HtmlViewer's reopenComment: the restore-draft message to post, or null. */
  prepareReopen: (annotation: Annotation, onMissing?: () => void) => Record<string, unknown> | null;
  /** Give up on a restore-draft not answered yet: its `onMissing` runs. */
  expireReopen: (id: string) => void;
  /** The host is loading a new document whose link guard carries this key
   *  (null: none): take exactly one link offer with it (linkGuard.ts). */
  armLinkOffer: (key: string | null) => void;
  clearDisplayedContext: () => void;
} {
  const draftKeyRef = useRef((_text: string, _anchor?: HtmlElementAnchor | null): string => "");
  draftKeyRef.current = (text, anchor) => htmlCommentDraftKey(draftScope, draftDocument, text, anchor);
  const anchorSizeRef = useRef(anchorSize);
  anchorSizeRef.current = anchorSize;
  const structuralAnchorsRef = useRef(structuralAnchors);
  structuralAnchorsRef.current = structuralAnchors;
  const [toolbarState, setToolbarState] = useState<ToolbarState | null>(null);
  const [commentPopover, setCommentPopover] = useState<CommentPopoverState | null>(null);
  const [quickLabelPicker, setQuickLabelPicker] = useState<QuickLabelPickerState | null>(null);
  const [draftTargets, setDraftTargets] = useState<HtmlDraftTarget[]>([]);
  const [composerFocusToken, setComposerFocusToken] = useState(0);
  const [pinVisible, setPinVisible] = useState(true);
  const [composerWasHidden, setComposerWasHidden] = useState(false);
  const pinVisibleRef = useRef(pinVisible);
  pinVisibleRef.current = pinVisible;
  // Visibility belongs to one draft: whatever closes the composer (save, 👍,
  // close, Escape, a cancelled multi-select, disabling) resets it.
  useEffect(() => {
    if (commentPopover) return;
    setPinVisible(true);
    setComposerWasHidden(false);
  }, [commentPopover]);

  const pendingTextRef = useRef<string>("");
  // Element anchor for the pending pinpoint selection — committed onto the
  // annotation so restoration can resolve the exact element again.
  const pendingAnchorRef = useRef<HtmlElementAnchor | null>(null);
  const pendingContextRef = useRef<HtmlElementContext | null>(null);
  const pendingDisplayedContextRef = useRef<HtmlDisplayedContext | undefined>(undefined);
  const draftTargetsRef = useRef<HtmlDraftTarget[]>(draftTargets);
  draftTargetsRef.current = draftTargets;
  const onBridgePointerRef = useRef(onBridgePointer);
  onBridgePointerRef.current = onBridgePointer;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  // Ids this instance minted (see the module comment above nextHtmlAnnId);
  // released on unmount so nothing outlives the viewer that created it.
  const mintedIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    const minted = mintedIdsRef.current;
    return () => {
      minted.clear();
    };
  }, []);
  // Mirror toolbar visibility into a ref so the (stable) message handler can gate
  // type-to-comment on "the markup toolbar is showing", like AnnotationToolbar does.
  const toolbarStateRef = useRef(toolbarState);
  toolbarStateRef.current = toolbarState;
  // Mirror the open comment/quick-label state so the selection-clear handler can
  // tell whether the user is mid-compose and must keep the captured text alive.
  const commentPopoverRef = useRef(commentPopover);
  commentPopoverRef.current = commentPopover;
  // The letters that opened the comment box: the frame's, then the ones that reached this page.
  const typedRef = useRef<{ id: number; frame: string; page: string; late: number; at: number } | null>(null);
  const quickLabelPickerRef = useRef(quickLabelPicker);
  quickLabelPickerRef.current = quickLabelPicker;

  const onAddRef = useRef(onAddAnnotation);
  onAddRef.current = onAddAnnotation;
  const onSelectRef = useRef(onSelectAnnotation);
  onSelectRef.current = onSelectAnnotation;
  const onUnanchoredChangeRef = useRef(onUnanchoredChange);
  onUnanchoredChangeRef.current = onUnanchoredChange;
  const liveRef = useRef<HtmlLiveSession | null>(live ?? null);
  liveRef.current = live ?? null;
  const onPageChangeRef = useRef(onPageChange);
  onPageChangeRef.current = onPageChange;
  const onLinkClickRef = useRef(onLinkClick);
  onLinkClickRef.current = onLinkClick;
  const onArtifactActionRef = useRef(onArtifactAction);
  onArtifactActionRef.current = onArtifactAction;
  const pageFilesRef = useRef(pageFiles);
  pageFilesRef.current = pageFiles;
  // The link guard's port (linkGuard.ts) for the document the host loaded
  // last, and the key that load's one offer must carry.
  const linkPortRef = useRef<MessagePort | null>(null);
  const linkOfferRef = useRef<{ key: string | null; taken: boolean }>({ key: null, taken: true });
  // A page that takes actions: the host tells its guard when the person's Tab brings focus in (artifactPort.ts).
  const stopFocusInRef = useRef<(() => void) | null>(null);
  useEffect(() => () => {
    stopFocusInRef.current?.();
    stopFocusInRef.current = null;
    linkPortRef.current?.close();
    linkPortRef.current = null;
    linkOfferRef.current = { key: null, taken: true };
  }, []);
  /**
   * The host is loading a new document into the frame (a srcdoc, an address,
   * a reload) whose link guard carries `key`: the port of the document before
   * it is dropped, and exactly one offer with this key is taken. Null: none
   * (live mode, a blank frame).
   */
  const armLinkOffer = useCallback((key: string | null) => {
    stopFocusInRef.current?.();
    stopFocusInRef.current = null;
    linkPortRef.current?.close();
    linkPortRef.current = null;
    linkOfferRef.current = { key, taken: false };
  }, []);
  const onHostDraftRef = useRef(onHostDraft);
  const frameScaleRef = useRef(resolveFrameScale(frameScale));
  frameScaleRef.current = resolveFrameScale(frameScale);
  const onContentWidthRef = useRef(onContentWidth);
  onContentWidthRef.current = onContentWidth;
  const onPageScrollUpRef = useRef(onPageScrollUp);
  onPageScrollUpRef.current = onPageScrollUp;
  const onPageTapRef = useRef(onPageTap);
  onPageTapRef.current = onPageTap;
  const onMarkerLayoutRef = useRef(onMarkerLayout);
  onMarkerLayoutRef.current = onMarkerLayout;
  onHostDraftRef.current = onHostDraft;
  // The id of the draft the host holds, so a stale cancel cannot drop a newer one.
  const hostDraftIdRef = useRef<string | null>(null);
  // A host's reopenComment waiting for the bridge's answer to restore-draft:
  // the selection stamped with its id opens the composer holding its words.
  const reopenRef = useRef<{ id: string; text: string; images: ImageAttachment[]; mark?: DraftMark; displayedContext?: HtmlDisplayedContext; onMissing?: () => void } | null>(null);
  // The effective cap and whether the host set one: only an explicit cap
  // rides on arm-multi-select, so an unconfigured viewer posts today's message.
  const maxTargetsRef = useRef(resolveMaxAdditionalTargets(maxAdditionalTargets));
  maxTargetsRef.current = resolveMaxAdditionalTargets(maxAdditionalTargets);
  const hostCapRef = useRef(maxAdditionalTargets !== undefined);
  hostCapRef.current = maxAdditionalTargets !== undefined;

  const anchorRef = useRef<HTMLDivElement | null>(null);
  // The bridge's whole selection rect (frame coordinates), for the touch
  // toolbar, which goes below it; the anchor div marks only its top.
  const selectionRectRef = useRef<{ top: number; left: number; width: number; height: number } | null>(null);
  /** Rich-text Copy requests waiting for the bridge's markup, by id. An
   *  answer with an id not in here (unsolicited, or after its timeout) is ignored. */
  const richCopyRequestsRef = useRef(new Map<string, (answer: BridgeRichCopyMessage) => void>());

  /** Post into the iframe with the live token + targetOrigin when a live
   *  session is active; srcdoc posts keep targetOrigin "*" and no token. */
  const post = useCallback(
    (msg: Record<string, unknown>) => {
      postToIframe(iframeRef.current, msg, liveRef.current);
    },
    [iframeRef],
  );

  /**
   * Remove one draft target. Removing the primary promotes the next remaining
   * target (the composer's context text and pending anchor follow it);
   * removing the final target cancels the draft. The bridge performs the same
   * deterministic update on its side, so `remove-target` is ALWAYS posted:
   * for chip removals it drives the bridge, and for bridge-echoed removals it
   * is an idempotent no-op — which also resyncs the two sides if a hostile
   * page forged the removal message the bridge never actually performed.
   */
  const applyTargetRemoval = useCallback(
    (key: string) => {
      const targets = draftTargetsRef.current;
      const index = targets.findIndex((t) => t.key === key);
      if (index < 0) return;
      post({ type: `${PREFIX}remove-target`, key });
      const remaining = targets.filter((t) => t.key !== key);
      if (remaining.length === 0) {
        // Final target removed — the draft is cancelled (bridge side already
        // tore down its pinned state via toggle-off or the remove-target post).
        setDraftTargets([]);
        setCommentPopover(null);
        pendingTextRef.current = "";
        pendingAnchorRef.current = null;
        pendingContextRef.current = null;
        pendingDisplayedContextRef.current = undefined;
        return;
      }
      if (index === 0) {
        // Primary removed — promote the next target: the comment's quoted
        // text and restoration anchor now belong to it.
        const next = remaining[0]!;
        pendingTextRef.current = next.text;
        pendingAnchorRef.current = next.anchor;
        pendingContextRef.current = next.context ?? null;
        pendingDisplayedContextRef.current = next.displayedContext;
        setCommentPopover((prev) =>
          prev ? { ...prev, contextText: next.text, selectedText: next.text } : prev,
        );
      }
      setDraftTargets(remaining);
      setComposerFocusToken((t) => t + 1);
    },
    [post],
  );

  const getOrCreateAnchor = useCallback(() => {
    if (!anchorRef.current) {
      const div = document.createElement("div");
      div.style.position = "fixed";
      div.style.pointerEvents = "none";
      div.style.width = "1px";
      div.style.height = "1px";
      document.body.appendChild(div);
      anchorRef.current = div;
    }
    return anchorRef.current;
  }, []);

  // `anchorSize`: the anchor says how large its element is on screen, for a comment box that goes beside it.
  const sizeAnchor = useCallback((anchor: HTMLElement, rect: { width: number; height: number }) => {
    if (!anchorSizeRef.current) return;
    const s = frameScaleRef.current;
    anchor.dataset.pinWidth = String(Math.max(0, rect.width * s));
    anchor.dataset.pinHeight = String(Math.max(0, rect.height * s));
  }, []);

  const positionAnchor = useCallback(
    (bridgeRect: { top: number; left: number; width: number; height: number }) => {
      const iframe = iframeRef.current;
      if (!iframe) return null;
      const iframeRect = iframe.getBoundingClientRect();
      // Fresh anchor per selection. The toolbar/popover recompute position only
      // when their `element` node identity changes, so reusing one anchor div
      // leaves them pinned to the previous selection. Drop the old one first.
      if (anchorRef.current) anchorRef.current.remove();
      anchorRef.current = null;
      const anchor = getOrCreateAnchor();
      selectionRectRef.current = bridgeRect;
      // The bridge measures in the page's pixels; a scaled frame shows them smaller.
      const s = frameScaleRef.current;
      anchor.style.top = `${iframeRect.top + bridgeRect.top * s}px`;
      anchor.style.left = `${iframeRect.left + (bridgeRect.left + bridgeRect.width / 2) * s}px`;
      sizeAnchor(anchor, bridgeRect);
      return anchor;
    },
    [iframeRef, getOrCreateAnchor, sizeAnchor],
  );

  // A layout effect, like HtmlViewer's own listener: listening from the
  // commit that inserts the iframe, before its document can post anything.
  useLayoutEffect(() => {
    // A link the person followed moves the host, so it never comes over the
    // window, where the page's own script can post the same message. It comes
    // on the link guard's port (linkGuard.ts): the guard runs first in the
    // document and offers its port with the key of the load the host started.
    // One offer per load is taken; a second one (a page that rewrote itself
    // with document.open, or navigated its own frame to a copy with no guard),
    // a wrong key or a forged ready gets nothing. Live sessions never report
    // links (they navigate for real).
    function takeLinkOffer(e: MessageEvent<unknown>) {
      const offer = linkOfferRef.current;
      const port = e.ports?.[0];
      const key = isRecord(e.data) ? e.data.key : undefined;
      if (!port) return;
      if (offer.taken || offer.key === null || key !== offer.key) {
        port.close();
        return;
      }
      offer.taken = true;
      // A page that takes actions hears of its message's pictures (none: an empty list) on the same port.
      const onFile = onArtifactActionRef.current ? servePageFiles(port, pageFilesRef.current) : () => false;
      port.onmessage = (event: MessageEvent<unknown>) => {
        if (onFile(event.data)) return;
        const message = parseBridgeMessage(event.data);
        if (message?.type === `${PREFIX}link-click`) onLinkClickRef.current?.(message.href);
        else if (isRecord(event.data) && event.data.type === ARTIFACT_ACTION_MESSAGE) {
          const action = readArtifactAction(event.data);
          const take = onArtifactActionRef.current;
          if (action && take) answerArtifactAction(port, action.id, take(action));
        }
      };
      linkPortRef.current = port;
      const frame = iframeRef.current;
      if (onArtifactActionRef.current && frame) stopFocusInRef.current = watchFocusIn(frame, port);
    }

    function handler(e: MessageEvent<unknown>) {
      if (!e.source || e.source !== bridgeWindowOf(iframeRef.current, liveRef.current)) return;
      // Live sessions verify origin + session token BEFORE parsing. The
      // existing caps stay exactly as they are: live content is friendlier
      // but the trust boundary does not relax.
      const liveSession = liveRef.current;
      if (liveSession && rejectsLiveMessage(liveSession, e.origin, e.data)) return;
      if (isRecord(e.data) && e.data.type === `${PREFIX}link-offer`) {
        if (liveSession) e.ports?.[0]?.close();
        else takeLinkOffer(e);
        return;
      }
      const message = parseBridgeMessage(e.data);
      if (!message) return;
      // A structural anchor is taken only by a viewer that asked for them: from any other page it is forged,
      // and the element gets no anchor, as before.
      if (!structuralAnchorsRef.current && "anchor" in message && message.anchor?.structure) message.anchor = undefined;

      const type = message.type;
      // Taken from the link guard's port only (above): on the window it is forgeable.
      if (type === `${PREFIX}link-click`) return;

      if (
        !enabledRef.current
        && type !== `${PREFIX}mark-click`
        && type !== `${PREFIX}unanchored`
        && type !== `${PREFIX}marker-layout`
        && type !== `${PREFIX}resize`
        && type !== `${PREFIX}content-width`
        // Scrolling and tapping are reading, reported for a host's own controls.
        && type !== `${PREFIX}page-scroll-up`
        && type !== `${PREFIX}page-tap`
        // Page identity is navigation state, not an annotation mutation.
        && type !== `${PREFIX}page-change`
      ) {
        return;
      }

      if (type === `${PREFIX}rich-copy`) {
        const answer = richCopyRequestsRef.current.get(message.id);
        if (!answer) return;
        richCopyRequestsRef.current.delete(message.id);
        answer(message);
        return;
      }

      if (type === `${PREFIX}pin-visibility`) {
        setPinVisible(message.visible);
        if (!message.visible && commentPopoverRef.current) setComposerWasHidden(true);
      }

      if (type === `${PREFIX}selection`) {
        // The answer to a restore-draft that gave up waiting (expireReopen): its words went back to the host.
        if (message.restoreId && reopenRef.current?.id !== message.restoreId) {
          post({ type: `${PREFIX}cancel-selection` });
          return;
        }
        setPinVisible(true);
        setComposerWasHidden(false);
        pendingTextRef.current = message.text;
        pendingAnchorRef.current = message.anchor ?? null;
        pendingContextRef.current = message.context ?? null;
        setDraftTargets([]); // a new selection always starts a fresh draft
        const reopen = message.restoreId && reopenRef.current?.id === message.restoreId ? reopenRef.current : null;
        if (reopen) reopenRef.current = null;
        // A host that has not opted in gets no snapshot at all: neither the
        // bridge's nor a reopened annotation's saved one.
        const displayedContext = canCaptureDisplayedContext?.() !== true
          ? undefined
          : reopen ? reopen.displayedContext : message.displayedContext;
        pendingDisplayedContextRef.current = displayedContext;
        const reportDraft = onHostDraftRef.current;
        if (reportDraft) {
          // The host composes: HTML is comment-only, so every selection or
          // pin is a comment draft, and nothing of ours opens.
          const id = nextHtmlAnnId();
          hostDraftIdRef.current = id;
          reportDraft({
            annotation: {
              id,
              blockId: "",
              startOffset: 0,
              endOffset: 0,
              type: AnnotationType.COMMENT,
              text: "",
              originalText: message.text,
              author: getIdentity(),
              createdA: Date.now(),
              htmlAnchor: message.anchor,
              elementContext: message.context,
              ...(displayedContext ? { displayedContext } : {}),
            },
            intent: message.pinpoint || reopen ? "compose" : "selection",
            label: message.targetLabel,
            cancel: () => {
              if (hostDraftIdRef.current !== id) return;
              hostDraftIdRef.current = null;
              post({ type: `${PREFIX}cancel-selection` });
              pendingTextRef.current = "";
              pendingAnchorRef.current = null;
              pendingContextRef.current = null;
              pendingDisplayedContextRef.current = undefined;
            },
          });
          return;
        }
        const anchor = positionAnchor(message.rect);
        if (!anchor) return;

        // HTML and live-app surfaces are COMMENT-ONLY: redline (auto-DELETION)
        // and quickLabel are markdown-surface features, so both the host's
        // mode and any bridge-posted modeOverride clamp to the plain selection
        // flow here (a hostile page can post modeOverride, so the clamp sits
        // at the trust boundary, not in the host). Persisted DELETION
        // annotations still restore through applyAnnotations — only CREATION
        // is comment-only.
        const requestedMode = message.modeOverride ?? modeRef.current;
        const currentMode =
          requestedMode === "redline" || requestedMode === "quickLabel"
            ? "selection"
            : requestedMode;

        if (
          currentMode === "comment"
          // Pinpoint click-to-pin: the click already chose the target, so skip
          // the intermediate toolbar and go straight to the comment composer.
          || (message.pinpoint && currentMode === "selection")
          // A host's reopenComment: the comment was being written, so it opens again.
          || reopen
        ) {
          // Release iframe focus so the popover's textarea autofocus lands in the
          // parent (otherwise the iframe keeps focus and swallows further keys).
          if (!isArriving(reopen?.mark)) iframeRef.current?.blur();
          const draftKey = draftKeyRef.current(message.text, message.anchor);
          // The box opens with what waits under its key: the host's words join it once, here.
          if (reopen) joinCommentBoxDraft(draftKey, { text: reopen.text, images: reopen.images, mark: reopen.mark });
          setCommentPopover({
            anchorEl: anchor,
            contextText: message.text,
            selectedText: message.text,
            ...(reopen ? { initialText: reopen.text } : {}),
            draftKey,
            opening: String(htmlOpenSeq++),
          });
          // Pinpoint drafts arm shift-click multi-select: the clicked element
          // becomes the primary target of the (single) draft comment. The
          // bridge only accepts shift-toggles once THIS explicit arm arrives,
          // so drafts the composer does not mirror (quickLabel, redline) can
          // never accumulate pins the saved annotation would not carry.
          if (message.pinpoint && message.targetKey) {
            setDraftTargets([
              {
                key: message.targetKey,
                label: message.targetLabel,
                text: message.text,
                anchor: message.anchor ?? null,
                context: message.context,
                ...(displayedContext ? { displayedContext } : {}),
              },
            ]);
            post({
              type: `${PREFIX}arm-multi-select`,
              key: message.targetKey,
              ...(hostCapRef.current ? { max: maxTargetsRef.current } : {}),
            });
          }
        } else {
          setToolbarState({
            element: anchor,
            source: null,
            selectionText: message.text,
            getAnchorRect: () => {
              const iframe = iframeRef.current;
              const r = selectionRectRef.current;
              if (!iframe || !r) return null;
              const f = iframe.getBoundingClientRect();
              // The bridge measures in the page's pixels; a scaled frame shows them smaller.
              const s = frameScaleRef.current;
              return { top: f.top + r.top * s, bottom: f.top + (r.top + r.height) * s, left: f.left + r.left * s, right: f.left + (r.left + r.width) * s };
            },
            // The markup is built only when Copy is pressed: ask
            // the bridge for the pending range's HTML and wait a moment.
            ...(message.richCopy ? {
              getRichCopy: () => new Promise<RichCopySource>((resolve) => {
                const id = `rc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
                const requests = richCopyRequestsRef.current;
                // Without an answer only the quote is here: plain text, marked
                // as cut when the bridge cut it.
                const quote = { html: "", text: message.text, truncated: message.textCut === true };
                requests.set(id, (answer) => {
                  const text = answer.text || quote.text;
                  const truncated = answer.text ? answer.truncated : quote.truncated;
                  if (answer.tooLarge) {
                    resolve({ tooLarge: true, text, truncated });
                    return;
                  }
                  const html = answer.html ? sanitizeRichHtml(answer.html) : null;
                  if (html && html.length > MAX_RICH_CLIPBOARD_OUTPUT_LENGTH) {
                    resolve({ tooLarge: true, text, truncated });
                    return;
                  }
                  resolve({ html: html ?? "", text, truncated });
                });
                window.setTimeout(() => {
                  if (requests.delete(id)) resolve(quote);
                }, RICH_COPY_TIMEOUT_MS);
                post({ type: `${PREFIX}rich-copy-request`, id });
              }),
            } : {}),
          });
        }
      }

      if (type === `${PREFIX}restore-draft-missing`) {
        const pending = reopenRef.current;
        if (pending?.id === message.id) {
          reopenRef.current = null;
          pending.onMissing?.();
        }
        return;
      }

      if (type === `${PREFIX}multi-target-added`) {
        // Only meaningful while a pinpoint draft composer is open. The array
        // cap is enforced HERE, at the trust boundary — a hostile page cannot
        // grow the draft past MAX_ADDITIONAL_TARGETS extra targets.
        const targets = draftTargetsRef.current;
        if (
          commentPopoverRef.current
          && targets.length > 0
          && targets.length < 1 + maxTargetsRef.current
          && !targets.some((t) => t.key === message.key)
        ) {
          const displayedContext = canCaptureDisplayedContext?.() ? message.displayedContext : undefined;
          setDraftTargets([
            ...targets,
            {
              key: message.key,
              label: message.label,
              text: message.text,
              anchor: message.anchor ?? null,
              context: message.context,
              ...(displayedContext ? { displayedContext } : {}),
            },
          ]);
          setComposerFocusToken((t) => t + 1);
        }
      }

      if (type === `${PREFIX}multi-target-removed`) {
        applyTargetRemoval(message.key);
      }

      if (type === `${PREFIX}pointer`) {
        onBridgePointerRef.current?.(message.x, message.y, message.shift);
      }

      if (type === `${PREFIX}selection-clear`) {
        if (onHostDraftRef.current && hostDraftIdRef.current) {
          hostDraftIdRef.current = null;
          onHostDraftRef.current(null);
        }
        setToolbarState(null);
        // The bridge closed the draft (its Escape rung) while the composer was
        // hidden with its target: close the hidden composer too, or nothing on
        // screen could ever close it. Its text stays in the draft store.
        if (commentPopoverRef.current && !pinVisibleRef.current) {
          post({ type: `${PREFIX}cancel-selection` });
          setCommentPopover(null);
          setDraftTargets([]);
          pendingTextRef.current = "";
          pendingAnchorRef.current = null;
          pendingContextRef.current = null;
          pendingDisplayedContextRef.current = undefined;
          return;
        }
        // Keep the captured text alive while a comment/quick-label is open: the user
        // is composing, and the selection collapsing or scrolling out of view must
        // not drop the annotation on submit. It's overwritten on the next selection.
        if (!commentPopoverRef.current && !quickLabelPickerRef.current) {
          pendingTextRef.current = "";
          pendingAnchorRef.current = null;
          pendingContextRef.current = null;
          pendingDisplayedContextRef.current = undefined;
        }
      }

      if (type === `${PREFIX}selection-rect`) {
        // The iframe content scrolled — move the anchor to the selection's new
        // position and nudge the toolbar/popover (which listen to window scroll) to
        // recompute, so they stay attached to the selection.
        const iframe = iframeRef.current;
        const anchor = anchorRef.current;
        if (!iframe || !anchor) return;
        const r = message.rect;
        selectionRectRef.current = r;
        const iframeRect = iframe.getBoundingClientRect();
        const s = frameScaleRef.current;
        anchor.style.top = `${iframeRect.top + r.top * s}px`;
        anchor.style.left = `${iframeRect.left + (r.left + r.width / 2) * s}px`;
        sizeAnchor(anchor, r);
        window.dispatchEvent(new Event("scroll"));
      }

      if (type === `${PREFIX}keytype`) {
        // Type-to-comment: only when the markup toolbar is showing (matches the
        // markdown path, where AnnotationToolbar owns this keydown). Open a comment
        // pre-filled with the typed char.
        const key = message.key;
        const text = pendingTextRef.current;
        if (!key || key.length !== 1 || !text) return;
        if (!toolbarStateRef.current) {
          // Pressed in the frame before the focus had left it: it comes before anything typed on this side.
          const typed = typedRef.current;
          if (!typed || !commentPopoverRef.current || typed.late === LATE_KEYS || Date.now() - typed.at > LATE_KEY_MS) return;
          typed.late += 1;
          typed.frame += key;
          const initialText = typed.frame + typed.page;
          openTyped(initialText, commentPopoverRef.current.anchorEl, () => setCommentPopover((open) => (open ? { ...open, initialText } : open)), { inFrame: true, more: typed.id });
          return;
        }
        if (document.activeElement?.matches("textarea, input, [contenteditable]")) return;
        const anchor = anchorRef.current ?? getOrCreateAnchor();
        // Release iframe focus so the popover textarea can take it (and the rest of
        // the typing) — otherwise the iframe keeps focus and the bridge eats keys.
        iframeRef.current?.blur();
        // At once: a message's state waits for a later task, and the keys until then would land on the page.
        openTyped(key, anchor, () => {
          typedRef.current = { id: openingId(), frame: key, page: "", late: 0, at: Date.now() };
          setToolbarState(null);
          setCommentPopover({
            anchorEl: anchor,
            contextText: text,
            selectedText: text,
            initialText: key,
            draftKey: draftKeyRef.current(text, pendingAnchorRef.current),
          });
        }, { inFrame: true });
        if (typedRef.current) typedRef.current.at = Date.now();
      }

      if (type === `${PREFIX}mark-click`) {
        onSelectRef.current?.(message.id);
      }

      if (type === `${PREFIX}unanchored`) {
        onUnanchoredChangeRef.current?.(message.ids);
      }

      if (type === `${PREFIX}marker-layout`) {
        onMarkerLayoutRef.current?.(message.markers, message.selected);
      }

      if (type === `${PREFIX}resize`) {
        onResize?.(message.height);
      }

      if (type === `${PREFIX}content-width`) {
        onContentWidthRef.current?.({ width: message.width, viewport: message.viewport });
      }

      if (type === `${PREFIX}page-scroll-up`) {
        onPageScrollUpRef.current?.();
      }

      if (type === `${PREFIX}page-tap`) {
        const top = iframeRef.current?.getBoundingClientRect().top ?? 0;
        onPageTapRef.current?.(top + message.y * frameScaleRef.current);
      }

      if (type === `${PREFIX}page-change`) {
        onPageChangeRef.current?.(message.pageUrl);
      }
    }

    const stopListening = listenBridgeMessages(handler);
    return () => {
      stopListening();
      if (anchorRef.current) {
        anchorRef.current.remove();
        anchorRef.current = null;
      }
    };
  }, [post, iframeRef, positionAnchor, onResize, getOrCreateAnchor, applyTargetRemoval, canCaptureDisplayedContext]);

  useEffect(() => {
    if (enabled) return;
    setToolbarState(null);
    setCommentPopover(null);
    setQuickLabelPicker(null);
    setDraftTargets([]);
    pendingTextRef.current = "";
    pendingAnchorRef.current = null;
    pendingDisplayedContextRef.current = undefined;
    anchorRef.current?.remove();
    anchorRef.current = null;
    post({ type: `${PREFIX}cancel-selection` });
  }, [enabled, post]);

  const scrollClearRef = useRef(scrollClear);
  scrollClearRef.current = scrollClear;
  useEffect(() => {
    if (selectedAnnotationId) {
      const measured = scrollClearRef.current?.() ?? null;
      // Measured in the parent: a scaled frame's page pixels are larger.
      const s = frameScaleRef.current;
      const clear = measured && s !== 1 ? { left: measured.left / s, top: measured.top / s, bottom: measured.bottom / s } : measured;
      post({
        type: `${PREFIX}scroll-to`,
        id: selectedAnnotationId,
        // Only an explicit host preference rides along; the default message
        // is unchanged and the bridge scrolls smoothly as before.
        ...(scrollBehavior ? { behavior: scrollBehavior } : {}),
        ...(clear ? { clear } : {}),
      });
    } else {
      post({
        type: `${PREFIX}focus-mark`,
        id: null,
      });
    }
  }, [selectedAnnotationId, post, scrollBehavior]);

  const handleAnnotate = useCallback(
    (type: AnnotationType) => {
      if (!enabledRef.current) return;
      const text = pendingTextRef.current;
      if (!text || type !== AnnotationType.DELETION) return;

      const displayedContext = pendingDisplayedContextRef.current;
      const id = nextHtmlAnnId();
      mintedIdsRef.current.add(id);
      post({ type: `${PREFIX}create-mark`, id, annotationType: "deletion" });
      onAddRef.current?.({
        id,
        blockId: "",
        startOffset: 0,
        endOffset: 0,
        type: AnnotationType.DELETION,
        originalText: text,
        author: getIdentity(),
        createdA: Date.now(),
        htmlAnchor: pendingAnchorRef.current ?? undefined,
        elementContext: pendingContextRef.current ?? undefined,
        ...(displayedContext ? { displayedContext } : {}),
      });

      setToolbarState(null);
      pendingTextRef.current = "";
      pendingAnchorRef.current = null;
      pendingContextRef.current = null;
      pendingDisplayedContextRef.current = undefined;
    },
    [post],
  );

  const handleRequestComment = useCallback(
    (initialChar?: string) => {
      if (!enabledRef.current) return;
      const text = pendingTextRef.current;
      if (!text) return;
      typedRef.current = initialChar ? { id: openingId(), frame: "", page: initialChar, late: 0, at: Date.now() } : null;
      const anchor = anchorRef.current ?? getOrCreateAnchor();
      setToolbarState(null);
      setCommentPopover({
        anchorEl: anchor,
        contextText: text,
        selectedText: text,
        initialText: initialChar,
        draftKey: draftKeyRef.current(text, pendingAnchorRef.current),
      });
    },
    [getOrCreateAnchor],
  );

  // One commit path for everything the pinpoint composer submits (a typed
  // comment or the one-click 👍), so both carry the same anchor, element
  // context and multi-select targets.
  const commitComposerDraft = useCallback(
    (
      body: Pick<Annotation, "text"> &
        Partial<Pick<Annotation, "images" | "mentions" | "isQuickLabel" | "quickLabelTip">>,
    ) => {
      if (!enabledRef.current) return;
      // Prefer the text captured when the popover opened — it can't be clobbered by
      // a later selection change or clear while the user is composing the comment.
      const text = commentPopoverRef.current?.selectedText || pendingTextRef.current;
      if (!text) return;

      const additionalTargets = composerAdditionalTargets(draftTargetsRef.current, maxTargetsRef.current);
      const displayedContext = pendingDisplayedContextRef.current;
      const id = nextHtmlAnnId();
      mintedIdsRef.current.add(id);
      post({ type: `${PREFIX}create-mark`, id, annotationType: "comment" });
      onAddRef.current?.({
        id,
        blockId: "",
        startOffset: 0,
        endOffset: 0,
        type: AnnotationType.COMMENT,
        originalText: text,
        author: getIdentity(),
        createdA: Date.now(),
        ...body,
        htmlAnchor: pendingAnchorRef.current ?? undefined,
        elementContext: pendingContextRef.current ?? undefined,
        ...(displayedContext ? { displayedContext } : {}),
        htmlAdditionalTargets: additionalTargets,
      });

      setCommentPopover(null);
      setDraftTargets([]);
      pendingTextRef.current = "";
      pendingAnchorRef.current = null;
      pendingContextRef.current = null;
      pendingDisplayedContextRef.current = undefined;
    },
    [post],
  );

  const handleCommentSubmit = useCallback(
    (comment: string, images?: ImageAttachment[], mentions?: readonly string[]) =>
      commitComposerDraft({
        text: comment,
        images,
        // Host capability: present only when a mentionSource was supplied AND
        // a token survived, so a comment without one is unchanged.
        ...(mentions && mentions.length > 0 ? { mentions } : {}),
      }),
    [commitComposerDraft],
  );

  // The composer's one-click 👍. A pinpoint click opens this composer
  // directly and never shows the selection toolbar, so without it a reviewer
  // could not mark an element "looks good" in one click. Emits the same
  // hardcoded positive label as the toolbar's 👍 (the only label comment-only
  // surfaces may create), on the pinned element(s).
  const handleCommentLooksGood = useCallback(
    () =>
      commitComposerDraft({
        text: THUMBS_UP_LABEL.text,
        isQuickLabel: true,
        quickLabelTip: THUMBS_UP_LABEL.tip,
      }),
    [commitComposerDraft],
  );

  const handleCommentClose = useCallback(() => {
    post({ type: `${PREFIX}cancel-selection` });
    setCommentPopover(null);
    setDraftTargets([]);
    pendingTextRef.current = "";
    pendingAnchorRef.current = null;
    pendingContextRef.current = null;
    pendingDisplayedContextRef.current = undefined;
  }, [post]);

  const removeDraftTarget = useCallback(
    (key: string) => {
      if (!enabledRef.current) return;
      applyTargetRemoval(key);
    },
    [applyTargetRemoval],
  );

  const flashDraftTarget = useCallback(
    (key: string) => {
      post({ type: `${PREFIX}flash-target`, key });
    },
    [post],
  );

  const handleToolbarClose = useCallback(() => {
    post({ type: `${PREFIX}cancel-selection` });
    setToolbarState(null);
    pendingTextRef.current = "";
    pendingAnchorRef.current = null;
    pendingContextRef.current = null;
    pendingDisplayedContextRef.current = undefined;
  }, [post]);

  const applyQuickLabel = useCallback(
    (label: QuickLabel, clearState: () => void) => {
      if (!enabledRef.current) return;
      const text = pendingTextRef.current;
      if (!text) return;
      const displayedContext = pendingDisplayedContextRef.current;
      const id = nextHtmlAnnId();
      mintedIdsRef.current.add(id);
      post({ type: `${PREFIX}create-mark`, id, annotationType: "comment" });
      onAddRef.current?.({
        id,
        blockId: "",
        startOffset: 0,
        endOffset: 0,
        type: AnnotationType.COMMENT,
        text: label.text,
        originalText: text,
        isQuickLabel: true,
        quickLabelTip: label.tip,
        author: getIdentity(),
        createdA: Date.now(),
        htmlAnchor: pendingAnchorRef.current ?? undefined,
        elementContext: pendingContextRef.current ?? undefined,
        ...(displayedContext ? { displayedContext } : {}),
      });
      clearState();
      pendingTextRef.current = "";
      pendingAnchorRef.current = null;
      pendingContextRef.current = null;
      pendingDisplayedContextRef.current = undefined;
    },
    [post],
  );

  const handleQuickLabel = useCallback(
    (label: QuickLabel) => applyQuickLabel(label, () => setToolbarState(null)),
    [applyQuickLabel],
  );

  const handleFloatingQuickLabel = useCallback(
    (label: QuickLabel) => applyQuickLabel(label, () => setQuickLabelPicker(null)),
    [applyQuickLabel],
  );

  const handleQuickLabelPickerDismiss = useCallback(() => {
    post({ type: `${PREFIX}cancel-selection` });
    setQuickLabelPicker(null);
    pendingTextRef.current = "";
    pendingAnchorRef.current = null;
    pendingDisplayedContextRef.current = undefined;
  }, [post]);

  /**
   * For HtmlViewer's reopenComment: the restore-draft message that pins the
   * annotation's element again (or selects its words again), remembering the
   * words for the composer it opens. Null when there is nothing to reopen it
   * on. A request still waiting is replaced, and told it found nothing.
   */
  const prepareReopen = useCallback((annotation: Annotation, onMissing?: () => void): Record<string, unknown> | null => {
    if (!enabledRef.current || annotation.type !== AnnotationType.COMMENT) return null;
    const quote = annotation.originalText || "";
    if (!annotation.htmlAnchor && !quote) return null;
    const previous = reopenRef.current;
    const id = `reopen-${Date.now().toString(36)}-${(htmlReopenSeq++).toString(36)}`;
    reopenRef.current = {
      id,
      text: annotation.text ?? "",
      images: annotation.images ?? [],
      mark: returningMark(annotation),
      displayedContext: parseHtmlDisplayedContext(annotation.displayedContext),
      onMissing,
    };
    previous?.onMissing?.();
    return {
      type: `${PREFIX}restore-draft`,
      id,
      text: quote,
      ...(annotation.htmlAnchor ? { anchor: annotation.htmlAnchor } : {}),
    };
  }, []);

  const clearDisplayedContext = useCallback(() => {
    pendingDisplayedContextRef.current = undefined;
    if (draftTargetsRef.current.some((target) => target.displayedContext)) {
      const targets = draftTargetsRef.current.map(({ displayedContext: _, ...target }) => target);
      draftTargetsRef.current = targets;
      setDraftTargets(targets);
    }
  }, []);

  /** The comment being written, as `commitComposerDraft` would add it (its words empty), touching nothing. */
  const peekComment = useCallback((): Annotation | null => {
    const open = commentPopoverRef.current;
    if (!enabledRef.current || !open) return null;
    const text = open.selectedText || pendingTextRef.current;
    if (!text) return null;
    const additionalTargets = composerAdditionalTargets(draftTargetsRef.current, maxTargetsRef.current);
    const displayedContext = pendingDisplayedContextRef.current;
    return {
      id: "peek",
      blockId: "",
      startOffset: 0,
      endOffset: 0,
      type: AnnotationType.COMMENT,
      text: "",
      originalText: text,
      author: getIdentity(),
      createdA: Date.now(),
      htmlAnchor: pendingAnchorRef.current ?? undefined,
      elementContext: pendingContextRef.current ?? undefined,
      ...(displayedContext ? { displayedContext } : {}),
      htmlAdditionalTargets: additionalTargets,
    };
  }, []);

  /**
   * A restore-draft with no answer yet (a bridge asset older than the
   * message ignores it): the host gets its words back (`onMissing`), and a
   * late answer is let go.
   */
  const expireReopen = useCallback((id: string) => {
    const pending = reopenRef.current;
    if (pending?.id !== id) return;
    reopenRef.current = null;
    pending.onMissing?.();
  }, []);

  const removeHighlight = useCallback(
    (id: string) => {
      post({ type: `${PREFIX}remove-mark`, id });
    },
    [post],
  );

  const clearAllHighlights = useCallback(() => {
    post({ type: `${PREFIX}clear-marks` });
  }, [post]);

  const applyAnnotations = useCallback(
    (anns: Annotation[]) => {
      for (const ann of anns) {
        if (ann.type === AnnotationType.GLOBAL_COMMENT) continue;
        const annType = ann.type === AnnotationType.DELETION ? "deletion" : "comment";
        // Multi-target annotations restore every additional target as a pin
        // under the same id (same badge number). Anchor-only and capped.
        const additionalAnchors = (ann.htmlAdditionalTargets ?? [])
          .map((t) => t.anchor)
          .filter((a): a is HtmlElementAnchor => !!a)
          .slice(0, maxTargetsRef.current);
        post({
          type: `${PREFIX}find-and-mark`,
          id: ann.id,
          originalText: ann.originalText,
          annotationType: annType,
          // Anchor-first restore: the bridge resolves the serialized element
          // and scopes the text search to it, falling back to document-wide.
          anchor: ann.htmlAnchor,
          additionalAnchors: additionalAnchors.length ? additionalAnchors : undefined,
          ...(structuralAnchorsRef.current ? { structural: true } : {}),
        });
      }
    },
    [post],
  );

  return {
    toolbarState,
    pinVisible: pinVisible || !commentPopover,
    composerAutoFocus: !composerWasHidden,
    commentPopover,
    quickLabelPicker,
    handleAnnotate,
    handleQuickLabel,
    handleToolbarClose,
    handleRequestComment,
    handleCommentSubmit,
    handleCommentLooksGood,
    handleCommentClose,
    handleFloatingQuickLabel,
    handleQuickLabelPickerDismiss,
    removeHighlight,
    clearAllHighlights,
    applyAnnotations,
    draftTargets,
    removeDraftTarget,
    flashDraftTarget,
    composerFocusToken,
    createdAnnotationIds: mintedIdsRef.current,
    prepareReopen,
    expireReopen,
    clearDisplayedContext,
    peekComment,
    armLinkOffer,
  };
}
