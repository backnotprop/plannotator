/**
 * Decision mode's viewer for a question's things to look at (ui `QuestionLooks`; the owner's pick "B · Quiet list",
 * 2026-12-08): a row's thing opens beside the question inside the dialog, so the choices stay in reach, and steps
 * through the list ("2 of 4"). On a phone it sits above the card and the choices scroll below; there it comes first
 * in the page too, so Tab goes the way the eye does.
 *
 * It draws with the thread's own viewers: a picture in `ImageAttachmentView`, a recording in `VideoAttachmentView`
 * (at the moment its reason names), a Markdown file in `ContextMarkdown`, a page in `HtmlViewer` (as the thread's
 * file pane: its own served frame, never the window's origin), any other text as text (wrapped on a phone). A web
 * address (a pull request, an issue) is its link, opening as links do.
 * A thing it cannot show (a file of the project, a PDF, a file not kept) opens as before: the row's own link (the
 * dialog tucks away and it opens beside the thread).
 *
 * Keys: Escape closes the viewer first (DecisionCard's `fieldOpenRef`), focus back on its row; a second Escape is
 * the dialog's as before. Opening puts focus on Close.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import type { InboxAttachment, InboxAttachmentState, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionShows } from '@plannotator/core/question-block';
import { LOOK_KIND_ICON, lookIsPicture, lookKindOf, lookName, plainReason, type QuestionLooksHostValue } from '@plannotator/ui/components/blocks/QuestionLooks';
import { HtmlViewer } from '@plannotator/ui/components/html-viewer';
import { messageAttachmentForLink, NOT_ATTACHED_TITLE } from '../links';
import { threadLinkAttachments } from '../artifacts';
import { pageFrameTooLarge, useInboxFileSource } from '../fileSource';
import { ImageAttachmentView } from '../components/ImageAttachmentView';
import { VideoAttachmentView } from '../components/VideoAttachmentView';
import { ContextMarkdown } from '../components/ContextMarkdown';
import { inboxMessageImageUrl } from '../images';
import { Icon } from '../icons';

export interface OpenLook {
  looks: readonly QuestionShows[];
  index: number;
}

/** Where the question's things are found: its message, the project, and the thread (the files its messages sent). */
export interface LookPlace {
  message: InboxMessageWire;
  projectRoot: string;
  threadMessages?: readonly InboxMessageWire[];
}

const WEB_RE = /^https?:\/\//i;
/** The kinds of file the viewer draws; any other opens beside the thread as before. */
const SHOWN_KINDS = new Set(['image', 'video', 'markdown', 'html', 'text', 'code', 'mermaid', 'graphviz']);

/** The file a thing names, as the viewers read it: its sent version (what the agent showed). */
function lookFile(look: QuestionShows, place: LookPlace): InboxAttachmentState | null {
  if (WEB_RE.test(look.src)) return null;
  const { message } = place;
  const captured = message.inline_images?.find((image) => image.ref === look.src);
  // A file an earlier message of the thread sent opens too, as the same link does in the thread (looksHost.ts).
  const thread = place.threadMessages ? threadLinkAttachments(place.threadMessages) : undefined;
  const file: InboxAttachment | null =
    captured ?? messageAttachmentForLink(look.src, { attachments: message.attachments ?? [], thread, root: place.projectRoot, base: message.base_path ?? null });
  if (!file) return null;
  const owner = captured || message.attachments?.some((a) => a.id === file.id) ? message.id : (place.threadMessages?.find((m) => m.attachments?.some((a) => a.id === file.id))?.id ?? message.id);
  return { ...file, message_id: owner, current: null, changed_since_sent: false, unavailable: null };
}

/** What the viewer shows of a thing: its web address, a file it draws, a picture by its address, or null (it cannot). */
export function lookShown(look: QuestionShows, place: LookPlace): { web: string } | { file: InboxAttachmentState } | { picture: string } | null {
  if (WEB_RE.test(look.src)) return { web: look.src };
  const file = lookFile(look, place);
  if (file) return SHOWN_KINDS.has(file.kind) ? { file } : null;
  return lookIsPicture(look) ? { picture: inboxMessageImageUrl(place.message.id, look.src) } : null;
}

/**
 * The card's open thing: a row opens it here when the viewer can show it (never the thread behind); a new question
 * closes it. Close brings focus back to the row it was opened from.
 */
export function useDecisionLook(decisionId: string, cardRef: RefObject<HTMLElement | null>, place: LookPlace | null) {
  const [look, setLook] = useState<OpenLook | null>(null);
  useEffect(() => setLook(null), [decisionId]);
  const looksHost: QuestionLooksHostValue = {
    open: (index, looks) => (place && looks[index] && lookShown(looks[index]!, place) ? () => setLook({ looks, index }) : null),
    openIndex: () => look?.index ?? null,
  };
  // A thing's row under "Based on", or its picture above the choices (QuestionSeen), by its place in the card's list.
  const rowAt = (at: number) => {
    const hit = cardRef.current?.querySelector<HTMLElement>(`[data-question-look-at="${at}"]`) ?? null;
    return hit?.matches('li') ? hit.querySelector<HTMLElement>('[data-question-look]') : hit;
  };
  const closeLook = () => {
    const at = look?.index ?? 0;
    setLook(null);
    requestAnimationFrame(() => rowAt(at)?.focus());
  };
  return { look, setLook, looksHost, closeLook, rowAt };
}

