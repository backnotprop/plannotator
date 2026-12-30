/**
 * The comment composer's textarea with its token highlight layer (skill
 * references, host `@` mentions), moved out of CommentPopover so a host can
 * put the same field in its own composer (the Plannotator Inbox's reply box
 * and New message). CommentPopover renders it with every default, so its
 * markup is unchanged.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { SkillReferenceToken } from '../utils/skillReferences';
import {
  mentionTokenRanges,
  mergeTokenRanges,
  skillTokenRanges,
  type ComposerTokenRange,
} from '../utils/composerTokens';
import type { MentionPerson } from '../utils/mentions';

/** Classes shared by the textarea and its highlight mirror — font, size,
 * and box metrics MUST stay identical or the overlay drifts out of alignment. */
export const COMPOSER_TEXT_CLASSES = 'w-full bg-transparent text-sm px-1 py-0.5';

/**
 * The textareas' `defaultValue`, beside their `value`. Given `value` alone, React 19 also sets the textarea's
 * `defaultValue` (its text child) to the words on every change: a write of the whole text and a DOM mutation per key,
 * and in Chrome that mutation ends the browser's undo step, so ⌘Z took back one character at a time. With a
 * `defaultValue` of its own React writes that instead, and an empty one changes nothing, so the text child stays
 * empty and the browser's undo groups a typing run again. The value is controlled as before. (React's dev build
 * warns once about a textarea with both props; the production build says nothing.)
 */
const KEEP_TEXT_CHILD_EMPTY = '';

/**
 * With `dir="auto"`, on the textarea and on its mirror alike: each line takes its own direction from its first
 * letter (a Hebrew or Arabic line from the right, an English line from the left), and both boxes lay the words out
 * the same way, so a token's highlight stays on its word. English text lays out as before. A class, not a style
 * attribute: the mirror's `style` is left to its visibility (hidden while the textarea draws the words) and the
 * gutter sync below.
 */
const LINE_DIRECTION = '[unicode-bidi:plaintext]';

/** Per-composer memo for the overlay gutter sync below. */
interface OverlayGutterState {
  /** The overlay the applied value belongs to (a remount invalidates it). */
  overlay: HTMLElement | null;
  /** Last `offsetWidth - clientWidth` seen on the textarea. */
  raw: number;
  /** Extra right padding currently written inline on the overlay, in px. */
  applied: number;
}

const cssPx = (value: string): number => {
  const n = parseFloat(value);
  return Number.isFinite(n) ? n : 0;
};

/**
 * Keep the mirror's text column exactly as wide as the textarea's (#1525).
 *
 * A layout-consuming vertical scrollbar (Windows/Linux classic scrollbars; the
 * app's `scrollbar-width: thin` makes them ~12px) narrows the textarea's
 * content box once the composer hits its max height — but the overlay is
 * `overflow: hidden` and keeps its full width, so from the first line that
 * wraps differently the painted glyphs drift away from the native caret, which
 * is the one thing the textarea itself still draws. `scrollbar-gutter: stable`
 * cannot fix this: it is ignored on an `overflow: hidden` box. Mirroring the
 * measured scrollbar width onto the overlay's right padding makes both boxes
 * wrap identically again (and stops the overlay painting under the scrollbar).
 *
 * Overlay scrollbars (macOS, iOS, any touch surface) consume no layout, so the
 * measured width is 0 — and then this writes NOTHING at all, leaving the
 * class-driven padding untouched exactly as before the fix.
 */
