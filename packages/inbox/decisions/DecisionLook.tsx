/**
 * Decision mode's viewer for a question's things to look at (ui `QuestionLooks`; the owner's pick "B · Quiet list",
 * 2026-12-08): a row's thing opens beside the question inside the dialog, so the choices stay in reach, and steps
 * through the list ("2 of 4"). On a phone it sits above the card and the choices scroll below (inbox.css).
 *
 * It draws with the thread's own viewers: a picture in `ImageAttachmentView`, a recording in `VideoAttachmentView`
 * (at the moment its reason names), a Markdown file in `ContextMarkdown`, a page in its own frame, any other text as
 * text (wrapped on a phone). A web address (a pull request, an issue) is its link, opening as links do.
 * A file the question does not list still opens as before (the dialog tucks away and it opens beside the thread).
 */
import { useEffect, useRef, useState, type RefObject } from 'react';
import type { InboxAttachment, InboxAttachmentState, InboxMessageWire } from '@plannotator/core/inbox-types';
import type { QuestionShows } from '@plannotator/core/question-block';
import { LOOK_KIND_ICON, lookKindOf, lookName, type QuestionLooksHostValue } from '@plannotator/ui/components/blocks/QuestionLooks';
import { messageAttachmentForLink, NOT_ATTACHED_TITLE } from '../links';
import { useInboxFileSource } from '../fileSource';
import { ImageAttachmentView } from '../components/ImageAttachmentView';
import { VideoAttachmentView } from '../components/VideoAttachmentView';
import { ContextMarkdown } from '../components/ContextMarkdown';
import { inboxMessageImageUrl } from '../images';
import { Icon } from '../icons';

export interface OpenLook {
  looks: readonly QuestionShows[];
  index: number;
}

/**
 * The card's open thing: a row opens it here (never the thread behind); a new question closes it. Close brings focus
 * back to the row it was opened from.
 */
export function useDecisionLook(decisionId: string, cardRef: RefObject<HTMLElement | null>) {
  const [look, setLook] = useState<OpenLook | null>(null);
  useEffect(() => setLook(null), [decisionId]);
  const looksHost: QuestionLooksHostValue = {
    open: (index, looks) => {
      setLook({ looks, index });
      return true;
    },
    openIndex: () => look?.index ?? null,
  };
  const closeLook = () => {
    const at = look?.index ?? 0;
    setLook(null);
    requestAnimationFrame(() => cardRef.current?.querySelectorAll<HTMLElement>('[data-question-look]')[at]?.focus());
  };
  return { look, setLook, looksHost, closeLook };
}

const noop = () => {};
const saveNothing = async () => false;
const NO_COMMENTS: never[] = [];

/** The file a thing names, as the viewers read it: its sent version (what the agent showed). */
function lookFile(look: QuestionShows, message: InboxMessageWire, projectRoot: string): InboxAttachmentState | null {
  if (/^https?:\/\//i.test(look.src)) return null;
  const captured = message.inline_images?.find((image) => image.ref === look.src);
  const file: InboxAttachment | null = captured ?? messageAttachmentForLink(look.src, { attachments: message.attachments ?? [], root: projectRoot, base: message.base_path ?? null });
  return file ? { ...file, message_id: message.id, current: null, changed_since_sent: false, unavailable: null } : null;
}

/** A file's words: the Markdown it is, a page's frame, or its text. */
function LookText({ file }: { file: InboxAttachmentState }) {
  const source = useInboxFileSource();
  const [read, setRead] = useState<{ text: string; html: string | null; frame: string | null } | null>(null);
  useEffect(() => {
    let live = true;
    setRead(null);
    void source
      .view(file, 'sent')
      .then(async (view) => {
        const frame = file.kind === 'html' && view.html && source.pageFrameUrl ? await source.pageFrameUrl(view.html) : null;
        if (live) setRead({ text: view.text, html: view.html, frame });
      })
      .catch(() => live && setRead({ text: '', html: null, frame: null }));
    return () => {
      live = false;
    };
  }, [file.id, source]);
  if (!read) return null;
  if (read.frame) return <iframe className="ib-dm-look-page" src={read.frame} title={file.name} sandbox="allow-scripts" />;
  if (file.kind === 'markdown') return <ContextMarkdown className="ib-body ib-dm-look-doc" markdown={read.text} messageId={file.message_id} />;
  return <pre className="ib-dm-look-text">{read.text}</pre>;
}

/** A recording at the moment its reason names. */
function LookVideo({ file, at }: { file: InboxAttachmentState; at: number | undefined }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const video = box.current?.querySelector('video');
    if (!video || !at) return;
    const seek = () => {
      video.currentTime = at;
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

export function DecisionLookPane({ open, message, projectRoot, onStep, onClose }: { open: OpenLook; message: InboxMessageWire; projectRoot: string; onStep: (index: number) => void; onClose: () => void }) {
  const look = open.looks[open.index]!;
  const n = open.looks.length;
  const kind = lookKindOf(look.src);
  const file = lookFile(look, message, projectRoot);
  const web = /^https?:\/\//i.test(look.src);
  let body;
  if (web) {
    body = (
      <div className="ib-dm-look-web">
        <Icon name={kind === 'pr' ? 'pullRequest' : 'link'} size={22} />
        <a href={look.src} target="_blank" rel="noopener noreferrer">
          {look.src.replace(/^https?:\/\//i, '')}
        </a>
      </div>
    );
  } else if (file && file.kind === 'image') {
    body = (
      <div className="ib-dm-look-media">
        <ImageAttachmentView attachment={file} version="sent" annotations={NO_COMMENTS} selectedId={null} readOnly onSave={saveNothing} onError={noop} />
      </div>
    );
  } else if (file && file.kind === 'video') {
    body = <LookVideo file={file} at={look.at} />;
  } else if (file) {
    body = <LookText file={file} />;
  } else if (look.kind === 'image') {
    body = <img className="ib-dm-look-img" src={inboxMessageImageUrl(message.id, look.src)} alt={look.label} />;
  } else {
    body = <div className="ib-dm-look-web">{NOT_ATTACHED_TITLE}</div>;
  }
  return (
    <aside className="ib-dm-look" data-decision-look="" aria-label={lookName(look)}>
      <div className="ib-dm-look-bar">
        <span className="ib-dm-look-kind" aria-hidden="true">
          <Icon name={LOOK_KIND_ICON[kind]} size={15} />
        </span>
        <div className="ib-dm-look-name">
          <b>{lookName(look)}</b>
          {look.why && <span>{look.why}</span>}
        </div>
        {n > 1 && (
          <>
            <button type="button" className="ib-dm-look-btn" aria-label="Previous" disabled={open.index === 0} onClick={() => onStep(open.index - 1)} data-decision-look-prev="">
              <Icon name="chevL" size={16} />
            </button>
            <span className="ib-dm-look-count" data-decision-look-count="">
              {open.index + 1} of {n}
            </span>
            <button type="button" className="ib-dm-look-btn" aria-label="Next" disabled={open.index === n - 1} onClick={() => onStep(open.index + 1)} data-decision-look-next="">
              <Icon name="chevR" size={16} />
            </button>
          </>
        )}
        <button type="button" className="ib-dm-look-btn" aria-label="Close" onClick={onClose} data-decision-look-close="">
          <Icon name="x" size={16} />
        </button>
      </div>
      <div className="ib-dm-look-body" data-kind={file?.kind ?? kind}>
        {body}
      </div>
    </aside>
  );
}
