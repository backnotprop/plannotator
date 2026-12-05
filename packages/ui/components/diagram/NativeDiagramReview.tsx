import type { DiagramPart, DiagramSpec } from '@plannotator/diagrams';
import { Code2, Link2, Maximize, MessageCircle, MessageCircleQuestion, Paperclip } from 'lucide-react';
import { useCallback, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/utils';
import { Button } from '../ui/button';
import { REF_CARD_CLOSE_MS, REF_CARD_DELAY_MS } from '../RefHoverCard';
import { DOUBLE_TAP_MS } from '../imageZoom';
import { SparklesIcon } from '../SparklesIcon';
import { DiagramCanvas, type DiagramCanvasHandle } from './DiagramCanvas';
import { AskDrawer, CardActionButton, CloseButton, FloatingCard, SavedNote, RefActions, ReferenceDetails, TextEditor, type CardAction, type CardPlacer, type SubmitResult } from './NativeDiagramCard';
import { CAMERA_EASE_MS, prefersReducedMotion } from './diagramCamera';
import { useFrameChrome } from './useFrameChrome';
import {
  anchorOnPart, othersWords, partFace, partKey, placeCommentPins, reviewSvg, screenRect,
  type NativeDiagramAnchor, type NativeDiagramComment, type NativeDiagramDrawing, type NativeDiagramFileReference, type PinFrame,
} from './nativeDiagramDrawing';
import { nativeReviewSpec, readNativeDiagramPalette } from './nativeDiagramPalette';
import { onCommentDraftsReset } from '../../utils/commentDraftStore';
import { FRAME_FIT, frameHeight, pageRoom } from './nativeDiagramFrame';
import type { Viewport } from './useDiagramViewport';
import './nativeDiagramReview.css';

export type { NativeDiagramAnchor, NativeDiagramComment, NativeDiagramFileReference } from './nativeDiagramDrawing';

export interface NativeDiagramAskContext {
  title: string;
  description: string;
  question: string;
  assetId?: string;
  part?: DiagramPart;
}

/** The part a host's action is about, with the drawing it is in. */
export type NativeDiagramPartContext = Omit<NativeDiagramAskContext, 'question' | 'part'> & { part: DiagramPart };

/** A host's own action on a part, beside Comment (for example, a thread's Reply that quotes the part). */
export interface NativeDiagramPartAction {
  /** Its words: the button's text, or with `iconOnly` its tooltip and accessible name. */
  label: string;
  icon: ReactNode;
  iconOnly?: boolean;
  /** The action opens a surface over the drawing (a chat window): the card stays open. Absent: the card closes. */
  stays?: boolean;
  onPart: (context: NativeDiagramPartContext) => void;
}

/** Below this zoom a part's reference badge is a small dot. */
export const REF_DOT_SCALE = 0.6;

/** A part's reference badge (a dot when zoomed out) at its screen size at zoom `s`: the drawing's scale undone. */
function badgeTransform(part: Pick<DiagramPart, 'x' | 'y' | 'w'>, s: number, dot: boolean) {
  const [dx, dy] = dot ? [-7, -5] : [-6, s < .78 ? -12 : 5];
  return `translate(${part.x + part.w + dx / s} ${part.y + dy / s}) scale(${1 / s})`;
}

/** The transform that carries what was placed for view `from` to where view `to` shows it (a zoom about the origin, then
 * a pan): one write on a layer instead of one per element in it. */
function carry(from: Viewport, to: Viewport) {
  const k = to.scale / from.scale;
  return `translate(${to.x - from.x * k}px, ${to.y - from.y * k}px) scale(${k})`;
}

export interface NativeDiagramReviewProps {
  source: string;
  comments?: readonly NativeDiagramComment[];
  /** The host owns the writing surface (for example, a native phone composer). */
  onRequestComment?: (anchor: NativeDiagramAnchor) => void;
  /**
   * Opt-in, with `onRequestComment`: the part a click handed to the host was let go (a double click on a part with
   * nothing to show: its first click handed it over, its second, within the double-click time, zooms to it instead).
   * Only ever for a hand-off made by that first click: a draft of the part that was open before is never let go here.
   * The block reports it as `onHostDraft(null)`; what the host's composer does then is the host's (the Inbox's
   * document surface only forgets the draft: its composer stays open, with any words). Absent: a double click on such a
   * part does not zoom, and the part stays with the host.
   */
  onCancelRequest?: () => void;
  onCreateComment?: (anchor: NativeDiagramAnchor, text: string) => SubmitResult;
  onDeleteComment?: (id: string) => SubmitResult;
  onEditComment?: (id: string, text: string) => SubmitResult;
  onSelectComment?: (id: string | null) => void;
  selectedCommentId?: string | null;
  /** Share the current part between, for example, an inline drawing and its expanded view. */
  selectedPart?: NativeDiagramAnchor | null;
  onSelectPart?: (anchor: NativeDiagramAnchor | null) => void;
  onResolutionChange?: (resolution: ReadonlyMap<string, boolean>) => void;
  onAskAI?: (context: NativeDiagramAskContext) => SubmitResult;
  /** Where the host delivers a question and its reply. */
  askDestination?: 'side' | 'thread';
  /** Opt-in: the host's own actions on a part, in its card after Comment. Absent: none. */
  partActions?: readonly NativeDiagramPartAction[];
  /** Opt-in: an "Expand diagram" button at the end of the zoom strip. */
  onExpand?: () => void;
  /**
   * Opt-in: a poster. The drawing is one clean picture fitted to its column, with no controls, badges, parts or card
   * on it; the whole picture is one button, named "Expand diagram", that calls this (open it large). Absent: as before.
   */
  poster?: () => void;
  /**
   * Opt-in: a part's card is a small popover: its title on one line, its references as links, and its actions (the
   * host's, then Comment) as icons. A part with nothing to show gets the same card, never its editor at once.
   */
  compactCard?: boolean;
  onOpenFile?: (ref: NativeDiagramFileReference) => void;
  onOpenLatest?: () => void;
  inline?: boolean;
  /**
   * Opt-in: the frame hugs the drawing at its width (`nativeDiagramFrame`). `inline`: up to the host's CSS
   * max-height; `page`: up to the room left in its scroll area, so its bottom controls show. Absent: the host's height.
   */
  frame?: 'inline' | 'page';
  /**
   * Opt-in: who shows comments. `'frame'` (absent): a pin click or a `selectedCommentId` opens the comment's note,
   * with Edit, inside the frame, and Comment opens an editor there without `onRequestComment`. `'host'`: no note
   * and no comment editor ever opens in the frame. A pin press or a `selectedCommentId` selects the comment
   * (`onSelectComment(id)`), outlines its pin (`aria-pressed`), lights its part and pans to it; a part's Comment
   * goes to `onRequestComment` (absent: no Comment), and that part stays lit until `selectedPart` turns null.
   */
  notes?: 'frame' | 'host';
  /**
   * Opt-in: called, at most once an animation frame, after the comment pins move in the frame (pan, zoom, a fit,
   * the drawing laid out, the frame resized, a pin added or gone), so a host can line its cards up with them again.
   * Never called when absent.
   */
  onPinsMove?: () => void;
  className?: string;
}

interface Drawing {
  diagram: NativeDiagramDrawing;
  svg: SVGSVGElement;
  title: string;
  assetId?: string;
}
type Card = {
  anchor: NativeDiagramAnchor;
  mode: 'references' | 'write' | 'note';
  pinned: boolean;
  keyboard?: boolean;
  commentId?: string;
  referenceIndex?: number;
  /** A part with nothing to show opened straight to its comment editor: leaving the editor closes it. */
  direct?: boolean;
};
const NO_COMMENTS: readonly NativeDiagramComment[] = [];
const noop = () => {};
/** The camera's own ease (`easeOutCubic`), for the card's. */
const EASE_OUT_CUBIC = 'cubic-bezier(0.33, 1, 0.68, 1)';
const BUBBLE = 'M13 1.1C6.55 1.1 1.4 5.83 1.4 11.62c0 3.62 2.02 6.8 5.08 8.68l-0.85 3.5 4.28-2.02c1.01 0.25 2.05 0.38 3.09 0.38 6.45 0 11.6-4.73 11.6-10.54C24.6 5.83 19.45 1.1 13 1.1Z';

export function NativeDiagramReview(props: NativeDiagramReviewProps) {
  return <Loader key={props.source} {...props} />;
}

// Both the app and a reusable host may scope their palette to an ancestor.
// The active custom sheet can also be replaced while its theme name stays the same.
function observePalette(element: Element, refresh: () => void) {
  const doc = element.ownerDocument;
  const view = doc.defaultView;
  if (!view) return () => {};
  let frame: number | null = null;
  const schedule = () => {
    if (frame !== null) return;
    frame = view.requestAnimationFrame(() => { frame = null; refresh(); });
  };
  const observer = new MutationObserver(schedule);
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    observer.observe(ancestor, { attributes: true, attributeFilter: ['class', 'style', 'data-theme', 'data-color-mode'] });
  }
  observer.observe(doc.head, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['href', 'media', 'disabled'] });
  const onLoad = (event: Event) => { if (event.target instanceof HTMLLinkElement && event.target.relList.contains('stylesheet')) schedule(); };
  doc.head.addEventListener('load', onLoad, true);
  const media = view.matchMedia?.('(prefers-color-scheme: dark)');
  media?.addEventListener('change', schedule);
  return () => {
    observer.disconnect();
    doc.head.removeEventListener('load', onLoad, true);
    media?.removeEventListener('change', schedule);
    if (frame !== null) view.cancelAnimationFrame(frame);
  };
}