function syncOverlayGutter(
  el: HTMLTextAreaElement,
  overlay: HTMLElement,
  state: OverlayGutterState,
  raw: number,
): void {
  // Nothing measurable changed since the last sync — the common case.
  if (overlay === state.overlay && raw === state.raw) return;
  state.overlay = overlay;
  state.raw = raw;

  const clear = () => {
    if (state.applied === 0) return; // never wrote anything; leave the DOM alone
    overlay.style.removeProperty('padding-right');
    state.applied = 0;
  };

  const style = getComputedStyle(el);
  // `offsetWidth - clientWidth` is scrollbar + left/right borders. The borders
  // are shared with the overlay (both boxes are border-box), so only the
  // scrollbar part is the extra gutter the mirror is missing.
  const borders = cssPx(style.borderLeftWidth) + cssPx(style.borderRightWidth);
  const scrollbar = Math.max(0, raw - borders);
  if (scrollbar === 0) {
    clear();
    return;
  }
  // Base padding is read from the textarea (never the overlay, whose computed
  // value may already include a gutter we wrote), so the two can never drift
  // apart if COMPOSER_TEXT_CLASSES changes.
  const base = parseFloat(style.paddingRight);
  if (!Number.isFinite(base)) {
    clear(); // unmeasurable: fall back to the pre-fix behavior
    return;
  }
  overlay.style.paddingRight = `${base + scrollbar}px`;
  state.applied = scrollbar;
}

/**
 * The default chip look: the theme's primary at a wash, one shade stronger
 * than a skill reference's so the two token kinds in one overlay read as
 * siblings rather than the same thing. Deliberately no ring: every class here
 * is one the package already emitted, so a host build's CSS (and the portable
 * guide viewer's) is byte-identical to 0.43.2. A host that wants a pill adds
 * `box-shadow: 0 0 0 Npx <background>` through `tokenClassName` — paint, not
 * layout, per the metric rule above.
 */
const MENTION_CHIP_CLASSES = 'text-primary bg-primary/15 rounded-[3px]';

/**
 * One token's span in the highlight overlay.
 *
 * METRIC RULE, load-bearing for every token kind: a span may change COLOR,
 * BACKGROUND, BORDER-RADIUS, BOX-SHADOW and TEXT-DECORATION only. Anything
 * that moves a glyph — padding, margin, border width, font-weight,
 * letter-spacing, font-size — would shift the overlay's text off the
 * textarea's own layout and drift the caret away from the painted glyphs. A
 * pill's breathing room is faked with a paint-only `box-shadow` ring in the
 * chip's own background color.
 */
function renderTokenSpan(
  range: ComposerTokenRange,
  text: string,
  mentionTokenClassName?: string,
): React.ReactNode {
  if (range.kind === 'mention') {
    // `data-mention-token` / `data-mention-kind` are the host's styling hook;
    // `tokenClassName` is appended verbatim and is the host's to keep
    // metric-safe (see the rule above).
    return (
      <span
        key={`mention-${range.start}`}
        data-mention-token={range.person.id}
        data-mention-kind={range.person.kind}
        className={`${MENTION_CHIP_CLASSES}${
          mentionTokenClassName ? ` ${mentionTokenClassName}` : ''
        }`}
      >
        {text}
      </span>
    );
  }
  // Human-only tokens carry a quiet dotted underline as their inline marker
  // (text-decoration never affects glyph layout, so overlay alignment is
  // safe). The accessible explanation lives in HumanOnlySkillNotice below
  // the textarea — this overlay is aria-hidden.
  return (
    <span
      key={`skill-${range.start}`}
      data-skill-ref-token={range.skill.entry.name}
      data-skill-ref-human-only={range.skill.entry.humanOnly ? 'true' : undefined}
      className={`text-primary bg-primary/10 rounded-[3px] ${
        range.skill.entry.humanOnly
          ? 'underline decoration-dotted decoration-primary/60 underline-offset-2'
          : ''
      }`}
    >
      {text}
    </span>
  );
}

/** The mention half of the highlight layer. Null → no mention source at all. */
export interface ComposerMentionChips {
  /** The people whose `@Label` token still survives in the text. */
  readonly people: readonly MentionPerson[];
  /** Host class appended to each chip (see `MentionSource.tokenClassName`). */
  readonly tokenClassName?: string;
  /** `MentionSource.fullNames`: a name the words make longer is no chip. */
  fullNames?: ReadonlySet<string>;
}

/** A host's extra classes, appended after a space; nothing at all when absent (the default markup is unchanged). */
const extra = (className: string | undefined): string => (className ? ` ${className}` : '');

