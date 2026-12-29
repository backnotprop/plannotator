import React, { createContext, useContext, useEffect, useState, useMemo, useSyncExternalStore } from "react";
import { isCodeFilePath, isCodeFilePathStrict, CODE_PATH_BARE_REGEX, parseCodePath } from "@plannotator/core/code-file";
import { BARE_MR_REF, findCrossRepoRef, forgeRefLinks, gitlabHostsSnapshot, matchCrossRepoRef, subscribeGitlabHosts, type CrossRepoRef } from "@plannotator/core/forge-refs";
import { CodeSnippetPreview } from "./CodeSnippetPreview";
import { useHoverPreview } from "../hooks/useHoverPreview";
import { matchInlineHtml } from '../utils/inlineHtmlTags';
import { inlineScan } from '../utils/inlineScan';
import { transformPlainText } from "../utils/inlineTransforms";
import { hasLinkedDocExtension } from "../utils/markdownExtensions";
import { getImageSrc } from "./ImageThumbnail";
import { ImageRetryContext, InlineImageTagsContext, UNAVAILABLE_IMAGE_CLASS, useImageResolver } from "./ImageResolverContext";
import { probeImage } from "./imageRetryProbe";
import { useCodePathValidation, type CodePathValidationContextValue } from "./CodePathValidationContext";
import { BarePathContext, CodeSpan, isNewTabClick, useLocalLinkMatch, useLocalLinkResolver, type BarePathWrap } from "./LocalLinkContext";
import type { ValidationEntry } from "../hooks/useValidatedCodePaths";
import { CodeFilePicker } from "./CodeFilePicker";
import { normalizeMathTex, renderMathToHtml } from "../utils/math";
import { useMathRenderer } from "../hooks/useMathRenderer";
import { HostTitle } from "./HostTitle";
import { AuthorColorText } from "./AuthorColorText";
import { matchAuthorColor } from "../utils/authorColor";
import { plainTextLinkSpans, usePlainTextLinkers } from "../utils/refCardProviders";
import { proseRefLinkProps } from "../utils/refCardClick";
import { autolinkMayFollow, autolinkRunningPast, emailMayFollow, findWwwAutolinks, matchEmailAutolink, matchHtmlEntity, matchWwwAutolink, wwwAutolinkHref } from "../utils/inlineAutolinks";
import { FOOTNOTE_REF_RE, footnoteKey } from "../utils/footnotes";
import { splitLinkDestination } from "../utils/linkDestination";
import { FootnoteRef, useFootnoteScope } from "./footnotes/footnoteScope";

export interface DocPreviewResult {
  contents?: string;
  filepath?: string;
}
export type DocPreviewFetcher = (path: string, base?: string) => Promise<DocPreviewResult | null>;

/** With `dir="ltr"`, an inline code span reads left to right on its own: a path or command inside a Hebrew or
 *  Arabic sentence stays whole and leaves the sentence's punctuation where it was. Changes nothing in English. A
 *  class, not a style attribute, so a code span's markup keeps no `style`. */
const CODE_BIDI = '[unicode-bidi:isolate]';

/**
 * Default code-file hover-preview fetcher — Plannotator's `/api/doc` behavior, verbatim.
 */
const defaultDocPreviewFetcher: DocPreviewFetcher = async (path, base) => {
  const params = new URLSearchParams({ path });
  if (base) params.set('base', base);
  const res = await fetch(`/api/doc?${params}`);
  return await res.json();
};

// Module-level fetcher, stable identity. Defaults to Plannotator's `/api/doc`.
// A host (e.g. Workspaces) calls setDocPreviewFetcher once at startup to load
// hover previews from its own backend.
let docPreviewFetcher: DocPreviewFetcher = defaultDocPreviewFetcher;

/** Override how code-file hover previews are fetched. Call once at app startup. */
export const setDocPreviewFetcher = (fetcher: DocPreviewFetcher): void => {
  docPreviewFetcher = fetcher;
};

/** Reset to the default (Plannotator `/api/doc`) fetcher. Mainly for tests. */
export const resetDocPreviewFetcher = (): void => {
  docPreviewFetcher = defaultDocPreviewFetcher;
};

/** Read the active fetcher at call time (so a late override is honored). */
export const getDocPreviewFetcher = (): DocPreviewFetcher => docPreviewFetcher;

/**
 * Decide how a candidate code-file path should render based on validation state:
 *   - 'link'           → clickable, opens directly via onOpenCodeFile(resolvedOrInput)
 *   - 'ambiguous-link' → clickable, opens a picker over `matches`
 *   - 'plain'          → not a link (file does not exist anywhere in the repo)
 *
 * No provider or `ready: false` falls back to optimistic 'link' behavior.
 */
function gateCodePath(
  candidate: string,
  validation: CodePathValidationContextValue | null,
): { render: 'link'; resolved?: string } | { render: 'ambiguous-link'; matches: string[] } | { render: 'plain' } {
  if (!validation || !validation.ready) return { render: 'link' };
  const entry = validation.validated.get(candidate);
  // If the validator is ready but has no entry for this candidate, the
  // extractor intentionally excluded it (e.g., inside an HTML comment or
  // fenced code block). Demote rather than optimistically linking.
  if (!entry) return { render: 'plain' };
  switch ((entry as ValidationEntry).status) {
    case 'found':       return { render: 'link', resolved: (entry as Extract<ValidationEntry, { status: 'found' }>).resolved };
    case 'ambiguous':   return { render: 'ambiguous-link', matches: (entry as Extract<ValidationEntry, { status: 'ambiguous' }>).matches };
    case 'unavailable': return { render: 'link' };
    case 'missing':     return { render: 'plain' };
    default:            return { render: 'link' }; // unknown status — degrade to optimistic
  }
}

const CodeFileLink: React.FC<{
  candidate: string;
  display: string;
  onOpenCodeFile: (path: string) => void;
  baseDir?: string;
}> = ({ candidate, display, onOpenCodeFile, baseDir }) => {
  const validation = useCodePathValidation();
  const gate = gateCodePath(candidate, validation);
  const [pickerOpen, setPickerOpen] = useState(false);
  const parsed = parseCodePath(candidate);
  const hasLineRef = parsed.line != null;
  const hover = useHoverPreview<{ contents: string; filepath: string }>(async () => {
    const data = await docPreviewFetcher(candidate, baseDir);
    return data?.contents ? { contents: data.contents, filepath: data.filepath ?? candidate } : null;
  }, hasLineRef && gate.render !== 'plain');
  const hoverPreview = hover.preview;
  const anchorRef = hover.anchorRef;
  const handleMouseEnter = hover.onEnter;
  const handleMouseLeave = hover.onLeave;

  if (gate.render === 'plain') {
    return (
      <code className={`px-1.5 py-0.5 rounded bg-muted text-sm font-mono ${CODE_BIDI}`} dir="ltr">
        {display}
      </code>
    );
  }

  const isAmbiguous = gate.render === 'ambiguous-link';
  const lineSuffix = parsed.line != null ? `:${parsed.line}${parsed.lineEnd != null ? `-${parsed.lineEnd}` : ''}` : '';
  const handleClick = () => {
    handleMouseLeave();
    if (isAmbiguous) {
      setPickerOpen(true);
      return;
    }
    const resolvedPath = gate.render === 'link' && gate.resolved ? gate.resolved : candidate;
    onOpenCodeFile(gate.render === 'link' && gate.resolved ? resolvedPath + lineSuffix : candidate);
  };

  return (
    <>
      <code
        ref={(el) => { anchorRef.current = el; }}
        role="button"
        tabIndex={0}
        data-ambiguous={isAmbiguous ? "true" : undefined}
        onClick={handleClick}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handleClick(); } }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
        className={`code-file-link px-1.5 py-0.5 rounded bg-muted text-sm font-mono cursor-pointer hover:text-primary inline-flex items-center gap-1 transition-colors ${CODE_BIDI}`}
        dir="ltr"
        title={isAmbiguous ? `${display} — multiple matches` : `View: ${display}`}
      >
        {display}
        <CodeFileIcon />
        {isAmbiguous && (
          <sup className="text-[0.6rem] opacity-70 -ml-0.5">{(gate as { matches: string[] }).matches.length}</sup>
        )}
      </code>
      {hoverPreview && hasLineRef && (
        <CodeSnippetPreview
          anchorEl={anchorRef.current}
          contents={hoverPreview.contents}
          filepath={hoverPreview.filepath}
          line={parsed.line!}
          lineEnd={parsed.lineEnd}
          {...hover.previewHandlers}
        />
      )}
      {pickerOpen && isAmbiguous && (
        <CodeFilePicker
          anchorEl={anchorRef.current}
          matches={(gate as { matches: string[] }).matches}
          onPick={(path) => { setPickerOpen(false); onOpenCodeFile(path + lineSuffix); }}
          onDismiss={() => setPickerOpen(false)}
        />
      )}
    </>
  );
};