function Loader(props: NativeDiagramReviewProps) {
  const descriptionId = useId();
  const posterTitleId = useId();
  const host = useRef<HTMLElement>(null);
  const [drawing, setDrawing] = useState<Drawing | null>(null);
  // The drawing's picture as it is painted now (a theme change paints it again): what a poster shows.
  const [picture, setPicture] = useState<string | undefined>(undefined);
  const [error, setError] = useState('');
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    let spec: DiagramSpec;
    try {
      spec = JSON.parse(props.source);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return;
    }

    let generation = 0;
    let paletteKey: string | undefined;
    let activeUrl: string | undefined;
    let pendingUrl: string | undefined;
    function discardPending() {
      if (pendingUrl) URL.revokeObjectURL(pendingUrl);
      pendingUrl = undefined;
    }
    let root: SVGSVGElement | undefined;
    let shownSvg: string | undefined;
    const refresh = async () => {
      const palette = readNativeDiagramPalette(element);
      const key = JSON.stringify(palette);
      if (key === paletteKey) return;
      paletteKey = key;
      const request = ++generation;
      discardPending();
      try {
        const { renderDiagram } = await import('@plannotator/diagrams');
        if (request !== generation) return;
        // The renderer validates the original JSON, including any author overrides.
        const diagram = await renderDiagram(nativeReviewSpec(spec, palette) as DiagramSpec);
        if (request !== generation || diagram.svg === shownSvg) return;
        const next = URL.createObjectURL(new Blob([diagram.svg], { type: 'image/svg+xml' }));
        pendingUrl = next;
        if (root) {
          const image = new Image();
          if (typeof image.decode === 'function') {
            image.src = next;
            await image.decode();
            if (request !== generation) return;
          }
          // A palette only changes paint. Keep the camera, hit targets, focus and draft mounted.
          root.querySelector('image')!.setAttribute('href', next);
        } else {
          root = reviewSvg(diagram, next);
          setDrawing({ title: spec.title, assetId: spec.id, diagram, svg: root });
        }
        setPicture(next);
        if (activeUrl) URL.revokeObjectURL(activeUrl);
        activeUrl = next;
        pendingUrl = undefined;
        shownSvg = diagram.svg;
      } catch (e) {
        if (request !== generation) return;
        discardPending();
        // Leave a working image mounted. A subsequent theme notification may retry this palette.
        paletteKey = undefined;
        if (!root) setError(e instanceof Error ? e.message : String(e));
      }
    };
    const stop = observePalette(element, refresh);
    void refresh();
    return () => {
      generation++;
      stop();
      discardPending();
      if (activeUrl) URL.revokeObjectURL(activeUrl);
    };
  }, [props.source]);

  const [height, setHeight] = useState<number | undefined>(undefined);
  useLayoutEffect(() => {
    const element = host.current;
    const frame = props.frame;
    if (!frame || !drawing || !element || props.poster) return;
    const content = { width: drawing.diagram.width, height: drawing.diagram.height };
    const measure = () => {
      if (!element.clientWidth) return;
      const next = frameHeight(element.clientWidth, content, frame === 'page' ? pageRoom(element).room : Infinity);
      setHeight(prev => prev === next ? prev : next);
    };
    measure();
    const view = element.ownerDocument.defaultView;
    view?.addEventListener('resize', measure);
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    const watch = frame === 'page' ? pageRoom(element).watch : null;
    if (watch) observer?.observe(watch);
    return () => { observer?.disconnect(); view?.removeEventListener('resize', measure); };
  }, [drawing, props.frame, props.poster]);

  const parts = useMemo(() => new Map(drawing?.diagram.parts.map(p => [partKey(p), p])), [drawing]);
  const resolution = useMemo(() => new Map((props.comments ?? NO_COMMENTS).map(c => [c.id, parts.has(partKey(c.anchor))])), [parts, props.comments]);
  const reported = useRef<ReadonlyMap<string, boolean> | null>(null);
  useEffect(() => {
    // Wait for a verdict on this revision. Invalid source leaves all its saved comments unresolved.
    if (!drawing && !error) return;
    const last = reported.current;
    if (last?.size === resolution.size && [...resolution].every(([id, ok]) => last.get(id) === ok)) return;
    reported.current = resolution;
    props.onResolutionChange?.(resolution);
  }, [drawing, error, resolution, props.onResolutionChange]);

  return <section ref={host} className={cn('ndr annotation-exclude', props.inline && 'ndr-inline', props.poster && 'ndr-poster-frame', props.className)}
    style={props.frame && !props.poster && height !== undefined ? { height } : undefined} aria-label={drawing?.title ?? 'Diagram'} aria-describedby={drawing ? descriptionId : undefined}>
    {drawing && <span className="sr-only" id={descriptionId}>{drawing.diagram.description}</span>}
    {/* A poster: the whole drawing as one clean picture, one button that opens it large, where it is worked with. */}
    {/* Several posters in a thread share the name; each is described by its drawing's own title. */}
    {drawing && props.poster ? <>
      <span className="sr-only" id={posterTitleId}>{drawing.title}</span>
      <button type="button" className="ndr-poster" data-diagram-expand="" aria-label="Expand diagram" aria-describedby={posterTitleId} title="Expand diagram"
        onClick={props.poster}>{picture && <img src={picture} alt="" draggable={false} width={drawing.diagram.width} height={drawing.diagram.height} />}</button>
    </>
    : drawing ? <ReviewSurface {...props} drawing={drawing} parts={parts} /> : error
      ? <div className="ndr-status" role="alert"><strong>Couldn’t draw the diagram</strong><p>{error}</p></div>
      : <div className="ndr-status" role="status">Drawing diagram…</div>}
  </section>;
}