export interface ComposerTokenTextareaProps {
  value: string;
  onChange: (e: React.ChangeEvent<HTMLTextAreaElement>) => void;
  onKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  /** Caret observer (skill autocomplete). */
  onSelectCaret: () => void;
  placeholder: string;
  /** Mode-specific min/max height classes. */
  sizeClassName: string;
  textareaRef: (el: HTMLTextAreaElement | null) => void;
  /** Positioned skill-reference occurrences to highlight. */
  tokens: SkillReferenceToken[];
  /** Off → no skill-reference contribution to the highlight layer. */
  skillReferences: boolean;
  /**
   * The mention contribution, or null with no `mentionSource`. Present (even
   * with nobody tagged yet) it turns the overlay on, so the first pick paints
   * a chip without swapping the textarea for a different element.
   */
  mentionChips: ComposerMentionChips | null;
  /** ARIA relationship to the skill-reference listbox. */
  listboxId: string;
  listboxOpen: boolean;
  activeOptionId?: string;
  /**
   * Font, size and box classes shared by the textarea and its mirror; they
   * MUST be the same on both or the overlay drifts. Default:
   * `COMPOSER_TEXT_CLASSES` (the comment composer's).
   */
  textClassName?: string;
  /** Extra classes on the textarea only (a host's own hook). */
  inputClassName?: string;
  /** Extra classes on the mirror only (a host that keeps its metrics in its own class). */
  mirrorClassName?: string;
  /**
   * Further textarea attributes (`aria-label`, `aria-describedby`, `rows`, …).
   * An `aria-label` here replaces the default, the placeholder.
   */
  inputProps?: Omit<
    React.TextareaHTMLAttributes<HTMLTextAreaElement>,
    'value' | 'onChange' | 'onKeyDown' | 'onSelect' | 'onScroll' | 'className' | 'placeholder'
  >;
  /** Paint on the mirror that is not in the value. Same metric rule as the token spans: it must add no width. */
  mirrorPaint?: ComposerMirrorPaint;
}

export interface ComposerMirrorPaint {
  /** Drawn at this offset (past the end of a token it falls inside). */
  at?: number;
  node?: React.ReactNode;
  /** A range of plain text behind a mark. A token inside it keeps its own paint. */
  wash?: { start: number; end: number; className: string };
}

/**
 * The composer's textarea. With NEITHER token source active this is exactly
 * the pre-feature `<textarea>`; with either one on, its tokens are painted by
 * a mirrored, aria-hidden overlay rendered BEHIND a transparent-text textarea
 * (a textarea cannot style substrings). ONE overlay serves both sources: two
 * mirrored layers could never stay pixel-aligned with each other, and only
 * one of them could own the scroll sync. The overlay shares the exact
 * font/padding/wrapping metrics and mirrors scroll position, and token spans
 * obey the metric rule on `renderTokenSpan` (paint only, never layout), so
 * the glyphs the browser lays out in the textarea and the glyphs the overlay
 * paints coincide. During IME composition, and whenever there is nothing to
 * paint, the overlay hides and the textarea text becomes visible again
 * (`.pn-ref-composing`), keeping native composition rendering (underlines,
 * candidate highlights) intact.
 */