/** On a phone the viewer stacks above the card (inbox.css, the same query): it then comes first in the page too. */
const STACKED_QUERY = '(max-width: 767px), (max-height: 500px) and (max-width: 1023px) and (pointer: coarse)';
export function useLookStacked(): boolean {
  const query = typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(STACKED_QUERY) : null;
  const [stacked, setStacked] = useState(() => query?.matches === true);
  useEffect(() => {
    if (!query) return;
    const change = () => setStacked(query.matches);
    change();
    query.addEventListener?.('change', change);
    return () => query.removeEventListener?.('change', change);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return stacked;
}

const noop = () => {};
const saveNothing = async () => false;
const NO_COMMENTS: never[] = [];

/** A page, as the thread's file pane shows it: HtmlViewer on the page's served frame; too large, the pane's words. */
function LookPage({ file, html }: { file: InboxAttachmentState; html: string }) {
  const source = useInboxFileSource();
  const [tooLarge, setTooLarge] = useState(false);
  const frameUrl = useMemo(() => pageFrameTooLarge(source.pageFrameUrl?.bind(source), () => setTooLarge(true)), [source]);
  if (tooLarge) {
    return (
      <div className="ib-dm-look-web" data-look-too-large="">
        <Icon name="doc" size={22} />
        <span>It is too large to show here; download it to open it.</span>
        {source.writes && (
          <a className="ib-btn" href={source.downloadUrl(file, 'sent')} download={file.name}>
            Download
          </a>
        )}
      </div>
    );
  }
  return (
    <div className="ib-dm-look-page" data-look-page="">
      <div className="ib-htmlframe">
      <HtmlViewer
        rawHtml={html}
        frameUrl={frameUrl}
        title={file.name}
        annotations={NO_COMMENTS}
        onAddAnnotation={noop}
        onSelectAnnotation={noop}
        selectedAnnotationId={null}
        mode="selection"
        inputMethod="pinpoint"
        annotateModeActive={false}
        onAnnotateModeExit={noop}
        onOpenLink={(href) => {
          if (WEB_RE.test(href)) window.open(href, '_blank', 'noopener,noreferrer');
        }}
        fullViewport
        hideControls
        maxAdditionalTargets={0}
        readOnly
      />
      </div>
    </div>
  );
}

/** A diagram file as the fence that draws it, with more backticks than any run in the file. */
function diagramFence(kind: 'mermaid' | 'graphviz', source: string): string {
  const ticks = '`'.repeat(Math.max(3, ...(source.match(/`+/g) ?? []).map((run) => run.length + 1)));
  return `${ticks}${kind === 'graphviz' ? 'dot' : kind}\n${source.replace(/\n+$/, '')}\n${ticks}`;
}

/** A file's words: the Markdown it is, its page, its diagram, or its text, on the viewer's own surface. */
export function LookText({ file, onRead }: { file: InboxAttachmentState; onRead?: () => void }) {
  const source = useInboxFileSource();
  const tell = useRef(onRead);
  tell.current = onRead;
  const [read, setRead] = useState<{ text: string; html: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    setRead(null);
    void source
      .view(file, 'sent')
      .then((view) => {
        if (!live) return;
        setRead({ text: view.text, html: view.html });
        tell.current?.();
      })
      .catch(() => live && setRead({ text: '', html: null }));
    return () => {
      live = false;
    };
  }, [file.id, source]);
  if (!read) return null;
  if (file.kind === 'html' && read.html !== null) return <LookPage file={file} html={read.html} />;
  if (file.kind === 'markdown') return <ContextMarkdown className="ib-body ib-dm-look-doc" markdown={read.text} messageId={file.message_id} />;
  if (file.kind === 'mermaid' || file.kind === 'graphviz') return <ContextMarkdown className="ib-body ib-dm-look-doc" markdown={diagramFence(file.kind, read.text)} />;
  return <pre className="ib-dm-look-text">{read.text}</pre>;
}

/** A recording at the moment its reason names (never past its end). */
function LookVideo({ file, at }: { file: InboxAttachmentState; at: number | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const video = box.current?.querySelector('video');
    if (!video || !at) return;
    const seek = () => {
      video.currentTime = Number.isFinite(video.duration) && video.duration > 0 ? Math.min(at, video.duration) : at;
    };
    if (video.readyState >= 1) seek();
    else video.addEventListener('loadedmetadata', seek, { once: true });
    return () => video.removeEventListener('loadedmetadata', seek);
  }, [file.id, at]);
  return (
    <div ref={box} className="ib-dm-look-media" data-look-at={at ?? undefined}>
      <VideoAttachmentView attachment={file} version="sent" annotations={NO_COMMENTS} selectedId={null} onSelect={noop} readOnly onSave={saveNothing} onError={noop} />
    </div>
  );
}

export function DecisionLookPane({
  open,
  place,
  onStep,
  onClose,
  onOpenOwn,
  isUnavailable,
}: {
  open: OpenLook;
  place: LookPlace;
  onStep: (index: number) => void;
  onClose: () => void;
  onOpenOwn: (index: number) => void;
  /** Its row has nothing to open (`[data-question-look-unavailable]`): the arrows can step to it. */
  isUnavailable: (index: number) => boolean;
}) {
  const look = open.looks[open.index]!;
  const n = open.looks.length;
  const kind = lookKindOf(look.src);
  const shown = lookShown(look, place);
  const unavailable = !shown && isUnavailable(open.index);
  const closeRef = useRef<HTMLButtonElement>(null);
  const prevRef = useRef<HTMLButtonElement>(null);
  const nextRef = useRef<HTMLButtonElement>(null);
  // Opened: focus on Close, so the keyboard is in the viewer it opened.
  useEffect(() => closeRef.current?.focus({ preventScroll: true }), []);
  // A step to either end: focus to the other arrow as this one goes dim (never to the page).
  const handOff = useRef<HTMLButtonElement | null>(null);
  const step = (to: number) => {
    handOff.current = to === 0 ? nextRef.current : to === n - 1 ? prevRef.current : null;
    onStep(to);
  };
  useLayoutEffect(() => {
    const to = handOff.current;
    handOff.current = null;
    if (to && !to.disabled && to.ownerDocument.activeElement !== to) to.focus();
  }, [open.index]);
  let body;
  if (shown && 'web' in shown) {
    body = (
      <div className="ib-dm-look-web">
        <Icon name={kind === 'pr' ? 'pullRequest' : 'link'} size={22} />
        <a href={look.src} target="_blank" rel="noopener noreferrer">
          {look.src.replace(/^https?:\/\//i, '')}
        </a>
      </div>
    );
  } else if (shown && 'file' in shown && shown.file.kind === 'image') {
    body = (
      <div className="ib-dm-look-media">
        <ImageAttachmentView attachment={shown.file} version="sent" annotations={NO_COMMENTS} selectedId={null} readOnly onSave={saveNothing} onError={noop} />
      </div>
    );
  } else if (shown && 'file' in shown && shown.file.kind === 'video') {
    body = <LookVideo file={shown.file} at={look.at} />;
  } else if (shown && 'file' in shown) {
    body = <LookText file={shown.file} />;
  } else if (shown) {
    body = <img className="ib-dm-look-img" src={shown.picture} alt={look.label} />;
  } else if (unavailable) {
    // Nothing to open (its row is plain words): the row's own words, never a button that does nothing.
    body = (
      <div className="ib-dm-look-web" data-look-unavailable="">
        <Icon name={LOOK_KIND_ICON[kind]} size={22} />
        <span>{NOT_ATTACHED_TITLE}</span>
      </div>
    );
  } else {
    // Not one the viewer draws (a file of the project, a PDF): it opens as its row always did, beside the thread.
    body = (
      <div className="ib-dm-look-web" data-look-elsewhere="">
        <Icon name={LOOK_KIND_ICON[kind]} size={22} />
        <button type="button" className="ib-btn" onClick={() => onOpenOwn(open.index)}>
          Open beside the thread
        </button>
      </div>
    );
  }
  const fileKind = shown && 'file' in shown ? shown.file.kind : kind;
  return (
    <aside className="ib-dm-look" data-decision-look="" aria-label={lookName(look)}>
      <div className="ib-dm-look-bar">
        <span className="ib-dm-look-kind" aria-hidden="true">
          <Icon name={LOOK_KIND_ICON[kind]} size={15} />
        </span>
        <div className="ib-dm-look-name">
          <b>{lookName(look)}</b>
          {look.why && <span data-decision-look-why="">{plainReason(look.why)}</span>}
        </div>
        {n > 1 && (
          <>
            <button ref={prevRef} type="button" className="ib-dm-look-btn" aria-label="Previous" disabled={open.index === 0} onClick={() => step(open.index - 1)} data-decision-look-prev="">
              <Icon name="chevL" size={16} />
            </button>
            <span className="ib-dm-look-count" data-decision-look-count="">
              {open.index + 1} of {n}
            </span>
            <button ref={nextRef} type="button" className="ib-dm-look-btn" aria-label="Next" disabled={open.index === n - 1} onClick={() => step(open.index + 1)} data-decision-look-next="">
              <Icon name="chevR" size={16} />
            </button>
          </>
        )}
        <button ref={closeRef} type="button" className="ib-dm-look-btn" aria-label="Close" onClick={onClose} data-decision-look-close="">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="ib-dm-look-body" data-kind={fileKind}>
        {body}
      </div>
    </aside>
  );
}