/** Runs `run` after every render of where it stands, before paint. Draws nothing. */
function AfterRender({ run }: { run: () => void }) {
  useLayoutEffect(() => { run(); });
  return null;
}

/** Asks for the host's call (`schedule`: once an animation frame at most) when the pins stand somewhere new (`where`
 * changed) at a render. Draws nothing. */
function PinsMoved({ where, schedule }: { where: string; schedule: () => void }) {
  const last = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (where === last.current) return;
    last.current = where;
    schedule();
  });
  // Mounted again (StrictMode): the call is still owed.
  useLayoutEffect(() => () => { last.current = null; }, []);
  return null;
}

function ReviewSurface({ drawing, parts, comments = NO_COMMENTS, onRequestComment, onCancelRequest, onCreateComment, onEditComment, onDeleteComment, onSelectComment, selectedCommentId,
  selectedPart, onSelectPart, onAskAI, askDestination = 'side', partActions, onExpand, compactCard, onOpenFile, onOpenLatest, inline, frame, notes = 'frame', onPinsMove }: NativeDiagramReviewProps & { drawing: Drawing; parts: ReadonlyMap<string, DiagramPart> }) {
  const { diagram, svg, title, assetId } = drawing;
  const container = useRef<HTMLDivElement>(null);
  const chrome = useFrameChrome();
  // A part handed straight to the host's composer: its echo in `selectedPart` opens no card.
  const handedOff = useRef<string | null>(null);
  // A click that handed a part to the host anew (no draft of it was open before): which part, and when. Only a double
  // click begun by that very click may let the draft go (`onCancelRequest`).
  const freshHandOff = useRef<{ key: string; at: number } | null>(null);
  const canvas = useRef<DiagramCanvasHandle | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [asking, setAsking] = useState(false);
  const [notice, setNotice] = useState('');
  const drafts = useRef(new Map<string, string>());
  // `resetCommentDrafts()` (a host's change of person): the editors' unsent words go, and an open editor starts over.
  const [draftEra, setDraftEra] = useState(0);
  useEffect(() => onCommentDraftsReset(() => {
    drafts.current.clear();
    setDraftEra((n) => n + 1);
  }), []);
  const focusSaved = useRef<{ id?: string; previous: Set<string>; anchor: NativeDiagramAnchor; text: string } | null>(null);
  useLayoutEffect(() => {
    const saved = focusSaved.current;
    if (!saved || card || asking) return;
    const index = comments.findIndex(comment => saved.id ? comment.id === saved.id :
      !saved.previous.has(comment.id) && partKey(comment.anchor) === partKey(saved.anchor) && comment.text.trim() === saved.text);
    const pin = container.current?.querySelector<HTMLButtonElement>(`[data-native-pin="${index}"]`);
    if (pin) { pin.focus({ preventScroll: true }); focusSaved.current = null; }
  }, [comments, card, asking]);
  // The frame's size, so every pin is drawn wholly inside it.
  const [frameSize, setFrameSize] = useState<PinFrame | undefined>(undefined);
  // Whether an open note has moved the drawing up to show its part (cleared when the note closes).
  const [notePanned, setNotePanned] = useState(false);
  useLayoutEffect(() => {
    const element = container.current;
    if (!element) return;
    const measure = () => setFrameSize(prev => prev?.width === element.clientWidth && prev.height === element.clientHeight ? prev :
      element.clientWidth > 0 && element.clientHeight > 0 ? { width: element.clientWidth, height: element.clientHeight } : undefined);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    return () => observer?.disconnect();
  }, []);
  const openTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const closeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stopTimers = useCallback(() => { clearTimeout(openTimer.current); clearTimeout(closeTimer.current); }, []);
  useEffect(() => stopTimers, [stopTimers]);

  const activePart = card ? parts.get(partKey(card.anchor)) : null;
  const selectedComment = card?.commentId ? comments.find(c => c.id === card.commentId) : undefined;
  // Where the open editor's and the question's unsent words are kept (`drafts`).
  const commentKey = JSON.stringify(['comment', activePart?.kind, activePart?.id, selectedComment?.id]);
  const askKey = JSON.stringify(['ask', activePart?.kind, activePart?.id]);
  // Host-owned notes: the part a new comment is being written on in the host's box, lit until the host drops the
  // draft (`selectedPart` goes null: the block's `HostDraft.cancel`, or its add landing).
  const [drafting, setDrafting] = useState<NativeDiagramAnchor | null>(null);
  const litPart = activePart ?? (drafting ? parts.get(partKey(drafting)) : undefined);
  function reveal(anchor: NativeDiagramAnchor) {
    const current = canvas.current;
    const part = parts.get(partKey(anchor));
    if (current && part) current.panIntoView(screenRect(part, current.viewport));
  }
  // Host echoes must keep an editor or pinned card the user already has open.
  const externalPartKey = selectedPart && JSON.stringify(selectedPart);
  useEffect(() => {
    if (selectedPart === undefined) return;
    if (!selectedPart) setDrafting(null);
    if (!selectedPart || !parts.has(partKey(selectedPart))) { handedOff.current = null; setCard(null); return; }
    if (handedOff.current === partKey(selectedPart)) return;
    handedOff.current = null;
    reveal(selectedPart);
    setCard(prev => prev && partKey(prev.anchor) === partKey(selectedPart) ? prev :
      { anchor: selectedPart, mode: 'references', pinned: true });
  }, [externalPartKey, parts]);
  const fromRail = comments.find(c => c.id === selectedCommentId);
  useEffect(() => {
    if (!fromRail || !parts.has(partKey(fromRail.anchor))) return;
    reveal(fromRail.anchor);
    setCard(prev => prev?.commentId === fromRail.id ? prev : { anchor: fromRail.anchor, mode: 'note', pinned: true, commentId: fromRail.id });
  }, [selectedCommentId, fromRail?.id, parts]);
  // With host-owned notes the host's selection is the only one: when it moves off this drawing's comments, the pin lets go.
  useEffect(() => {
    if (notes !== 'host' || selectedCommentId === undefined || fromRail) return;
    setCard(prev => prev?.mode === 'note' ? null : prev);
  }, [notes, selectedCommentId, fromRail?.id]);
  useEffect(() => {
    if (card?.commentId && !selectedComment) setCard(null);
  }, [card?.commentId, selectedComment]);

  useEffect(() => {
    const index = litPart ? diagram.parts.indexOf(litPart) : -1;
    if (index < 0) return;
    const el = svg.querySelector(`[data-native-hit="${index}"]`);
    el?.setAttribute('data-selected', card?.pinned || !card ? 'pinned' : 'preview');
    return () => el?.removeAttribute('data-selected');
  }, [litPart, card?.pinned, diagram, svg]);

  function close(restoreFocus = true) {
    stopTimers();
    if (restoreFocus && card) {
      const i = diagram.parts.findIndex(p => partKey(p) === partKey(card.anchor));
      const j = comments.findIndex(c => c.id === card.commentId);
      const selector = j >= 0 ? `[data-native-pin="${j}"]` : `[data-native-focus="${i}"]`;
      container.current?.querySelector<HTMLButtonElement>(selector)?.focus({ preventScroll: true });
    }
    setCard(null);
    setAsking(false);
    onSelectPart?.(null);
    onSelectComment?.(null);
  }
  // Who writes a new comment here: the host's composer, the frame's own editor, or nobody.
  const writer = notes === 'host' ? (onRequestComment ? 'host' : null) : onRequestComment ? 'host' : onCreateComment ? 'frame' : null;
  function show(anchor: NativeDiagramAnchor, keyboard = false) {
    stopTimers();
    if (card?.pinned && !asking && (card.mode === 'references' || card.direct) && partKey(card.anchor) === partKey(anchor)) { close(keyboard); return; }
    setAsking(false);
    const part = parts.get(partKey(anchor));
    // A part with no references and no summary has nothing to show but its title: a click starts its comment. Not
    // under a finger: the editor would raise a phone's keyboard on a tap meant to look, so the card shows as before.
    // The frame's own editor keeps the card's other actions as icons; a host's composer cannot, so where the card
    // offers more than Comment (Ask AI, a host's actions) it still opens there.
    const more = !!onAskAI || !!partActions?.length;
    // A compact card is already small, with Comment one press away: it opens for every part.
    if (part && !part.refs.length && !part.summary && writer && !compactCard && !chrome.finger() && (writer === 'frame' || !more)) {
      onSelectComment?.(null);
      if (writer === 'host') {
        const key = partKey(anchor);
        const open = handedOff.current === key || (!!drafting && partKey(drafting) === key);
        freshHandOff.current = open ? null : { key, at: Date.now() };
        handedOff.current = key;
        setCard(null);
        onSelectPart?.(anchor);
        onRequestComment!(anchor);
        if (notes === 'host') setDrafting(anchor);
        return;
      }
      setCard({ anchor, mode: 'write', pinned: true, keyboard, direct: true });
      onSelectPart?.(anchor);
      return;
    }
    setCard({ anchor, mode: 'references', pinned: true, keyboard });
    onSelectComment?.(null);
    onSelectPart?.(anchor);
  }
  // Whether an open editor holds words: a comment's or a question's unsent words, or an edit of a saved comment (which
  // holds its words from the start).
  function holdsWords() {
    const written = (key: string) => !!drafts.current.get(key)?.trim();
    return (card?.mode === 'write' && (!!card.commentId || written(commentKey))) || (asking && written(askKey));
  }
  // What was open when the last click on the drawing landed, if it was an editor holding words, and when: a double
  // click begun by that click puts it back.
  const heldBeforeClick = useRef<{ card: Card | null; asking: boolean; at: number } | null>(null);
  function leaveCommentEditor() {
    if (!card) return;
    if (card.direct && !card.commentId) { close(); return; }
    setCard({ ...card, mode: card.commentId ? 'note' : 'references', pinned: true, keyboard: true });
  }
  function partContext(part: DiagramPart) {
    return { title, assetId, description: diagram.description, part };
  }
  /** The card's host actions, run on its part; the card closes after (the action takes the person elsewhere) unless it `stays`. */
  function cardActions(part: DiagramPart): CardAction[] {
    return (partActions ?? []).map(action => ({ label: action.label, icon: action.icon, iconOnly: action.iconOnly,
      run: () => { action.onPart(partContext(part)); if (!action.stays) close(false); } }));
  }
  function startComment() {
    if (!card) return;
    if (onRequestComment) {
      onRequestComment(card.anchor);
      if (notes === 'host') setDrafting(card.anchor);
      setCard(null);
    } else if (notes !== 'host') {
      setCard({ ...card, mode: 'write' });
    }
  }
  function pin() {
    if (!card || card.pinned) return;
    setCard({ ...card, pinned: true });
    onSelectPart?.(card.anchor);
  }
  function schedulePreview(part: DiagramPart | undefined, anchor: NativeDiagramAnchor | undefined) {
    stopTimers();
    if (!part?.refs.length || !anchor || card?.pinned || asking) return;
    openTimer.current = setTimeout(() => setCard({ anchor, mode: 'references', pinned: false }), REF_CARD_DELAY_MS);
  }
  function leavePreview() {
    stopTimers();
    closeTimer.current = setTimeout(() => setCard(prev => prev?.pinned ? prev : null), REF_CARD_CLOSE_MS);
  }
  function showComment(comment: NativeDiagramComment) {
    stopTimers();
    if (card?.commentId === comment.id && !asking) { close(); return; }
    setAsking(false);
    setCard({ anchor: comment.anchor, mode: 'note', pinned: true, commentId: comment.id, keyboard: true });
    onSelectPart?.(comment.anchor);
    onSelectComment?.(comment.id);
  }
  function ask() { stopTimers(); pin(); setAsking(true); }
  function endAsk() {
    setAsking(false);
    if (!card) container.current?.querySelector<HTMLButtonElement>('[data-native-ask]')?.focus({ preventScroll: true });
    else setCard({ ...card, keyboard: true });
  }

  function pointerAnchor(part: DiagramPart, hit: Element, point?: { clientX: number; clientY: number }) {
    const imageRect = svg.getBoundingClientRect();
    if (!imageRect.width) return anchorOnPart(part, point, hit.getBoundingClientRect());
    const scale = imageRect.width / diagram.width;
    return anchorOnPart(part, point, new DOMRect(imageRect.x + part.x * scale, imageRect.y + part.y * scale, part.w * scale, part.h * scale));
  }

  // A moving camera renders nothing here (`liveOverlay`): this moves the parts' keyboard targets (one transform on their
  // layer), the reference badges, the pins, and an open card with its part or pin, straight in the DOM, touching only
  // those elements; the next render (at rest) puts them where React would. `rendered`: the view of the last render.
  // `cardAt`: what the card was placed beside at the last render, and where that was.
  // A part's card is placed by its own rule (`placeCard`, the one it has at rest, keeping its side); `cardLive`: where the
  // moving camera last put it, so the render at rest can ease it from there if its place at rest is elsewhere.
  const rendered = useRef<Viewport | null>(null);
  const badgeScale = useRef(0);
  const cardAt = useRef<{ pinId?: string; part?: DiagramPart; x: number; y: number } | null>(null);
  const placeCard = useRef<CardPlacer | null>(null);
  const cardLive = useRef<{ box: HTMLElement; left: number; top: number } | null>(null);
  // `onPinsMove`, at most once a frame, whether the pins moved with the camera or at a render.
  const pinsFrame = useRef(0);
  const pinsMove = useRef(onPinsMove);
  pinsMove.current = onPinsMove;
  const schedulePinsMove = useCallback(() => {
    if (!pinsMove.current || pinsFrame.current) return;
    pinsFrame.current = requestAnimationFrame(() => { pinsFrame.current = 0; pinsMove.current?.(); });
  }, []);
  const follow = useRef<(view: Viewport) => void>(noop);
  follow.current = view => {
    const root = container.current;
    if (!root) return;
    // Reads first, then writes: no layout forced between them.
    const box = root.querySelector<HTMLElement>('.ndr-card');
    const room = box && { width: root.clientWidth, height: root.clientHeight, w: box.offsetWidth, h: box.offsetHeight };
    // The keyboard targets are invisible but for a focus ring: they follow only while one of them has the focus.
    const targets = root.querySelector<HTMLElement>('.ndr-targets');
    if (targets && rendered.current && targets.contains(root.ownerDocument.activeElement)) targets.style.transform = carry(rendered.current, view);
    // Only a zoom changes a badge (a pan carries it inside the drawing); an svg attribute written restyles it.
    if (view.scale !== badgeScale.current) {
      badgeScale.current = view.scale;
      for (const badge of svg.querySelectorAll('[data-native-ref-badge]')) {
        const part = diagram.parts[Number(badge.getAttribute('data-native-hit'))];
        if (part) badge.setAttribute('transform', badgeTransform(part, view.scale, badge.hasAttribute('data-native-ref-dot')));
      }
    }
    const pins = placeCommentPins(comments, parts, view, frameSize);
    for (const button of root.querySelectorAll<HTMLElement>('[data-native-pin]')) {
      const pin = pins.find(p => p.comment.id === button.dataset.nativeComment);
      if (pin) { button.style.left = `${pin.x}px`; button.style.top = `${pin.y}px`; }
    }
    const at = cardAt.current;
    // A narrow frame's card is a sheet at its foot (the stylesheet), which never moves with the drawing.
    if (box && room && at && (room.width > 640 || box.hasAttribute('data-positioned-note'))) {
      const left = parseFloat(box.style.left) || 0, top = parseFloat(box.style.top) || 0, gap = 8;
      if (at.pinId) {
        // A note on a pin moves with its pin.
        const pin = pins.find(p => p.comment.id === at.pinId);
        const along = (start: number, by: number, size: number, max: number) => Math.max(gap, Math.min(max - size - gap, start + by)) - start;
        if (pin) box.style.translate = `${along(left, pin.x - at.x, room.w, room.width)}px ${along(top, pin.y - at.y, room.h, room.height)}px`;
      } else if (at.part && placeCard.current) {
        // A part's card stands beside its part as it does at rest, on the side it had when the camera began to move.
        const spot = placeCard.current(screenRect(at.part, view));
        box.style.translate = `${spot.left - left}px ${spot.top - top}px`;
        cardLive.current = { box, ...spot };
      }
    }
    if (pins.length) schedulePinsMove();
  };
  useEffect(() => canvas.current?.subscribe?.(view => follow.current(view)), []);
  useEffect(() => () => { cancelAnimationFrame(pinsFrame.current); pinsFrame.current = 0; }, []);

  function renderOverlay(handle: DiagramCanvasHandle) {
    canvas.current = handle;
    const { viewport, hostRef } = handle;
    const pins = placeCommentPins(comments, parts, viewport, frameSize);
    const selectedPin = pins.find(p => p.comment.id === card?.commentId);
    const anchorRect = selectedPin ? { left: selectedPin.x - 13, top: selectedPin.y - 13, width: 26, height: 26 } :
      activePart ? screenRect(activePart, viewport) : null;
    rendered.current = viewport;
    badgeScale.current = viewport.scale;
    cardAt.current =selectedPin ? { pinId: selectedPin.comment.id, x: selectedPin.x, y: selectedPin.y }
      : activePart && anchorRect ? { part: activePart, x: anchorRect.left + anchorRect.width / 2, y: anchorRect.top + anchorRect.height / 2 } : null;
    // In a frame that hugs the drawing, a drawing taller than the frame fades out at an edge it continues past.
    const drawingTop = viewport.y, drawingBottom = viewport.y + diagram.height * viewport.scale;
    // Not while a note has moved the drawing up to show its part: the fade would lie over that part's title.
    const moreAbove = !!frame && !!frameSize && drawingTop < -1 && !notePanned;
    const moreBelow = !!frame && !!frameSize && drawingBottom > frameSize.height + 1;
    return <>
      <div className="ndr-targets" role="group" aria-label="Parts of the diagram">
        {diagram.parts.map((part, i) => {
          const references = part.refs.length ? `${part.refs.length} reference${part.refs.length === 1 ? '' : 's'}` : '';
          const label = `${part.kind} ${part.title}${references && `, ${references}`}`;
          const s = viewport.scale;
          return <div key={partKey(part)}>
            <button type="button" data-native-focus={i} className="ndr-key-hit" style={screenRect(part, viewport)} aria-label={label}
              aria-haspopup="dialog" aria-expanded={part === activePart}
              onClick={() => show(anchorOnPart(part), true)}
              onFocus={e => {
                if (e.currentTarget.matches(':focus-visible')) {
                  handle.panIntoView(screenRect(part, handle.viewport));
                  schedulePreview(part, anchorOnPart(part));
                }
              }}
              onBlur={() => { if (!card?.pinned) leavePreview(); }}
              onKeyDown={e => {
                if (e.key === 'Escape' && card) { e.preventDefault(); e.stopPropagation(); close(); }
                if (e.key === 'Tab' && !e.shiftKey && part === activePart && !card?.pinned) {
                  const dialog = container.current?.querySelector<HTMLElement>('.ndr-card');
                  if (dialog) { e.preventDefault(); pin(); dialog.focus(); }
                }
              }} />
            {part.refs.length > 0 && createPortal(s < REF_DOT_SCALE
              // Zoomed out, the badge is a dot at the part's corner; its count is in the part's name and on hover.
              ? <g data-native-hit={i} data-native-ref-badge="" data-native-ref-dot="" aria-hidden="true"
                transform={badgeTransform(part, s, true)}>
                <title>{references}</title>
                <circle r={3} />
              </g>
              : <g data-native-hit={i} data-native-ref-badge="" aria-hidden="true"
                transform={badgeTransform(part, s, false)}>
                <rect x={-22 - String(part.refs.length).length * 6} width={22 + String(part.refs.length).length * 6} height={18} rx={9} />
                <Paperclip size={11} x={-18 - String(part.refs.length).length * 6} y={3.5} />
                <text x={-5} y={12.5} textAnchor="end">{part.refs.length}</text>
              </g>, svg)}
          </div>;
        })}
      </div>
      {pins.map(({ comment, part, x, y, index }) => <button type="button" key={comment.id} data-native-pin={index} data-native-comment={comment.id}
        className="ndr-bubble" style={{ left: x, top: y }} aria-label={`Comment ${comment.number ?? index + 1} on ${part.title}`}
        // A host-owned note opens nothing here: the pin says it is the selected comment instead.
        aria-expanded={notes === 'host' ? undefined : card?.commentId === comment.id}
        aria-pressed={notes === 'host' ? card?.commentId === comment.id : undefined} onClick={() => showComment(comment)}>
        <svg viewBox="0 0 26 25" aria-hidden="true"><path d={BUBBLE} /></svg><span>{comment.number ?? index + 1}</span>
      </button>)}
      {moreAbove && <div className="ndr-more" data-native-more="above" aria-hidden="true" />}
      {moreBelow && <div className="ndr-more" data-native-more="below" aria-hidden="true" />}
      {onOpenLatest && <Button type="button" data-native-latest="" data-diagram-control="" className="absolute z-10 top-3 left-3 rounded-full" size="xs" variant="secondary" onClick={onOpenLatest}>Open latest</Button>}
      {onAskAI && !asking && <Button data-native-ask="" className="ndr-ask-button" variant="outline" onClick={ask}><MessageCircleQuestion />Ask AI</Button>}
      {card && activePart && anchorRect && !asking && !(notes === 'host' && (card.commentId || card.mode === 'write')) && <FloatingCard key={partKey(activePart) + (card.commentId ?? '')}
        pinBounds={selectedPin ? pins.map(p => ({ left: p.x - 16, top: p.y - 16, width: 32, height: 32 })) : undefined}
        part={selectedPin ? partFace(activePart, viewport) : undefined} others={selectedPin ? othersWords(activePart, parts, viewport) : undefined}
        onPan={handle.nudgeBy && (dy => {
          const undo = handle.nudgeBy!(0, dy);
          setNotePanned(true);
          return () => { setNotePanned(false); return undo(); };
        })}
        anchor={anchorRect} placer={placeCard} host={hostRef.current} mode={card.mode} heading={card.mode === 'references' ? activePart.title : `Comment on ${activePart.title}`}
        pinned={card.pinned} compact={compactCard && card.mode === 'references'} keyboardOpen={!!card.keyboard} onClose={card.mode === 'write' ? leaveCommentEditor : () => close()} onEnter={stopTimers} onLeave={leavePreview}>
        {card.mode === 'write' ? <>
          {/* Opened straight from the part, the editor names it as its card would have. */}
          {(card.direct || compactCard) && !card.commentId && <div className="ndr-card-head">
            <strong>{activePart.title}</strong>
            {activePart.from && activePart.to && <div className="ndr-ends">{activePart.from} → {activePart.to}</div>}
          </div>}
          <TextEditor key={`${card.commentId ?? 'new'}:${draftEra}`} initial={drafts.current.get(commentKey) ?? selectedComment?.text ?? ''}
          // Opened straight from the part: its other actions stay one press away, as icons in the editor's row.
          lead={card.direct && !card.commentId ? <>
            {cardActions(activePart).map(action => <CardActionButton key={action.label} action={{ ...action, iconOnly: true }} />)}
            {onAskAI && <CardActionButton action={{ label: 'Ask AI', icon: <SparklesIcon />, iconOnly: true, run: ask }} />}
          </> : undefined}
          onChange={value => drafts.current.set(commentKey, value)}
          label={`Comment on ${activePart.title}`} original={selectedComment?.text}
          onSubmit={text => selectedComment ? onEditComment!(selectedComment.id, text) : onCreateComment!(card.anchor, text)}
          onCancel={() => { drafts.current.delete(commentKey); leaveCommentEditor(); }}
          onDone={text => {
            focusSaved.current = { id: selectedComment?.id, previous: new Set(comments.map(c => c.id)), anchor: card.anchor, text };
            drafts.current.delete(commentKey); setNotice(`Comment saved on ${activePart.title}`); close(false);
          }} /></> :
        card.mode === 'note' && selectedComment ? <SavedNote number={selectedComment.number ?? comments.indexOf(selectedComment) + 1} text={selectedComment.text}
          onEdit={onEditComment && (() => setCard({ ...card, mode: 'write' }))}
          onDelete={onDeleteComment && (() => onDeleteComment(selectedComment.id))}
          onDeleted={() => {
            drafts.current.delete(commentKey);
            setNotice(`Comment deleted from ${activePart.title}`);
            setCard({ anchor: card.anchor, mode: 'references', pinned: true, keyboard: true });
            onSelectComment?.(null);
          }} onClose={() => close()} /> : compactCard ? <div className="ndr-compact">
          {/* A small popover: the part's title, its references as links, its actions as icons (named by their words). */}
          <div className="ndr-compact-row">
            <strong className="ndr-compact-title" title={activePart.title}>{activePart.title}</strong>
            {card.pinned && <div className="ndr-compact-actions">
              {cardActions(activePart).map(action => <CardActionButton key={action.label} action={{ ...action, iconOnly: true }} />)}
              {writer && <CardActionButton action={{ label: 'Comment', icon: <MessageCircle />, iconOnly: true, run: startComment }} />}
              {onAskAI && <CardActionButton action={{ label: 'Ask AI', icon: <SparklesIcon />, iconOnly: true, run: ask }} />}
            </div>}
          </div>
          {activePart.refs.length > 0 && <ul className="ndr-compact-refs" aria-label="References">{activePart.refs.map((ref, i) => <li key={i}>
            {ref.kind === 'link' || ref.url
              ? <a className="ndr-link" href={ref.url} target="_blank" rel="noopener noreferrer" title={ref.kind === 'file' ? ref.path : ref.url}>
                {ref.kind === 'file' ? <Code2 aria-hidden="true" /> : <Link2 aria-hidden="true" />}<span>{ref.title}</span></a>
              : onOpenFile
                ? <button type="button" className="ndr-link" title={ref.path} onClick={() => onOpenFile(ref)}><Code2 aria-hidden="true" /><span>{ref.title}</span></button>
                : <span className="ndr-link" title={ref.path}><Code2 aria-hidden="true" /><span>{ref.title}</span></span>}
          </li>)}</ul>}
        </div> : <>
          <div className="ndr-card-head">
            <strong>{activePart.title}</strong>
            {activePart.summary && <p className="ndr-summary">{activePart.summary}</p>}
            {activePart.from && activePart.to && <div className="ndr-ends">{activePart.from} → {activePart.to}</div>}
          </div>
          <ReferenceDetails part={activePart} onOpenFile={onOpenFile} pin={pin} index={card.referenceIndex ?? 0}
            setIndex={index => setCard(prev => prev && { ...prev, referenceIndex: index })} />
          {card.pinned && <>
            <CloseButton label="Close references" onClick={() => close()} />
            {/* Host-owned notes: Comment only hands the part to the host's box, never opens one here. */}
            <RefActions onComment={writer ? startComment : undefined} actions={cardActions(activePart)} onAsk={onAskAI ? ask : undefined} />
          </>}
        </>}
      </FloatingCard>}
      {asking && onAskAI && <AskDrawer title={title} part={activePart ?? undefined} onClose={endAsk}>
        <TextEditor key={draftEra} ask={askDestination} initial={drafts.current.get(askKey) ?? ''} label="Question about the diagram" onCancel={endAsk}
          onChange={value => drafts.current.set(askKey, value)} onDone={() => { drafts.current.delete(askKey); endAsk(); }}
          onSubmit={question => onAskAI({ question, title, assetId, description: diagram.description, part: activePart ?? undefined })} />
      </AskDrawer>}
      <span className="sr-only" role="status">{notice}</span>
      {/* Each render of the overlay places the targets and the card itself: what the moving camera added comes off. */}
      <AfterRender run={() => {
        const box = container.current?.querySelector<HTMLElement>('.ndr-card');
        box?.style.removeProperty('translate');
        container.current?.querySelector<HTMLElement>('.ndr-targets')?.style.removeProperty('transform');
        // A part's card whose place at rest differs from where the moving camera left it (its side changed: there was
        // no room left there) eases over, never jumps; at once under reduced motion.
        const live = cardLive.current;
        cardLive.current = null;
        if (!box || live?.box !== box || typeof box.animate !== 'function' || prefersReducedMotion(box.ownerDocument.defaultView)) return;
        const dx = live.left - (parseFloat(box.style.left) || 0), dy = live.top - (parseFloat(box.style.top) || 0);
        if (Math.hypot(dx, dy) < 1) return;
        // Added to what a camera moving again writes, so the card stays with its part while it eases.
        box.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }], { duration: CAMERA_EASE_MS, easing: EASE_OUT_CUBIC, composite: 'add' });
      }} />
      {onPinsMove && <PinsMoved schedule={schedulePinsMove}
        where={JSON.stringify([frameSize?.width, frameSize?.height, pins.map(p => [p.comment.id, p.x.toFixed(1), p.y.toFixed(1)])])} />}
    </>;
  }

  return <div ref={container} className="ndr-surface" data-chrome={chrome.shown ? 'shown' : 'rest'} {...chrome.handlers}
    onPointerOver={e => {
      if (e.pointerType === 'touch' || e.buttons) return;
      const hit = e.target instanceof Element && e.target.closest('[data-native-hit]');
      if (!hit) return;
      const part = diagram.parts[Number(hit.getAttribute('data-native-hit'))];
      schedulePreview(part, part && pointerAnchor(part, hit, e));
    }}
    onPointerOut={e => { if (e.target instanceof Element && e.target.closest('[data-native-hit]')) leavePreview(); }}
    onPointerDownCapture={e => { stopTimers(); chrome.handlers.onPointerDownCapture(e); }}>
    <DiagramCanvas svgNode={svg} dimmed={false} targetSelector="[data-native-hit]" onSvgRoot={noop} onHoverElement={noop}
      wheelZoom={inline ? 'modifier' : 'always'} className={inline ? undefined : 'touch-none'} showZoomPercent liveOverlay
      fitWidth={frame ? FRAME_FIT : undefined}
      // A double click on a part shows it at a readable size. What its first click opened closes for the view: the card,
      // or the empty comment editor in the frame. A draft that first click handed to the host's composer is let go
      // (`onCancelRequest`); a host draft that was open before it is never touched. An editor that holds words for this part
      // (or a question) stays open, even when its first click closed it or opened a card in its place.
      onDoubleClickElement={hit => {
        const part = diagram.parts[Number(hit.getAttribute('data-native-hit'))];
        if (!part) return;
        const key = partKey(part);
        const fresh = freshHandOff.current;
        freshHandOff.current = null;
        const held = heldBeforeClick.current;
        heldBeforeClick.current = null;
        if (fresh?.key === key && handedOff.current === key && Date.now() - fresh.at <= DOUBLE_TAP_MS) {
          // The host holds it: without a way to let it go there, the view stays as the first click left it.
          if (!onCancelRequest) return;
          handedOff.current = null;
          setDrafting(null);
          onSelectPart?.(null);
          onCancelRequest();
        } else if (held && Date.now() - held.at <= DOUBLE_TAP_MS && (!held.card || partKey(held.card.anchor) === key)) {
          // Its first click closed an editor that held words (or put a card in its place): it is back as it was. An editor
          // of another part stays closed as that click left it (its words wait in `drafts`), so the view goes to this part.
          setCard(held.card);
          setAsking(held.asking);
          onSelectPart?.(held.card?.anchor ?? null);
          onSelectComment?.(held.card?.commentId ?? null);
        } else if ((card || asking) && !holdsWords()) {
          close(false);
        }
        canvas.current?.zoomToBox?.(part);
      }}
      stripEnd={onExpand && <Button type="button" variant="ghost" size="icon" className="size-7" data-diagram-expand=""
        aria-label="Expand diagram" title="Expand diagram" onClick={onExpand}><Maximize aria-hidden="true" /></Button>}
      ariaLabel={`Diagram canvas. Drag${inline ? '' : ', scroll'} or use arrow keys to pan. Pinch or use plus and minus to zoom. Press 0 to fit. Tab to a part to review it.`}
      onClickElement={(hit, _, point) => {
        heldBeforeClick.current = holdsWords() ? { card, asking, at: Date.now() } : null;
        if (!hit) { if (card || asking) close(false); return; }
        const part = diagram.parts[Number(hit.getAttribute('data-native-hit'))];
        if (part) show(pointerAnchor(part, hit, point));
      }}
      onEscape={() => {
        if (!card && !asking) return 'pass';
        if (asking) endAsk(); else close();
        return 'consumed';
      }} overlay={renderOverlay} />
  </div>;
}