const DANGEROUS_PROTOCOL = /^\s*(javascript|data|vbscript|file)\s*:/i;
/**
 * A code span at the start of `text`, as CommonMark reads one: a run of N
 * backticks closed by the next run of exactly N, so a span can hold shorter
 * runs (``use `x` here``). One space comes off each side when both sides have
 * one and the content is not all spaces, so `` `x` `` shows `x` in backticks.
 * Null when no run of the same length closes it.
 */
export function matchCodeSpan(text: string): { content: string; length: number } | null {
  const open = /^`+/.exec(text);
  if (!open) return null;
  const width = open[0].length;
  const runs = /`+/g;
  runs.lastIndex = width;
  for (let run = runs.exec(text); run; run = runs.exec(text)) {
    if (run[0].length !== width) continue;
    let content = text.slice(width, run.index);
    if (content.length > 1 && content[0] === ' ' && content[content.length - 1] === ' ' && content.trim() !== '') {
      content = content.slice(1, -1);
    }
    return content ? { content, length: run.index + width } : null;
  }
  return null;
}

function sanitizeLinkUrl(url: string): string | null {
  if (DANGEROUS_PROTOCOL.test(url)) return null;
  return url;
}

const CodeFileIcon = () => (
  <svg
    className="w-3 h-3 opacity-50 flex-shrink-0"
    fill="none"
    viewBox="0 0 24 24"
    stroke="currentColor"
    strokeWidth={2}
    aria-hidden="true"
  >
    <path strokeLinecap="round" strokeLinejoin="round" d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" />
  </svg>
);

const InlineMath: React.FC<{ tex: string }> = ({ tex }) => {
  const normalizedTex = normalizeMathTex(tex);
  const renderer = useMathRenderer();
  const html = useMemo(() => renderMathToHtml(normalizedTex, false, renderer), [normalizedTex, renderer]);

  // Same wrapper in both branches (see MathBlock): the placeholder carries the
  // attributes annotation restore keys on, with the TeX as a text child.
  if (html === null) {
    return (
      <span
        className="math-inline math-annotatable text-foreground"
        data-math-tex={normalizedTex}
        data-math-display="false"
        aria-label={normalizedTex}
      >
        {normalizedTex}
      </span>
    );
  }

  return (
    <span
      className="math-inline math-annotatable text-foreground"
      data-math-tex={normalizedTex}
      data-math-display="false"
      aria-label={normalizedTex}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
};

function canRenderSpacedDollarMath(tex: string): boolean {
  const trimmed = normalizeMathTex(tex);
  if (!trimmed) return false;
  if (!/^\s|\s$/.test(tex)) return true;
  // Padding must be symmetric (`$ y $`). In `$write-better on the copy, and $`
  // the closing `$` is really the opener of the next `$skill` token.
  if (/^\s/.test(tex) !== /\s$/.test(tex)) return false;
  return (
    /\\[a-zA-Z]+/.test(trimmed) ||
    /[=^_{}+\-*/<>|]/.test(trimmed) ||
    /^[a-zA-Z]$/.test(trimmed)
  );
}

// Trim trailing sentence punctuation from a bare URL, but keep closing
// brackets when they balance an opener inside the URL (Wikipedia-style
// https://…/Function_(mathematics) should keep its closing paren).
export function trimUrlTail(url: string): string {
  const balanced = (u: string, close: string, open: string): boolean => {
    let opens = 0, closes = 0;
    for (const c of u) {
      if (c === open) opens++;
      else if (c === close) closes++;
    }
    return opens >= closes;
  };
  while (url.length > 0) {
    const last = url[url.length - 1];
    if (!/[.,;:!?)\]}>"']/.test(last)) break;
    if (last === ')' && balanced(url, ')', '(')) break;
    if (last === ']' && balanced(url, ']', '[')) break;
    if (last === '}' && balanced(url, '}', '{')) break;
    url = url.slice(0, -1);
  }
  return url;
}

