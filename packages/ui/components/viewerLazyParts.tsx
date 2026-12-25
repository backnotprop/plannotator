/**
 * The share portal's Viewer parts: the ones a first read of a document does
 * not draw, each loaded as its own chunk on first use (see `./lazyPart`): the
 * comment box (on the first selection or comment), the image lightbox (on the
 * first image opened), the vim overlay (when vim mode is on), the "Open in"
 * button (a document with a file on this computer) and the full-screen table.
 * A document opened from a share link paints without them.
 *
 * Only the portal's build uses this module: its `plannotator-lazy-parts`
 * plugin (apps/portal/lazyImports.ts) points the Viewer's and the plan page's
 * imports of those parts here. Every other app imports them with the Viewer,
 * unchanged. Each name the Viewer or the plan page takes from those modules is
 * exported here too.
 */
import React, { lazy, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { floatingNotice, lazyPart, type Misfits, type StandsIn } from './lazyPart';
import { LazyBlockBoundary } from './LazyBlockBoundary';
import { commentBoxDrafts } from '../utils/commentDraftStore';
import { useTypedOpening, type TypedOpening } from '../utils/typedOpening';

// What the Viewer takes from ./ImageLightbox and ./CommentPopover besides the parts.
export { collectDocumentImages } from './lightboxImages';
export function hasCommentDraft(draftKey: string): boolean {
  return commentBoxDrafts.has(draftKey);
}

type CommentPopoverModule = typeof import('./CommentPopover');
type CommentPopoverProps = React.ComponentProps<CommentPopoverModule['CommentPopover']>;

/**
 * What a person typed while the comment box's chunk was on its way. The first
 * key of type-to-comment opens the box; until it mounts, the next keys would
 * land on the page (and, with vim mode on, j and k would move it). A hidden
 * field takes the focus meanwhile and keeps them, and the box opens with them
 * after the first key, in order.
 */
interface HeldKeys {
  /** The opening the keys belong to (its draft key). */
  draftKey: string | undefined;
  openingId: number | undefined;
  /** The element that had focus when the box was asked for, given back before the box opens. */
  opener: HTMLElement | null;
  sink: HTMLTextAreaElement | null;
}

/** Settled when no letter is being composed in the holder (é, Japanese): the box waits for it, as a composition ends with its field. */
let composed: Promise<void> | null = null;
let endComposition: (() => void) | null = null;
const composing = (on: boolean) => {
  endComposition?.();
  composed = on ? new Promise((resolve) => { endComposition = resolve; }) : null;
  if (!on) endComposition = null;
};

function KeyHolder({ held, draftKey, openingId }: { held: HeldKeys; draftKey: string | undefined; openingId: number | undefined }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const sink = ref.current;
    if (!sink) return;
    const active = document.activeElement;
    held.draftKey = draftKey;
    held.openingId = openingId;
    held.opener = active instanceof HTMLElement && active !== document.body ? active : null;
    held.sink = sink;
    sink.focus({ preventScroll: true });
    return () => {
      composing(false);
      // The box records the focused element as the one to give focus back
      // to when it closes: hand it the element the person was on.
      const now = document.activeElement;
      if (now === sink || now === document.body || now === null) held.opener?.focus({ preventScroll: true });
    };
  }, [held, draftKey]);
  return createPortal(
    <textarea
      ref={ref}
      data-pn-portal=""
      aria-label="Comment"
      onCompositionStart={() => composing(true)}
      onCompositionEnd={() => composing(false)}
      onBlur={() => composing(false)}
      tabIndex={-1}
      className="fixed left-0 top-0 h-px w-px resize-none opacity-0"
    />,
    document.body,
  );
}

/** The comment box, loaded on its first opening; `load` is the chunk's import. */
export function lazyCommentPopover(load: () => Promise<Pick<CommentPopoverModule, 'CommentPopover'>>): React.FC<CommentPopoverProps> {
  const Chunk = lazy(async () => {
    const { CommentPopover: Box } = await load();
    while (composed) await composed;
    function Loaded({ held, opening, ...props }: CommentPopoverProps & { held: HeldKeys; opening: TypedOpening | null }) {
      // Open the box one synchronous render after the holder has given the
      // focus back, so the box sees the element the person was on.
      const [ready, setReady] = useState(held.sink === null);
      useLayoutEffect(() => {
        if (!ready) setReady(true);
      }, [ready]);
      if (!ready) return null;
      const typed = held.sink && held.draftKey === props.draftKey && held.openingId === opening?.id ? held.sink.value : '';
      return <Box {...props} initialText={typed ? (props.initialText ?? '') + typed : props.initialText} typedOpening={typed ? { id: opening?.id ?? 0, letters: (opening?.letters ?? '') + typed, inFrame: false } : opening} />;
    }
    return { default: Loaded };
  });
  return function CommentPopover(props: CommentPopoverProps) {
    const held = useRef<HeldKeys>({ draftKey: undefined, openingId: undefined, opener: null, sink: null }).current;
    const opening = useTypedOpening(props.anchorEl, props.initialText);
    // Only an opening that takes the keyboard (type-to-comment, a global
    // comment) holds keys; a touch opening leaves the focus where it is.
    const holds = props.autoFocus !== false && ((props.initialText ?? '').length > 0 || !!props.isGlobal);
    return (
      <LazyBlockBoundary fallback={floatingNotice}>
        <React.Suspense fallback={holds ? <KeyHolder held={held} draftKey={props.draftKey} openingId={opening?.id} /> : null}>
          <Chunk {...props} held={held} opening={opening} />
        </React.Suspense>
      </LazyBlockBoundary>
    );
  };
}

export const CommentPopover = lazyCommentPopover(() => import('./CommentPopover'));
export const ImageLightbox = lazyPart(lazy(async () => ({ default: (await import('./ImageLightbox')).ImageLightbox })));
export const VimModeOverlay = lazyPart(lazy(async () => ({ default: (await import('./VimModeOverlay')).VimModeOverlay })));
export const OpenInAppButton = lazyPart(
  lazy(async () => ({ default: (await import('./OpenInAppButton')).OpenInAppButton })),
  (notice) => notice,
);
export const TablePopout = lazyPart(lazy(async () => ({ default: (await import('./blocks/TablePopout')).TablePopout })));

/**
 * Type-only (erased from the bundle): each name the Viewer, the plan page and
 * DocBadges take from the real modules, checked against this module. It fails
 * to compile when a real component takes props a part here does not accept,
 * or a name is missing here; tests/portal-lazy-parts.test.ts checks the names
 * the importers take today.
 */
export type ViewerPartsFit = StandsIn<
  Misfits<
    typeof import('./viewerLazyParts'),
    typeof import('./CommentPopover') &
      typeof import('./ImageLightbox') &
      typeof import('./VimModeOverlay') &
      typeof import('./OpenInAppButton') &
      typeof import('./blocks/TablePopout'),
    'CommentPopover' | 'hasCommentDraft' | 'ImageLightbox' | 'collectDocumentImages' | 'VimModeOverlay' | 'OpenInAppButton' | 'TablePopout'
  >
>;