export const ComposerTokenTextarea: React.FC<ComposerTokenTextareaProps> = ({
  value,
  onChange,
  onKeyDown,
  onSelectCaret,
  placeholder,
  sizeClassName,
  textareaRef,
  tokens,
  skillReferences,
  mentionChips,
  listboxId,
  listboxOpen,
  activeOptionId,
  textClassName = COMPOSER_TEXT_CLASSES,
  inputClassName,
  mirrorClassName,
  inputProps,
  mirrorPaint,
}) => {
  const overlayRef = useRef<HTMLDivElement>(null);
  const [composing, setComposing] = useState(false);
  const gutterRef = useRef<OverlayGutterState>({ overlay: null, raw: 0, applied: 0 });

  const syncScroll = useCallback((el: HTMLTextAreaElement) => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    // Reads before writes so a sync costs at most one forced layout.
    const { scrollTop, scrollLeft } = el;
    const raw = el.offsetWidth - el.clientWidth;
    overlay.scrollTop = scrollTop;
    overlay.scrollLeft = scrollLeft;
    syncOverlayGutter(el, overlay, gutterRef.current, raw);
  }, []);

  const innerRef = useRef<HTMLTextAreaElement | null>(null);
  const attachRef = useCallback(
    (el: HTMLTextAreaElement | null) => {
      innerRef.current = el;
      // See `defaultValue=""` on the textareas below: React wrote the first words (a draft brought back) as the
      // textarea's text child when it made it. Dropped now, before the person types, rather than by React's first
      // update, which would make the first key its own undo step. The value is the person's and stays.
      if (el && el.defaultValue !== '') {
        const words = el.value;
        el.defaultValue = '';
        if (el.value !== words) el.value = words;
      }
      textareaRef(el);
    },
    [textareaRef],
  );

  // The overlay exists while EITHER source is active. `mentionChips` turns it
  // on for the whole life of a mention composer, not only once somebody is
  // tagged, so a pick never swaps the textarea element under the caret.
  const mentionPeople = mentionChips?.people;
  const mentionNames = mentionChips?.fullNames;
  const highlight = skillReferences || mentionChips !== null;

  // The one list of spans the overlay paints, from every active source.
  // Skill references are the earlier group, so they win a byte both claim.
  const ranges = useMemo(
    () =>
      mergeTokenRanges(value, [
        skillReferences ? skillTokenRanges(tokens) : [],
        mentionPeople ? mentionTokenRanges(value, mentionPeople, mentionNames) : [],
      ]),
    [value, tokens, skillReferences, mentionPeople, mentionNames],
  );
  // With nothing to paint, the textarea draws its own words (as during composition) and the mirror only lays out:
  // the words then sit exactly where the caret does, even where an engine lays a textarea out a little differently
  // from a div (iOS insets a textarea's text, so the two could wrap a line apart).
  const ownGlyphs = composing || (ranges.length === 0 && mirrorPaint === undefined);

  // Keep the mirror aligned when the value changes without a scroll event
  // (e.g. programmatic insertion moving the caret into a scrolled region).
  // Read in the next frame, before it paints, not in the key's own task: a
  // read of `scrollTop` right after React's write forces a layout of the
  // whole text on every key (and again for every key that lands before the
  // frame), where the frame lays it out once anyway. Animation frames run
  // before the frame's layout and paint, so the mirror is aligned in every
  // frame drawn, as before; scroll events and the ResizeObserver still sync
  // at once.
  const syncFrame = useRef<number | null>(null);
  useEffect(() => {
    if (typeof requestAnimationFrame === 'undefined') {
      if (innerRef.current) syncScroll(innerRef.current);
      return;
    }
    // One read a frame, however many keys land before it.
    if (syncFrame.current !== null) return;
    syncFrame.current = requestAnimationFrame(() => {
      syncFrame.current = null;
      if (innerRef.current) syncScroll(innerRef.current);
    });
  }, [value, syncScroll]);
  useEffect(
    () => () => {
      if (syncFrame.current !== null) cancelAnimationFrame(syncFrame.current);
      syncFrame.current = null;
    },
    [],
  );

  // `syncScroll` otherwise only runs on scroll and on value change, so a
  // window/panel resize that grows or drops the textarea's scrollbar without a
  // keystroke would leave the gutter stale until the next one.
  useEffect(() => {
    const el = innerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (innerRef.current) syncScroll(innerRef.current);
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [highlight, syncScroll]);

  if (!highlight) {
    return (
      <textarea
        data-pn-mobile-editable="true"
        // Absent any open menu these are all undefined, so the plain textarea
        // renders exactly the attributes it always did.
        aria-autocomplete={listboxOpen ? 'list' : undefined}
        aria-controls={listboxOpen ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        {...inputProps}
        ref={attachRef}
        value={value}
        defaultValue={KEEP_TEXT_CHILD_EMPTY}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onSelect={onSelectCaret}
        placeholder={placeholder}
        className={`${textClassName} placeholder:text-muted-foreground resize-none focus:outline-none ${LINE_DIRECTION} ${sizeClassName}${extra(inputClassName)}`}
        dir="auto"
        style={{ fieldSizing: 'content' } as React.CSSProperties}
      />
    );
  }

  const segments: React.ReactNode[] = [];
  let paintDrawn = false;
  /** One run of plain text, cut at the paint's offsets. With no paint, the plain string as ever. */
  const pushPlain = (start: number, end: number) => {
    if (!mirrorPaint) {
      segments.push(value.slice(start, end));
      return;
    }
    const { at, node, wash } = mirrorPaint;
    const cuts = [start, end, ...[at, wash?.start, wash?.end].filter((cut): cut is number => cut !== undefined && cut > start && cut < end)].sort((a, b) => a - b);
    for (let i = 0; i + 1 < cuts.length; i++) {
      const from = cuts[i]!;
      const to = cuts[i + 1]!;
      if (!paintDrawn && at !== undefined && from >= at) {
        paintDrawn = true;
        segments.push(<React.Fragment key="mirror-paint">{node}</React.Fragment>);
      }
      if (from === to) continue;
      const text = value.slice(from, to);
      segments.push(
        wash && from >= wash.start && to <= wash.end ? (
          <mark key={`mirror-wash-${from}`} className={wash.className}>
            {text}
          </mark>
        ) : (
          text
        ),
      );
    }
  };
  let pos = 0;
  for (const range of ranges) {
    if (range.start > pos) pushPlain(pos, range.start);
    segments.push(
      renderTokenSpan(range, value.slice(range.start, range.end), mentionChips?.tokenClassName),
    );
    pos = range.end;
  }
  pushPlain(pos, value.length);
  if (mirrorPaint?.at !== undefined && !paintDrawn) segments.push(<React.Fragment key="mirror-paint">{mirrorPaint.node}</React.Fragment>);

  return (
    <div className="relative">
      <div
        ref={overlayRef}
        aria-hidden="true"
        // Names the SKILL-reference layer, so a skill composer's overlay is
        // byte-identical to the one it rendered before mentions existed; a
        // mentions-only overlay is found by its mirror attribute below.
        data-skill-ref-overlay={skillReferences ? 'true' : undefined}
        data-pn-mobile-editable-mirror="true"
        className={`${textClassName} ${sizeClassName} pointer-events-none absolute inset-0 overflow-hidden whitespace-pre-wrap break-words ${LINE_DIRECTION}${extra(mirrorClassName)}`}
        // The same direction rules as the textarea's, so a highlight stays on its word in a Hebrew or Arabic line.
        dir="auto"
        style={ownGlyphs ? { visibility: 'hidden' } : undefined}
      >
        {segments}
        {'\n'}
      </div>
      <textarea
        data-pn-mobile-editable="true"
        aria-label={placeholder}
        {...inputProps}
        aria-autocomplete="list"
        aria-haspopup="listbox"
        aria-controls={listboxOpen ? listboxId : undefined}
        aria-owns={listboxOpen ? listboxId : undefined}
        aria-activedescendant={activeOptionId}
        ref={attachRef}
        value={value}
        defaultValue={KEEP_TEXT_CHILD_EMPTY}
        onChange={onChange}
        onKeyDown={onKeyDown}
        onSelect={onSelectCaret}
        onScroll={(e) => syncScroll(e.currentTarget)}
        onCompositionStart={() => setComposing(true)}
        onCompositionEnd={() => setComposing(false)}
        placeholder={placeholder}
        className={`${textClassName} placeholder:text-muted-foreground resize-none focus:outline-none relative pn-ref-input ${
          ownGlyphs ? 'pn-ref-composing' : ''
        } ${LINE_DIRECTION} ${sizeClassName}${extra(inputClassName)}`}
        dir="auto"
        style={{ fieldSizing: 'content' } as React.CSSProperties}
      />
    </div>
  );
};