// Index of the first bare `http(s)://` URL that starts after index 0 and
// before `end` at a word boundary AND runs past `end`, or -1. Only such a
// URL needs the chunk split: one that ends inside the chunk is linked by
// emitPlainTextWithBareUrls in the same pass, exactly as before, so a
// paragraph of many URLs stays one pass instead of a loop turn (and a
// rescan of the rest of the text) per URL. Index 0 is left to the caller's
// own bare-URL check, which already ran for it.
const BARE_URL_SCHEME = /https?:\/\//g;
const BARE_URL_AT = /https?:\/\/[^\s<>"']+/y;
function bareUrlRunningPast(text: string, end: number): number {
  // Only a scheme that starts before `end` counts, so read no further than
  // `end` plus the longest scheme ("https://" less its first character).
  const window = text.slice(0, end + 7);
  BARE_URL_SCHEME.lastIndex = 1;
  let m: RegExpExecArray | null;
  while ((m = BARE_URL_SCHEME.exec(window)) !== null && m.index < end) {
    if (/\w/.test(window[m.index - 1])) continue;
    BARE_URL_AT.lastIndex = m.index;
    const url = BARE_URL_AT.exec(text);
    if (!url) continue;
    const urlEnd = m.index + trimUrlTail(url[0]).length;
    if (urlEnd > end) return m.index;
    // The URL ends inside the chunk; look for the next one after it.
    BARE_URL_SCHEME.lastIndex = Math.max(urlEnd, m.index + 1);
  }
  return -1;
}

// How far past a place the host's path finder (BarePathContext) is given words
// with no white space. A path in a message is far shorter (macOS caps a whole
// path at 1024 bytes), so paths are found as before; a longer run is read only
// this far, so time grows with the text's length.
const BARE_PATH_READ_CHARS = 1024;

// Index of the first host-found bare path (BarePathContext) that starts after
// index 0 and before `end` AND runs past `end`, or -1: `_`, `@` and `#` end a
// plain-text chunk, so a path holding one (`src/file_refs.ts`) would be cut
// there. Stop the chunk where the path starts instead, so the loop's own
// bare-path check takes it whole. Reads to the next white space, and at most
// BARE_PATH_READ_CHARS past `end`, so a long run with no white space is not
// read again by every chunk in it.
function barePathRunningPast(text: string, end: number, barePaths: BarePathWrap): number {
  const after = text.slice(end, end + BARE_PATH_READ_CHARS);
  const rest = after.search(/\s/);
  const window = text.slice(0, end + (rest === -1 ? after.length : rest));
  for (const span of barePaths.find(window)) {
    if (span.start > 0 && span.start < end && span.end > end && !/\w/.test(window[span.start - 1]!)) return span.start;
  }
  return -1;
}

// Scan a plain-text chunk for bare https?:// URLs and bare code file paths
// at word boundaries, emitting them as interactive nodes. Surrounding text
// passes through transformPlainText for emoji shortcodes + smart punctuation.
function emitPlainTextWithBareUrls(
  text: string,
  previousChar: string,
  parts: React.ReactNode[],
  nextKey: () => number,
  onOpenCodeFile?: (path: string) => void,
  validation?: CodePathValidationContextValue | null,
  baseDir?: string,
  barePaths?: BarePathWrap | null,
  sourceLike = false,
): void {
  if (text.length === 0) return;

  type Span = { start: number; end: number; kind: 'url'; value: string; href?: string }
    | { start: number; end: number; kind: 'path'; value: string }
    | { start: number; end: number; kind: 'host'; value: string }
    | { start: number; end: number; kind: 'node'; value: string; node: (key: number) => React.ReactNode };
  const spans: Span[] = [];

  // Collect bare URLs
  const urlRe = /https?:\/\/[^\s<>"']+/g;
  let m: RegExpExecArray | null;
  while ((m = urlRe.exec(text)) !== null) {
    const before = m.index === 0 ? previousChar : text[m.index - 1];
    if (/\w/.test(before)) continue;
    const url = trimUrlTail(m[0]);
    const safe = url.length > 0 ? sanitizeLinkUrl(url) : null;
    if (!safe) continue;
    spans.push({ start: m.index, end: m.index + url.length, kind: 'url', value: url });
    urlRe.lastIndex = m.index + url.length;
  }

  // Bare `www.` addresses (GFM extended autolinks), where no URL above took them.
  if (!sourceLike && text.includes('www.')) {
    for (const found of findWwwAutolinks(text, previousChar)) {
      if (spans.some(s => found.start < s.end && found.end > s.start)) continue;
      spans.push({ start: found.start, end: found.end, kind: 'url', value: found.shown, href: wwwAutolinkHref(found.shown) });
    }
  }

  // Collect bare code file paths (require /)
  if (onOpenCodeFile) {
    const pathRe = new RegExp(CODE_PATH_BARE_REGEX.source, 'g');
    while ((m = pathRe.exec(text)) !== null) {
      const before = m.index === 0 ? previousChar : text[m.index - 1];
      if (/\w/.test(before)) continue;
      const candidate = m[0];
      if (!isCodeFilePathStrict(candidate)) continue;
      const overlaps = spans.some(s => m!.index < s.end && m!.index + candidate.length > s.start);
      if (overlaps) continue;
      spans.push({ start: m.index, end: m.index + candidate.length, kind: 'path', value: candidate });
    }
  }

  // Paths the host finds (BarePathContext, opt-in), where nothing above took them.
  if (barePaths) {
    for (const found of barePaths.find(text)) {
      if (found.end <= found.start || found.start < 0 || found.end > text.length) continue;
      const before = found.start === 0 ? previousChar : text[found.start - 1];
      if (/\w/.test(before)) continue;
      if (spans.some(s => found.start < s.end && found.end > s.start)) continue;
      spans.push({ start: found.start, end: found.end, kind: 'host', value: text.slice(found.start, found.end) });
    }
  }

  // A host's plain-text linkers (utils/refCardProviders.ts), never over a URL or path above.
  spans.push(...plainTextLinkSpans(text, previousChar, spans));

  if (spans.length === 0) {
    parts.push(transformPlainText(text));
    return;
  }

  spans.sort((a, b) => a.start - b.start);

  let last = 0;
  for (const span of spans) {
    if (span.start > last) {
      parts.push(transformPlainText(text.slice(last, span.start)));
    }
    if (span.kind === 'node') {
      parts.push(span.node(nextKey()));
    } else if (span.kind === 'host') {
      parts.push(<React.Fragment key={nextKey()}>{barePaths!.wrap(span.value)}</React.Fragment>);
    } else if (span.kind === 'url') {
      parts.push(
        <a
          key={nextKey()}
          href={span.href ?? span.value}
          target="_blank"
          rel="noopener noreferrer"
          {...proseRefLinkProps(span.href ?? span.value)}
          className="text-primary underline underline-offset-2 hover:text-primary/80"
        >
          {span.value}
        </a>,
      );
    } else {
      const cleanPath = span.value.replace(/#.*$/, '');
      const gate = gateCodePath(cleanPath, validation ?? null);
      if (gate.render === 'plain') {
        // Bare prose, file doesn't exist — emit as plain text, no link styling.
        parts.push(transformPlainText(span.value));
      } else {
        parts.push(
          <CodeFileLink
            key={nextKey()}
            candidate={cleanPath}
            display={span.value}
            onOpenCodeFile={onOpenCodeFile!}
            baseDir={baseDir}
          />,
        );
      }
    }
    last = span.end;
  }
  if (last < text.length) {
    parts.push(transformPlainText(text.slice(last)));
  }
}

/**
 * An image a host resolver chose; a load failure shows the placeholder.
 *
 * The `<img>` element itself never leaves the document: on failure the
 * placeholder is inserted BEFORE it (React's reference node is then the
 * `<img>`, which it owns) and the `<img>` is hidden. Replacing the `<img>`
 * would make React insert before the node that follows it, and when that is
 * a text node the annotation highlighter already moved into a `<mark>` (a
 * restored comment starting right after the image), `insertBefore` throws
 * and the whole document unmounts. A loaded image's DOM is unchanged.
 */
function imgTagAttributes(tag: string): { src: string; alt: string; width?: number; height?: number } {
  const read = (name: string): string | undefined => {
    const found = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>"']+))`, 'i').exec(tag);
    const raw = found ? (found[1] ?? found[2] ?? found[3]) : undefined;
    return raw?.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  };
  const size = (name: string): number | undefined => {
    const value = read(name);
    return value && /^\d{1,5}$/.test(value) && Number(value) > 0 ? Number(value) : undefined;
  };
  return { src: read('src')?.trim() ?? '', alt: read('alt') ?? '', width: size('width'), height: size('height') };
}

/** Pictures that failed in this window, newest last, so one drawn again is its line from the first frame. */
const failedPictures = new Set<string>();
const FAILED_PICTURES_MAX = 500;
const HELD_MIN_PX = 40;
function noteFailed(src: string) {
  failedPictures.delete(src);
  failedPictures.add(src);
  if (failedPictures.size > FAILED_PICTURES_MAX) failedPictures.delete(failedPictures.values().next().value!);
}

const HostResolvedImage: React.FC<{
  src: string;
  alt: string;
  /** The original's width when `src` is a smaller copy (`ImageResolution.width`). */
  width?: number;
  height?: number;
  /** The src as written in the markdown (`data-image-src`, read by the image viewer's region comments). */
  writtenSrc?: string;
  onImageClick?: (src: string, alt: string) => void;
}> = ({ src, alt, width, height, writtenSrc, onImageClick }) => {
  const retry = useContext(ImageRetryContext);
  /** The src that failed, and the host's retry key then (`ImageRetryContext`). */
  const [failure, setFailure] = useState<{ src: string; key: string | number | undefined } | null>(() => (retry?.line && failedPictures.has(src) && retry.retries(src) ? { src, key: undefined } : null));
  const failed = failure?.src === src;
  /** A src that failed, then loaded off the page: the element loads it again under a new fragment (not sent). */
  const [reloaded, setReloaded] = useState<{ src: string; n: number } | null>(null);
  const retryKey = retry?.key;
  const [asked, setAsked] = useState(0);
  /** The height it had when it failed on screen: its line keeps that space until the document is drawn again. */
  const [heldHeight, setHeldHeight] = useState<number | null>(null);
  const tryable = failed && retry !== null && retry.retries(src);
  const retrying = tryable && failure.key !== retryKey;
  useEffect(() => {
    if (!retrying) return;
    // Off the page first (a few at a time in the window): the placeholder stays until the picture is there.
    return probeImage(src, (loaded) => {
      if (!loaded) return setFailure({ src, key: retryKey });
      failedPictures.delete(src);
      // The same element, a new URL string: WebKit does not load again a URL that failed for it when it is set again.
      setReloaded((last) => ({ src, n: last?.src === src ? last.n + 1 : 1 }));
      setFailure(null);
    });
  }, [retrying, src, retryKey, asked]);
  const again = () => {
    setFailure({ src, key: undefined });
    setAsked((n) => n + 1);
  };
  const shownSrc = reloaded?.src === src && !src.includes('#') ? `${src}#retry-${reloaded.n}` : src;
  return (
    <>
      {failed && (
        <span key="unavailable" className={`${UNAVAILABLE_IMAGE_CLASS} annotation-exclude`} title="Image could not be loaded" data-image-unavailable={tryable && retry.line ? (heldHeight ? 'held' : 'line') : ''} style={heldHeight ? { minHeight: heldHeight } : undefined}>
          {tryable && retry.line ? (
            <>
              {retry.line}
              <span data-image-name="">{alt || 'Image'}</span>
              <button type="button" data-image-again="" aria-disabled={(retrying && failure.key === undefined) || undefined} aria-label={`Try again: ${alt || 'Image'}`} onClick={(event) => (event.stopPropagation(), !retrying && again())}>
                Try again
              </button>
            </>
          ) : (
            alt || 'Image'
          )}
        </span>
      )}
      <img
        key="image"
        src={shownSrc}
        alt={failed ? '' : alt}
        width={width}
        height={height}
        data-image-src={writtenSrc}
        data-image-failed={failed ? '' : undefined}
        hidden={failed || undefined}
        aria-hidden={failed || undefined}
        className={failed ? undefined : 'max-w-full rounded my-2 cursor-zoom-in'}
        loading="lazy"
        // Only for a host's smaller copy (`width`): the default stays as it was for every other host.
        decoding={width ? 'async' : undefined}
        onError={(event) => {
          if (retry?.line) {
            noteFailed(src);
            const height = event.currentTarget.offsetHeight;
            setHeldHeight(height > HELD_MIN_PX ? height : null);
          }
          setFailure({ src, key: retryKey });
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (!failed) onImageClick?.(src, alt);
        }}
      />
    </>
  );
};

const HostResolvedMedia: React.FC<{ src: string; alt: string; writtenSrc: string; media: 'audio' | 'video' }> = ({ src, alt, writtenSrc, media }) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = failedSrc === src;
  const noun = media === 'audio' ? 'Sound' : 'Video';
  const props = {
    src,
    controls: true,
    preload: 'metadata',
    'aria-label': failed ? undefined : alt || writtenSrc.replace(/[?#].*$/, '').split(/[\\/]/).pop() || noun,
    title: alt || undefined,
    hidden: failed || undefined,
    'aria-hidden': failed || undefined,
    'data-inline-media': media,
    className: failed ? undefined : media === 'video' ? 'annotation-exclude block max-w-full max-h-[70vh] rounded my-2' : 'annotation-exclude block max-w-full my-2',
    onError: () => setFailedSrc(src),
  } as const;
  return (
    <>
      {failed && (
        <span key="unavailable" className={`${UNAVAILABLE_IMAGE_CLASS} annotation-exclude`} title={`${noun} could not be loaded`} data-image-unavailable="">
          {alt || noun}
        </span>
      )}
      {media === 'audio' ? <audio key="media" {...props} /> : <video key="media" {...props} playsInline />}
    </>
  );
};

/**
 * Whether a digit-only 6/8-digit `#123456` is an issue ref (when a ref link can
 * be built) rather than a hex swatch. Off by default: every host renders such
 * values as colours. The Plannotator Inbox turns it on through
 * `configurePlannotatorUI({ digitHexIssueRefs: true })` (#1932).
 */
let digitHexIssueRefs = false;

/**
 * Forge comment text (a GitHub issue, PR or comment body) shows every newline
 * as a line break. Provided by `RenderedMarkdown`'s `softLineBreaks` prop;
 * absent (false), a bare newline stays a soft break (a space), as in files.
 */
export const SoftLineBreaksContext = createContext<boolean>(false);

/**
 * A view of the source (the plan diff): GFM's `www.` and e-mail autolinks
 * and HTML character references stay as written, as `[^1]` does there.
 * Default false: every other surface draws them.
 */
export const SourceLikeInlineContext = createContext<boolean>(false);

/**
 * Whether an `@name` links to the repo host's user page when a repo is
 * known. Provided by `Viewer` from `refRepo.users`; absent (true), it links
 * as always. False: the `@name` draws as it does with no repo known. A
 * function: the host names each `@name`'s link itself (null: no link, drawn
 * as with no repo known), repo or not.
 */
export const RefUserLinksContext = createContext<RefUserLinks>(true);
export type RefUserLinks = boolean | ((handle: string) => string | null);

export function setDigitHexIssueRefs(on: boolean): void {
  digitHexIssueRefs = on;
}

export function resetDigitHexIssueRefs(): void {
  digitHexIssueRefs = false;
}

export function getDigitHexIssueRefs(): boolean {
  return digitHexIssueRefs;
}

/**
 * Whether, and on which host, an `owner/repo#123` ref links when the caller
 * names no repo of its own (no `githubRepo`). `false` (the default): such refs
 * stay plain text, exactly as before. `true`: they link on github.com
 * (`forgeRefLinks`' rule for a repo with no host). `{ host }`: they link on
 * that host by the same rule (GitLab's `/-/issues/N`; a host `forgeRefLinks`
 * cannot form a link for leaves them plain). A caller that names its repo is
 * unchanged either way (that repo's forge host decides). The Plannotator
 * Inbox turns it on through `configurePlannotatorUI({ crossRepoRefsWithoutRepo })`
 * with the host most of its projects use: a thread whose project has no git
 * origin still links the refs agents are told to write. Changing it re-renders
 * every mounted `InlineMarkdown`.
 */
export type CrossRepoRefsWithoutRepo = boolean | { host: string };
// `withoutRepo`: the host is a guess, so GitLab's `group/project!45` stays plain (it needs a real GitLab project).
let crossRepoDefault: { host?: string; withoutRepo: true } | null = null;
const crossRepoListeners = new Set<() => void>();

export function setCrossRepoRefsWithoutRepo(on: CrossRepoRefsWithoutRepo): void {
  const next = on === false ? null : on === true ? { withoutRepo: true as const } : { host: on.host, withoutRepo: true as const };
  if (next?.host === crossRepoDefault?.host && (next === null) === (crossRepoDefault === null)) return;
  crossRepoDefault = next;
  for (const listener of crossRepoListeners) listener();
}

export function resetCrossRepoRefsWithoutRepo(): void {
  setCrossRepoRefsWithoutRepo(false);
}

export function getCrossRepoRefsWithoutRepo(): CrossRepoRefsWithoutRepo {
  if (!crossRepoDefault) return false;
  return crossRepoDefault.host === undefined ? true : { host: crossRepoDefault.host };
}

function subscribeCrossRepoDefault(listener: () => void): () => void {
  crossRepoListeners.add(listener);
  return () => crossRepoListeners.delete(listener);
}
const crossRepoDefaultSnapshot = () => crossRepoDefault;

/**
 * Scanner that walks a text string and emits React nodes for inline markdown:
 * emphasis (**bold**, *italic*, _italic_, ***both***), `code`, ~~strikethrough~~,
 * [label](url) / ![alt](src) / <autolink>, bare https:// URLs, [[wiki-links]],
 * inline math ($...$), hex color swatches (#fff / #123abc), @mentions, #issue-refs, and backslash
 * escapes. Plain-text chunks outside these patterns pass through
 * `transformPlainText` for emoji shortcodes + smart punctuation.
 */
export const InlineMarkdown: React.FC<{
  text: string;
  onOpenLinkedDoc?: (path: string) => void;
  /**
   * SYNCHRONOUS wiki-link resolution (host-backed, e.g. an in-memory cache).
   * Called with the RAW stored target of a `[[target]]` / `[[target|label]]`
   * wiki-link — before any path normalization (no `.md` appended), so opaque
   * ids like `doc_01XYZ` arrive verbatim.
   *
   * Absent, or returning null/undefined → exactly today's rendering (stored
   * label, live link). `label` → displayed instead of the stored label (the
   * stored label is the fallback, the target the last resort). `status:
   * 'deleted'` → a muted, non-interactive span (no anchor, no link icon,
   * `onOpenLinkedDoc` is NOT wired) titled "Document deleted".
   *
   * Deliberately sync-only: no async variant, no loading states. Back it
   * with a cache you keep hydrated.
   */
  resolveLinkedDoc?: (target: string) => { label?: string; status?: 'active' | 'deleted' } | null;
  onOpenCodeFile?: (path: string) => void;
  onNavigateAnchor?: (hash: string) => void;
  imageBaseDir?: string;
  onImageClick?: (src: string, alt: string) => void;
  /** Repo path (`owner/repo`, `group/sub/project`) bare `#123` / `@user` refs link into. */
  githubRepo?: string;
  /** Host of that repo's git remote; picks the forge refs link to. Absent means github.com. */
  repoHost?: string;
  /**
   * The text is a link's label: code, emphasis, strikethrough, escapes, math
   * and images render, and nothing that is itself a link does, since a link
   * cannot hold another.
   */
  linkLabel?: boolean;
}> = ({ text, onOpenLinkedDoc, resolveLinkedDoc, onOpenCodeFile, onNavigateAnchor, imageBaseDir, onImageClick, githubRepo, repoHost, linkLabel = false }) => {
  const validation = useCodePathValidation();
  const resolveLocalLink = useLocalLinkResolver();
  const matchLocalLink = useLocalLinkMatch();
  const barePaths = useContext(BarePathContext);
  const softLineBreaks = useContext(SoftLineBreaksContext);
  const sourceLike = useContext(SourceLikeInlineContext);
  const footnotes = useFootnoteScope();
  const resolveImage = useImageResolver();
  const inlineImageTags = useContext(InlineImageTagsContext);
  const refUserLinks = useContext(RefUserLinksContext);
  useSyncExternalStore(subscribeGitlabHosts, gitlabHostsSnapshot, gitlabHostsSnapshot);
  const refLinks = forgeRefLinks({ display: githubRepo, host: repoHost });
  // Text already on screen links once a host registers a plain-text linker.
  usePlainTextLinkers();
  // Cross-repo `owner/repo#123` refs: for a caller that names its project's
  // repo (it knows the forge); otherwise they stay plain text, unless the
  // host opted in (`crossRepoRefsWithoutRepo`: the host it names, else
  // github.com). With a code-file handler, an `owner/repo`
  // that is a code path not known to be missing stays the file (`src/app.js#12`).
  const crossRepoFallback = useSyncExternalStore(subscribeCrossRepoDefault, crossRepoDefaultSnapshot, crossRepoDefaultSnapshot);
  const crossRepoProject = githubRepo ? { host: repoHost } : crossRepoFallback;
  const crossRepoAccept = (ref: CrossRepoRef): boolean =>
    !(onOpenCodeFile && isCodeFilePathStrict(ref.path) && gateCodePath(ref.path, validation ?? null).render !== 'plain');
  // A mail link. A host whose test takes `mailto:` (LocalLinkMatchContext) and answers `unavailable` gets inert text.
  // Absent, `isLocalLinkTarget` never takes a scheme, so the mail link draws as always.
  const renderMailLink = (email: string, k: number): React.ReactNode => {
    const mailLink = resolveLocalLink && matchLocalLink(`mailto:${email}`) ? resolveLocalLink(`mailto:${email}`) : null;
    if (mailLink?.kind === 'unavailable') {
      return (
        <HostTitle key={k} title={mailLink.title}>
          <span className="text-muted-foreground underline decoration-dotted underline-offset-2" data-local-link="unavailable">
            {email}
          </span>
        </HostTitle>
      );
    }
    return (
      <a
        key={k}
        href={`mailto:${email}`}
        className="text-primary underline underline-offset-2 hover:text-primary/80"
      >
        {email}
      </a>
    );
  };
  const parts: React.ReactNode[] = [];
  let remaining = text;
  let key = 0;
  let previousChar = "";
  // The closer searches below, over the whole text (utils/inlineScan): one forward scan.
  const scan = inlineScan(text);

  while (remaining.length > 0) {
    // Where `remaining` starts in `text`.
    const at = text.length - remaining.length;
    // HTML comments: skip entirely — they should be invisible per CommonMark.
    // The parser makes no block of its own for <!-- -->: it keeps a comment
    // whole in the block it is in, so every one lands here. Without this, path
    // detection would linkify paths inside comments.
    let match = scan.comment(at);
    if (match) {
      remaining = remaining.slice(match[0].length);
      previousChar = ">";
      continue;
    }

    // An author's text colour: `<span style="color: …">` / `<font color="…">`
    // (utils/authorColor). A refused colour still renders the words, uncoloured.
    const colored = remaining[0] === '<' ? matchAuthorColor(remaining) : null;
    if (colored) {
      const inner = (
        <InlineMarkdown
          text={colored.inner}
          onOpenLinkedDoc={onOpenLinkedDoc}
          resolveLinkedDoc={resolveLinkedDoc}
          onOpenCodeFile={onOpenCodeFile}
          onNavigateAnchor={onNavigateAnchor}
          imageBaseDir={imageBaseDir}
          onImageClick={onImageClick}
          githubRepo={githubRepo}
          repoHost={repoHost}
          linkLabel={linkLabel}
        />
      );
      parts.push(colored.color ? <AuthorColorText key={key++} color={colored.color}>{inner}</AuthorColorText> : <React.Fragment key={key++}>{inner}</React.Fragment>);
      remaining = remaining.slice(colored.length);
      previousChar = ">";
      continue;
    }

    // Raw HTML tags (utils/inlineHtmlTags): `<sub>` `<sup>` `<kbd>` `<mark>`
    // draw as elements, a void `<br>` as a line break; a tag the sanitizer
    // drops (`<iframe …>`, `<script>`) draws nothing, its words kept where they
    // are prose. A bare `<iframe>` mention stays text. Never markup: React
    // elements and text only.
    const html = remaining[0] === '<' && !sourceLike ? matchInlineHtml(remaining, scan.htmlTag(at)) : null;
    if (html) {
      if (html.kind === 'void') {
        // A `br` in its own place, as the highlighter expects: no wrapper around it.
        parts.push(<br key={key++} />);
      } else if (html.kind !== 'drop') {
        const inner = (
          <InlineMarkdown
            text={html.inner}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            githubRepo={githubRepo}
            repoHost={repoHost}
            linkLabel={linkLabel}
          />
        );
        parts.push(
          html.kind === 'unwrap' ? <React.Fragment key={key++}>{inner}</React.Fragment>
            : html.tag === 'kbd' ? <kbd key={key++} className="rounded border border-border bg-muted px-1 py-px font-mono text-[0.85em]">{inner}</kbd>
              : html.tag === 'mark' ? <span key={key++} data-html-mark="" className="rounded-sm bg-warning/25 px-0.5 text-foreground">{inner}</span>
                : html.tag === 'sub' ? <sub key={key++}>{inner}</sub>
                  : <sup key={key++}>{inner}</sup>,
        );
      }
      remaining = remaining.slice(html.length);
      previousChar = ">";
      continue;
    }

    // Inline math: \( ... \) or $...$ — require non-space content and avoid
    // display fences.
    if (remaining.startsWith('\\(')) {
      // The first `\)` after the opener not itself after a backslash.
      const close = scan.mathClose(at);
      const end = close < 0 ? -1 : close - at;
      if (end > 1) {
        const tex = remaining.slice(2, end);
        if (tex.trim()) {
          parts.push(<InlineMath key={key++} tex={tex} />);
          remaining = remaining.slice(end + 2);
          previousChar = ')';
          continue;
        }
      }
    }

    // Backslash escaping: \. \* \_ \` \[ \~ \$ etc. — emit literal char, hide backslash
    match = remaining.match(/^\\([\\*_`\[\]~!.()\-#>+|{}&$])/);
    if (match) {
      parts.push(match[1]);
      remaining = remaining.slice(2);
      previousChar = match[1];
      continue;
    }

    // HTML character reference (`&amp;`, `&copy;`, `&#8212;`): the character,
    // as React text. An unknown name stays as written.
    const entity = remaining[0] === '&' && !sourceLike ? matchHtmlEntity(remaining) : null;
    if (entity) {
      parts.push(entity.text);
      remaining = remaining.slice(entity.length);
      previousChar = entity.text[entity.text.length - 1] ?? ';';
      continue;
    }

    // Inline math: $...$ — require non-space content and avoid $$ display fences.
    if (remaining.startsWith('$') && previousChar !== '$' && !remaining.startsWith('$$')) {
      let end = -1;
      for (let i = 1; i < remaining.length; i++) {
        if (remaining[i] === '\\') {
          i++;
          continue;
        }
        if (remaining[i] === '$') {
          end = i;
          break;
        }
      }
      if (end > 1) {
        const tex = remaining.slice(1, end);
        // Money guard: `$A$B` where a digit immediately follows the closing `$`
        // is almost always two currency amounts ("$5-$10", "$50,000-$100,000",
        // "$5/mo and tier B is $10/mo"), not inline math — real inline math never
        // abuts a digit across the closing delimiter. Leave such text literal.
        const afterClose = remaining[end + 1];
        const looksLikeMoney = /^\s*\d/.test(tex) && afterClose !== undefined && /\d/.test(afterClose);
        if (!looksLikeMoney && canRenderSpacedDollarMath(tex)) {
          parts.push(<InlineMath key={key++} tex={tex} />);
          remaining = remaining.slice(end + 1);
          previousChar = '$';
          continue;
        }
      }
    }

    // Bare URL autolink: https://… preceded by word boundary.
    // Trailing sentence punctuation is trimmed so "See https://x.com."
    // renders the period outside the link. Closing brackets are kept when
    // they balance an earlier opener inside the URL (e.g. Wikipedia's
    // https://…/Function_(mathematics) keeps its trailing paren).
    if (!linkLabel && !/\w/.test(previousChar)) {
      const bareMatch = remaining.match(/^https?:\/\/[^\s<>"']+/);
      if (bareMatch) {
        const url = trimUrlTail(bareMatch[0]);
        const safe = url.length > 0 ? sanitizeLinkUrl(url) : null;
        if (safe) {
          parts.push(
            <a
              key={key++}
              href={safe}
              target="_blank"
              rel="noopener noreferrer"
              {...proseRefLinkProps(safe)}
              className="text-primary underline underline-offset-2 hover:text-primary/80"
            >
              {url}
            </a>,
          );
          remaining = remaining.slice(url.length);
          previousChar = url[url.length - 1];
          continue;
        }
      }
    }

    // Bare `www.` and e-mail addresses (GFM extended autolinks,
    // utils/inlineAutolinks). A `www.` link opens like a bare URL; an
    // e-mail address like `<a@b.co>` (the host's mailto rule included).
    if (!linkLabel && !sourceLike) {
      const www = remaining[0] === 'w' && autolinkMayFollow(previousChar) ? matchWwwAutolink(remaining) : null;
      if (www) {
        parts.push(
          <a
            key={key++}
            href={wwwAutolinkHref(www)}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-2 hover:text-primary/80"
          >
            {www}
          </a>,
        );
        remaining = remaining.slice(www.length);
        previousChar = www[www.length - 1];
        continue;
      }
      const email = emailMayFollow(previousChar) ? matchEmailAutolink(remaining) : null;
      if (email) {
        parts.push(renderMailLink(email, key++));
        remaining = remaining.slice(email.length);
        previousChar = email[email.length - 1];
        continue;
      }
    }

    // Cross-repo ref: owner/repo#123, shown as written, linked on the
    // project's forge host. Read before file-path detection, so
    // `vercel/next.js#1` is a ref, not a path (unless the viewer knows that
    // file, see crossRepoAccept); `docs/guide.md#2` stays a path.
    const crossRepoRef = crossRepoProject && !linkLabel ? matchCrossRepoRef(remaining, previousChar, crossRepoProject) : null;
    if (crossRepoRef && crossRepoAccept(crossRepoRef)) {
      parts.push(
        crossRepoRef.href ? (
          <a
            key={key++}
            href={crossRepoRef.href}
            target="_blank"
            rel="noopener noreferrer"
            {...proseRefLinkProps(crossRepoRef.href)}
            className="text-primary font-medium hover:underline"
          >
            {crossRepoRef.label}
          </a>
        ) : (
          crossRepoRef.label
        ),
      );
      remaining = remaining.slice(crossRepoRef.label.length);
      previousChar = crossRepoRef.label[crossRepoRef.label.length - 1];
      continue;
    }

    // A file path the host finds (BarePathContext, opt-in) starting here, after
    // cross-repo refs (`vercel/next.js#123` stays a ref),
    // whole: a chunk was stopped where it starts (barePathRunningPast), so a
    // `_` or `@` inside it does not cut it. Never where markdown starts (`*`,
    // `_`, `[`, a backtick), and a code path ui links itself stays ui's.
    if (barePaths && !linkLabel && !/\w/.test(previousChar) && /^[A-Za-z0-9./~]/.test(remaining)) {
      const head = remaining.slice(0, BARE_PATH_READ_CHARS);
      const space = head.search(/\s/);
      const word = space === -1 ? head : head.slice(0, space);
      const found = barePaths.find(word).find((span) => span.start === 0 && span.end > 0 && span.end <= word.length);
      if (found && !(onOpenCodeFile && isCodeFilePathStrict(word.slice(0, found.end)))) {
        const value = word.slice(0, found.end);
        parts.push(<React.Fragment key={key++}>{barePaths.wrap(value)}</React.Fragment>);
        remaining = remaining.slice(found.end);
        previousChar = value[value.length - 1]!;
        continue;
      }
    }

    // Autolinks: <https://url> or <email@domain.com>
    match = scan.urlAutolink(at);
    if (match && !linkLabel) {
      const url = match[1];
      parts.push(
        <a
          key={key++}
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          {...proseRefLinkProps(url)}
          className="text-primary underline underline-offset-2 hover:text-primary/80"
        >
          {url}
        </a>,
      );
      remaining = remaining.slice(match[0].length);
      previousChar = ">";
      continue;
    }
    match = scan.emailAutolink(at);
    if (match && !linkLabel) {
      parts.push(renderMailLink(match[1], key++));
      remaining = remaining.slice(match[0].length);
      previousChar = ">";
      continue;
    }

    // Keep custom autolinks literal; their contents should not
    // recurse into markdown parsing.
    match = remaining.match(/^<([A-Za-z][A-Za-z0-9.+-]{0,31}:[^\s<>]*)>/);
    if (match) {
      const content = match[1];
      parts.push(<span key={key++}>{`<${content}>`}</span>);
      remaining = remaining.slice(match[0].length);
      previousChar = ">";
      continue;
    }

    // Strikethrough: ~~text~~
    match = remaining.match(/^~~([\s\S]+?)~~/);
    if (match) {
      parts.push(
        <del key={key++}>
          <InlineMarkdown
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            text={match[1]}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
          />
        </del>,
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Bold + italic: ***text***
    match = remaining.match(/^\*\*\*([\s\S]+?)\*\*\*/);
    if (match) {
      parts.push(
        <strong key={key++} className="font-semibold">
          <em>
            <InlineMarkdown
              imageBaseDir={imageBaseDir}
              onImageClick={onImageClick}
              text={match[1]}
              onOpenLinkedDoc={onOpenLinkedDoc}
              resolveLinkedDoc={resolveLinkedDoc}
              onOpenCodeFile={onOpenCodeFile}
              onNavigateAnchor={onNavigateAnchor}
              githubRepo={githubRepo}
              repoHost={repoHost}
            />
          </em>
        </strong>,
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Bold: **text** ([\s\S]+? allows matching across hard line breaks)
    match = remaining.match(/^\*\*([\s\S]+?)\*\*/);
    if (match) {
      parts.push(
        <strong key={key++} className="font-semibold">
          <InlineMarkdown
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            text={match[1]}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
          />
        </strong>,
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Italic: *text* or _text_ (avoid intraword underscores). As on GitHub, a
    // `*` opens only before a non-space and closes only after one, and never
    // inside a code span, so globs (`*.log and *.tmp`) and products (`a * b`)
    // stay literal. Bold above keeps its looser pairing, so `** Note:**` stays bold.
    match = scan.asteriskItalic(at);
    if (match) {
      parts.push(
        <em key={key++}>
          <InlineMarkdown
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            text={match[1]}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
          />
        </em>,
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    match = !/[\p{L}\p{M}\p{N}_]/u.test(previousChar)
      ? scan.underscoreEmphasis(at)
      : null;
    if (match) {
      parts.push(
        <em key={key++}>
          <InlineMarkdown
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
            text={match[1]}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
          />
        </em>,
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Inline code: `code` — when the content is a code file path, render as clickable
    const codeSpan = remaining[0] === '`' ? matchCodeSpan(remaining) : null;
    if (remaining[0] === '`' && !codeSpan) {
      // A run with no closing run of the same length is literal, all of it: its
      // tail must not open a shorter span with a later backtick.
      const run = remaining.match(/^`+/)![0];
      parts.push(run);
      remaining = remaining.slice(run.length);
      previousChar = '`';
      continue;
    }
    if (codeSpan) {
      const codeContent = codeSpan.content;
      if (isCodeFilePath(codeContent) && onOpenCodeFile) {
        const cleanPath = codeContent.replace(/#.*$/, '');
        parts.push(
          <CodeFileLink
            key={key++}
            candidate={cleanPath}
            display={codeContent}
            onOpenCodeFile={onOpenCodeFile}
            baseDir={imageBaseDir}
          />,
        );
      } else {
        parts.push(
          <CodeSpan key={key++} text={codeContent}>
            <code className={`px-1.5 py-0.5 rounded bg-muted text-sm font-mono ${CODE_BIDI}`} dir="ltr">
              {codeContent}
            </code>
          </CodeSpan>,
        );
      }
      remaining = remaining.slice(codeSpan.length);
      previousChar = '`';
      continue;
    }

    // Hex color swatch — 3/4-digit forms need an a-f letter to avoid matching issue refs like #123.
    // 6/8-digit forms with no letter (#186379) are ambiguous. By default they
    // stay swatches (greys like #333333 are common in docs; six-digit issues are
    // rare). A host that opts in with `configurePlannotatorUI({ digitHexIssueRefs:
    // true })` (the Plannotator Inbox, #1932) gets an issue ref instead, but only
    // when a ref link can actually be built (`refLinks`: a repo path on a known
    // forge) and the ref branch below would take it: a word boundary and no
    // leading zero (issue numbers never start with 0, so #000000 stays a colour).
    match = remaining.match(
      /^(#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|(?=[0-9a-fA-F]*[a-fA-F])[0-9a-fA-F]{4}|(?=[0-9a-fA-F]*[a-fA-F])[0-9a-fA-F]{3}))(?![0-9a-fA-F\w])/,
    );
    if (match && digitHexIssueRefs && refLinks && /^#[1-9]\d*$/.test(match[1]) && !/\w/.test(previousChar)) {
      match = null;
    }
    if (match) {
      const hex = match[1];
      parts.push(
        <span
          key={key++}
          className="inline-flex items-center gap-1 align-middle"
        >
          <span
            className="inline-block w-3.5 h-3.5 rounded-sm border border-black/20 dark:border-white/20 flex-shrink-0"
            style={{ backgroundColor: hex }}
            title={hex}
          />
          <code className={`px-1.5 py-0.5 rounded bg-muted text-sm font-mono ${CODE_BIDI}`} dir="ltr">
            {hex}
          </code>
        </span>,
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Issue / PR reference: #123 — only at word boundary, digits only.
    // Hex-swatch branch above already consumed #fff / #123abc etc. (and digit-only
    // #123456 / #12345678 unless the host opted in), so a bare #\d+ here is an issue ref.
    if (!linkLabel && !/\w/.test(previousChar)) {
      match = remaining.match(/^#(\d+)(?!\w)/);
      if (match) {
        const num = match[1];
        const href = refLinks?.issue(num) ?? null;
        const label = `#${num}`;
        parts.push(
          href ? (
            <a
              key={key++}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              {...proseRefLinkProps(href)}
              className="text-primary font-medium hover:underline"
            >
              {label}
            </a>
          ) : (
            <span key={key++} className="text-primary font-medium">{label}</span>
          ),
        );
        remaining = remaining.slice(match[0].length);
        previousChar = match[0][match[0].length - 1];
        continue;
      }
    }

    // GitLab merge request: !123, on a GitLab project only, with `#123`'s boundary.
    // An image's `![` never matches (a digit must follow the `!`) and is read below; GitHub's `!123` stays plain text.
    const mergeRequest = !linkLabel && refLinks?.mergeRequest && !/\w/.test(previousChar) ? remaining.match(BARE_MR_REF) : null;
    if (mergeRequest) {
      const href = refLinks!.mergeRequest!(mergeRequest[1]);
      parts.push(
        <a key={key++} href={href} target="_blank" rel="noopener noreferrer" {...proseRefLinkProps(href)} className="text-primary font-medium hover:underline">
          {mergeRequest[0]}
        </a>,
      );
      remaining = remaining.slice(mergeRequest[0].length);
      previousChar = mergeRequest[0][mergeRequest[0].length - 1];
      continue;
    }

    // @mention — only at word boundary. GitHub-style handle pattern. It never ends mid-word: "@René" (or "@Rene"
    // with a combining accent) stays plain text, not blue up to the first non-ASCII letter.
    if (!linkLabel && !/\w/.test(previousChar)) {
      match = remaining.match(/^@([a-zA-Z][a-zA-Z0-9_-]{0,38})(?![\w\p{L}\p{M}])/u);
      if (match) {
        const handle = match[1];
        const href = typeof refUserLinks === "function" ? refUserLinks(handle) : refUserLinks ? refLinks?.user(handle) ?? null : null;
        const label = `@${handle}`;
        parts.push(
          href ? (
            <a
              key={key++}
              href={href}
              target="_blank"
              rel="noopener noreferrer"
              className="text-primary font-medium hover:underline"
            >
              {label}
            </a>
          ) : (
            <span key={key++} className="text-primary font-medium">{label}</span>
          ),
        );
        remaining = remaining.slice(match[0].length);
        previousChar = match[0][match[0].length - 1];
        continue;
      }
    }

    // Wikilinks: [[filename]] or [[filename|display text]]
    match = scan.wikiLink(at);
    if (match && !linkLabel) {
      const target = match[1].trim();
      const storedLabel = match[2]?.trim();
      // Host resolution gets the RAW target (pre-`.md` normalization): host
      // targets are opaque doc ids, not paths. null → today's rendering.
      const resolution = resolveLinkedDoc?.(target) ?? null;
      const display = resolution?.label || storedLabel || target;
      const targetPath = hasLinkedDocExtension(target)
        ? target
        : `${target}.md`;

      if (resolution?.status === 'deleted') {
        // Deleted doc: muted NON-link — no anchor, no pointer, no link icon —
        // even when onOpenLinkedDoc is present.
        parts.push(
          <span
            key={key++}
            className="text-muted-foreground line-through decoration-muted-foreground/60"
            title="Document deleted"
          >
            {display}
          </span>,
        );
      } else if (onOpenLinkedDoc) {
        parts.push(
          <a
            key={key++}
            href={targetPath}
            onClick={(e) => {
              e.preventDefault();
              onOpenLinkedDoc(targetPath);
            }}
            className="text-primary underline underline-offset-2 hover:text-primary/80 inline-flex items-center gap-1 cursor-pointer"
            title={`Open: ${target}`}
          >
            {display}
            <svg
              className="w-3 h-3 opacity-50 flex-shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
          </a>,
        );
      } else {
        parts.push(
          <span key={key++} className="text-primary">
            {display}
          </span>,
        );
      }
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    match = inlineImageTags && resolveImage && remaining[0] === '<' ? scan.imgTag(at) : null;
    if (match) {
      const tag = imgTagAttributes(match[0]);
      const resolved = tag.src ? resolveImage!(tag.src) : null;
      const shown = resolved?.kind === 'src' ? resolved.src : !resolved && /^https?:\/\//i.test(tag.src) ? tag.src : null;
      if (shown && resolved?.kind === 'src' && resolved.media) {
        parts.push(<HostResolvedMedia key={key++} src={shown} alt={tag.alt} writtenSrc={tag.src} media={resolved.media} />);
      } else if (shown) {
        parts.push(<HostResolvedImage key={key++} src={shown} alt={tag.alt} width={tag.width ?? (resolved?.kind === 'src' ? resolved.width : undefined)} height={tag.height} writtenSrc={tag.src} onImageClick={onImageClick} />);
      } else if (resolved?.kind === 'unavailable' && resolved.plain) {
        if (tag.alt) parts.push(tag.alt);
      } else if (tag.src) {
        parts.push(
          <span key={key++} className={UNAVAILABLE_IMAGE_CLASS} title={resolved?.kind === 'unavailable' ? resolved.title : undefined} data-image-unavailable="">
            {tag.alt || 'Image'}
          </span>,
        );
      }
      remaining = remaining.slice(match[0].length);
      previousChar = '>';
      continue;
    }

    // Images: ![alt](path)
    match = scan.image(at);
    if (match) {
      const alt = match[1];
      const { url: src, title: imageTitle } = splitLinkDestination(match[2]);
      // A host's resolver (RenderedMarkdown `resolveImage`) decides first;
      // null from it, or no resolver, keeps the default resolution.
      const resolvedImage = resolveImage ? resolveImage(src) : null;
      if (resolvedImage?.kind === 'unavailable') {
        // `plain`: only the image's words, as text (nothing when it has none).
        if (resolvedImage.plain) {
          if (alt) parts.push(alt);
        } else {
          parts.push(
            <span
              key={key++}
              className={UNAVAILABLE_IMAGE_CLASS}
              title={resolvedImage.title}
              data-image-unavailable=""
            >
              {alt || 'Image'}
            </span>,
          );
        }
        remaining = remaining.slice(match[0].length);
        previousChar = match[0][match[0].length - 1] || previousChar;
        continue;
      }
      const imgSrc = resolvedImage?.kind === 'src'
        ? resolvedImage.src
        : /^(https?:\/\/|data:|blob:)/i.test(src)
          ? src
          : getImageSrc(src, imageBaseDir);
      parts.push(
        resolvedImage?.kind === 'src' && resolvedImage.media ? (
          <HostResolvedMedia key={key++} src={imgSrc} alt={alt} writtenSrc={src} media={resolvedImage.media} />
        ) : resolveImage ? (
          // With a host resolver, an image that fails to load becomes the
          // same placeholder instead of a broken-image icon.
          <HostResolvedImage key={key++} src={imgSrc} alt={alt} width={resolvedImage?.kind === 'src' ? resolvedImage.width : undefined} writtenSrc={src} onImageClick={onImageClick} />
        ) : (
          <img
            key={key++}
            src={imgSrc}
            alt={alt}
            title={imageTitle}
            data-image-src={src}
            className="max-w-full rounded my-2 cursor-zoom-in"
            loading="lazy"
            onClick={(e) => {
              e.stopPropagation();
              onImageClick?.(imgSrc, alt);
            }}
          />
        ),
      );
      remaining = remaining.slice(match[0].length);
      previousChar = match[0][match[0].length - 1] || previousChar;
      continue;
    }

    // Footnote reference `[^label]` to a note this document defines
    // (components/footnotes); any other `[^…]` stays literal.
    const footnoteRef = footnotes && !linkLabel && remaining[1] === '^' ? FOOTNOTE_REF_RE.exec(remaining) : null;
    const footnoteNumber = footnoteRef ? footnotes!.numbers.get(footnoteKey(footnoteRef[1])) : undefined;
    if (footnoteRef && footnoteNumber !== undefined) {
      parts.push(<FootnoteRef key={key++} scope={footnotes!} label={footnoteRef[1]} number={footnoteNumber} />);
      remaining = remaining.slice(footnoteRef[0].length);
      previousChar = ']';
      continue;
    }

    // Links: [text](url) — url may contain balanced parens (e.g. Wikipedia
    // /Function_(mathematics)). Plain `[^)]+` would truncate at the first
    // inner close-paren, so we scan the destination manually tracking depth.
    const linkParsed = (() => {
      if (linkLabel || remaining[0] !== '[') return null;
      // A backslash skips the next character; brackets nest, and so do the
      // url's parentheses; a line break in the url means no link.
      const found = scan.link(at);
      if (!found) return null;
      const linkText = text.slice(at + 1, found.textEnd);
      // `[x](url "title")`: the title is not part of the url.
      const { url: linkUrl, title: linkTitle } = splitLinkDestination(text.slice(found.textEnd + 2, found.urlEnd));
      if (!linkText || !linkUrl) return null;
      return { linkText, linkUrl, linkTitle, consumed: found.urlEnd + 1 - at };
    })();
    if (linkParsed) {
      const { linkText, linkUrl, linkTitle, consumed } = linkParsed;
      // Its label is markdown too (`` [`README.md`](…) ``), drawn without links.
      const label = <InlineMarkdown text={linkText} linkLabel imageBaseDir={imageBaseDir} githubRepo={githubRepo} repoHost={repoHost} />;
      const safeLinkUrl = sanitizeLinkUrl(linkUrl);

      // Dangerous protocol stripped — render as plain text, not a dead link
      if (safeLinkUrl === null) {
        parts.push(<span key={key++}>{label}</span>);
        remaining = remaining.slice(consumed);
        previousChar = ')';
        continue;
      }

      // Local doc: .md / .mdx / .txt / .html / .htm, optionally with #fragment.
      // Fragment is stripped before handing to onOpenLinkedDoc (overlay has
      // no anchor-scroll support today).
      const isLocalDoc =
        hasLinkedDocExtension(linkUrl, { allowFragment: true }) &&
        !linkUrl.startsWith("http://") &&
        !linkUrl.startsWith("https://");
      const isCodeFile = !isLocalDoc && isCodeFilePath(linkUrl);
      const linkedDocPath = isLocalDoc ? linkUrl.replace(/#.*$/, '') : linkUrl;
      const codeFilePath = isCodeFile ? linkUrl.replace(/#.*$/, '') : linkUrl;
      const isInPageAnchor = safeLinkUrl.startsWith('#');
      // A host's resolver (Viewer `resolveLocalLink`) decides local paths
      // first; null from it, or no resolver, keeps the branches below.
      const localLink = resolveLocalLink && matchLocalLink(linkUrl) ? resolveLocalLink(linkUrl) : null;

      if (localLink?.kind === 'open') {
        const openLink = localLink.open;
        const hostHref = localLink.href;
        const link = (
          <a
            href={hostHref ?? safeLinkUrl}
            onClick={(e) => {
              // With the host's own address, a new-tab click goes there.
              if (hostHref && isNewTabClick(e)) return;
              e.preventDefault();
              e.stopPropagation();
              openLink();
            }}
            // Without it, a middle click would open the path on the host's own origin.
            onAuxClick={hostHref ? undefined : (e) => e.preventDefault()}
            className="text-primary underline underline-offset-2 hover:text-primary/80 inline-flex items-center gap-1 cursor-pointer"
            data-local-link="open"
          >
            {label}
            <svg
              className="w-3 h-3 opacity-50 flex-shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
          </a>
        );
        parts.push(
          localLink.wrap
            ? <React.Fragment key={key++}>{localLink.wrap(link)}</React.Fragment>
            : <HostTitle key={key++} title={localLink.title}>{link}</HostTitle>,
        );
      } else if (localLink?.kind === 'unavailable') {
        const inert = (
          <span className="text-muted-foreground underline decoration-dotted underline-offset-2" data-local-link="unavailable">
            {label}
          </span>
        );
        parts.push(
          localLink.wrap
            ? <React.Fragment key={key++}>{localLink.wrap(inert)}</React.Fragment>
            : <HostTitle key={key++} title={localLink.title}>{inert}</HostTitle>,
        );
        if (localLink.after) parts.push(<React.Fragment key={key++}>{localLink.after}</React.Fragment>);
      } else if (isInPageAnchor) {
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            onClick={onNavigateAnchor ? (e) => {
              e.preventDefault();
              onNavigateAnchor(safeLinkUrl);
            } : undefined}
            className="text-primary underline underline-offset-2 hover:text-primary/80"
          >
            {label}
          </a>,
        );
      } else if (isLocalDoc && onOpenLinkedDoc) {
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            onClick={(e) => {
              e.preventDefault();
              onOpenLinkedDoc(linkedDocPath);
            }}
            className="text-primary underline underline-offset-2 hover:text-primary/80 inline-flex items-center gap-1 cursor-pointer"
            title={`Open: ${linkUrl}`}
          >
            {label}
            <svg
              className="w-3 h-3 opacity-50 flex-shrink-0"
              fill="none"
              viewBox="0 0 24 24"
              stroke="currentColor"
              strokeWidth={2}
              aria-hidden="true"
            >
              <path
                strokeLinecap="round"
                strokeLinejoin="round"
                d="M19.5 14.25v-2.625a3.375 3.375 0 00-3.375-3.375h-1.5A1.125 1.125 0 0113.5 7.125v-1.5a3.375 3.375 0 00-3.375-3.375H8.25m2.25 0H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 00-9-9z"
              />
            </svg>
          </a>,
        );
      } else if (isCodeFile && onOpenCodeFile) {
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            onClick={(e) => {
              e.preventDefault();
              onOpenCodeFile(codeFilePath);
            }}
            className="text-primary underline underline-offset-2 hover:text-primary/80 inline-flex items-center gap-1 cursor-pointer"
            title={`View: ${linkUrl}`}
          >
            {label}
            <CodeFileIcon />
          </a>,
        );
      } else if (isLocalDoc) {
        // No handler — render as plain link (e.g., in shared/portal views)
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            className="text-primary underline underline-offset-2 hover:text-primary/80"
          >
            {label}
          </a>,
        );
      } else {
        parts.push(
          <a
            key={key++}
            href={safeLinkUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="text-primary underline underline-offset-2 hover:text-primary/80"
            title={linkTitle}
          >
            {label}
          </a>,
        );
      }
      remaining = remaining.slice(consumed);
      previousChar = ')';
      continue;
    }

    // Forge text: a bare newline is a line break too.
    if (softLineBreaks && remaining[0] === "\n") {
      parts.push(<br key={key++} />);
      remaining = remaining.slice(1);
      previousChar = "\n";
      continue;
    }

    // Hard line break: two+ trailing spaces + newline, or backslash + newline
    const hardBreak = scan.hardBreak(at);
    if (hardBreak) {
      const before = remaining.slice(0, hardBreak.index - at);
      if (before) {
        parts.push(
          <InlineMarkdown
            key={key++}
            text={before}
            onOpenLinkedDoc={onOpenLinkedDoc}
            resolveLinkedDoc={resolveLinkedDoc}
            onOpenCodeFile={onOpenCodeFile}
            onNavigateAnchor={onNavigateAnchor}
            githubRepo={githubRepo}
            repoHost={repoHost}
            imageBaseDir={imageBaseDir}
            onImageClick={onImageClick}
          />,
        );
      }
      parts.push(<br key={key++} />);
      remaining = remaining.slice(hardBreak.index - at + hardBreak.length);
      previousChar = "\n";
      continue;
    }

    // Find next special character or consume one regular character.
    // `h` is intentionally NOT in this class — plain-text chunks may contain
    // `h` mid-word (e.g. ":heart:", "hello"), and splitting on it breaks
    // multi-char patterns like emoji shortcodes. Bare URLs are instead
    // detected inline via emitPlainTextWithBareUrls() below.
    const nextSpecial = remaining.slice(1).search(softLineBreaks ? /[\*_`\[!~\\<#@$&\n]/ : /[\*_`\[!~\\<#@$&]/);
    // A bare URL that starts inside this plain-text chunk and runs past its
    // end would be cut there, and `_`, `~`, `#`, `@`, `$` and `!` all end a
    // chunk (`…/w/ws_01…` rendered a link to `…/w/ws`). Stop the chunk where
    // that URL starts instead, so the bare-URL branch above takes it whole.
    const chunkEnd = nextSpecial === -1 ? remaining.length : nextSpecial + 1;
    // Same for an owner/repo#123 ref: `#` (and `_` in a name) ends a chunk, so
    // stop before the ref and let the cross-repo branch above take it whole.
    // A ref inside a URL never splits it: the URL starts first and wins.
    let urlAt = linkLabel ? -1 : bareUrlRunningPast(remaining, chunkEnd);
    // Likewise a `www.` or e-mail address (an e-mail address always holds the `@` that ends its chunk).
    const autolinkAt = linkLabel || sourceLike ? -1 : autolinkRunningPast(remaining, chunkEnd);
    if (autolinkAt > 0 && (urlAt === -1 || autolinkAt < urlAt)) urlAt = autolinkAt;
    const refAt = crossRepoProject && !linkLabel ? findCrossRepoRef(remaining, urlAt === -1 ? chunkEnd : urlAt, crossRepoProject, crossRepoAccept) : -1;
    let splitAt = refAt !== -1 ? refAt : urlAt;
    // A host-found path running past the chunk (BarePathContext): split where it starts. Never inside a link's label.
    const pathAt = barePaths && !linkLabel ? barePathRunningPast(remaining, chunkEnd, barePaths) : -1;
    if (pathAt > 0 && (splitAt === -1 || pathAt < splitAt)) splitAt = pathAt;
    if (splitAt !== -1) {
      const before = remaining.slice(0, splitAt);
      if (linkLabel) parts.push(transformPlainText(before));
      else emitPlainTextWithBareUrls(before, previousChar, parts, () => key++, onOpenCodeFile, validation, imageBaseDir, barePaths, sourceLike);
      previousChar = before[before.length - 1] || previousChar;
      remaining = remaining.slice(splitAt);
      continue;
    }
    const plainText = nextSpecial === -1 ? remaining : remaining.slice(0, nextSpecial + 1);
    if (linkLabel) parts.push(transformPlainText(plainText));
    else emitPlainTextWithBareUrls(plainText, previousChar, parts, () => key++, onOpenCodeFile, validation, imageBaseDir, barePaths, sourceLike);
    previousChar = plainText[plainText.length - 1] || previousChar;
    if (nextSpecial === -1) {
      break;
    }
    remaining = remaining.slice(nextSpecial + 1);
  }

  return <>{parts}</>;
};
