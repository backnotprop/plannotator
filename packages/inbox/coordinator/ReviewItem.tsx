import { useLayoutEffect, useRef, useState } from 'react';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { Annotation } from '@plannotator/ui/types';
import { attachmentImageUrl, attachmentVideoUrl } from '../attachments';
import { ImageAttachmentView } from '../components/ImageAttachmentView';
import { FieldVoice } from '../components/FieldVoice';
import { Icon } from '../icons';
import { GoalMediaSwitch } from './GoalResult';
import { LookText } from '../decisions/DecisionLook';
import { SourceLink, type Source } from './QuestionSource';

export interface ReviewPicture {
  label: string;
  file: InboxAttachmentState;
}

export interface ReviewLook {
  id: string;
  title: string;
  status: string;
  words: string;
  time?: string;
  summary: string;
  pictures: ReviewPicture[];
  start: number;
  waiting: boolean;
  ships: boolean;
}

export interface ReviewDraft {
  picture?: number;
  words: string;
  marks: { file: string; annotation: Annotation }[];
}

interface Props {
  item: ReviewLook;
  draft: ReviewDraft;
  change: (patch: Partial<ReviewDraft>) => void;
  thread: () => void;
  source?: Source;
  send: () => void;
  pending: boolean;
  error?: string;
}

/** Only the selected state loads full size. A mark stays with its exact sent file. */
export function ReviewItem({ item, draft, change, thread, source, send, pending, error }: Props) {
  const [zoom, setZoom] = useState(false);
  const [writing, setWriting] = useState(false);
  const [failure, setFailure] = useState('');
  const [recording, setRecording] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const enlarge = useRef<HTMLButtonElement>(null);
  const index = draft.picture ?? item.start;
  const context = useRef<HTMLDivElement>(null);
  // The close control takes space from the view names when a picture opens on a phone.
  useLayoutEffect(() => {
    const selected = context.current?.querySelector<HTMLElement>('.ib-goal-switch [aria-pressed=true]');
    const strip = selected?.parentElement;
    if (selected && strip && strip.scrollWidth > strip.clientWidth) selected.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [index, zoom]);
  const picture = item.pictures[index];
  const file = picture?.file;
  const marks = draft.marks.filter(m => m.file === file?.id).map(m => m.annotation);
  const feedback = !!(draft.words.trim() || draft.marks.length);
  const editing = writing || feedback;
  const choose = (picture: number) => {
    setFailure('');
    change({ picture });
  };
  const close = () => {
    setZoom(false);
    requestAnimationFrame(() => enlarge.current?.focus({ preventScroll: true }));
  };
  return <article className="ib-look" aria-label={item.title} data-zoom={zoom || undefined}>
    <div className="ib-look-body">
      <div className="ib-look-context" ref={context}>
        {!zoom && <div className="ib-look-copy">
          {source && source.name !== item.title && <SourceLink source={source} open={thread} />}
          <h2 dir="auto">{source?.name === item.title ? <SourceLink source={source} open={thread} /> : item.title}</h2>
          <div className="ib-look-status" data-waiting={item.waiting || undefined}>{item.status}</div>
          {item.words && <p className="ib-look-words" dir="auto"><strong>You{item.time && ', ' + item.time}</strong> {item.words}</p>}
          {item.summary && item.summary !== item.title && <p dir="auto">{item.summary}</p>}
          {!editing && <button type="button" className="ib-co-btn" onClick={() => setWriting(true)}>Suggest a change</button>}
        </div>}
        {item.pictures.length > 1 && <GoalMediaSwitch labels={item.pictures.map(p => p.label)} active={index} choose={choose} />}
        {zoom && <button type="button" className="ib-iconbtn" aria-label="Close picture" autoFocus onClick={close}><Icon name="x" size={18} /></button>}
      </div>
      <div className="ib-look-media" key={file?.id}>
        {!file || failure ? <p role="status">{failure || 'Picture unavailable'}</p>
          : file.kind === 'html' ? <LookText file={file} />
          : file.kind === 'video' ? <video controls playsInline preload="metadata" src={attachmentVideoUrl(file, 'sent')} />
          : zoom ? <ImageAttachmentView attachment={file} version="sent" annotations={marks} selectedId={null} readOnly={pending}
            onSave={async annotation => {
              change({ marks: [...draft.marks.filter(m => m.annotation.id !== annotation.id), { file: file.id, annotation }] });
              return true;
            }}
            onRemove={id => change({ marks: draft.marks.filter(m => m.annotation.id !== id) })}
            onSwipe={item.pictures.length > 1 ? dir => choose((index + dir + item.pictures.length) % item.pictures.length) : undefined}
            onError={setFailure} />
          : <button type="button" ref={enlarge} aria-label={'Enlarge ' + picture.label} onClick={() => setZoom(true)}>
            <img src={attachmentImageUrl(file, 'sent')} alt={picture.label} onError={() => setFailure('Picture unavailable')} />
          </button>}
      </div>
    </div>
    {error && <p className="ib-look-error" role="alert">{error}</p>}
    {!zoom && (editing || item.ships) && <div className="ib-look-foot">
      {editing && !feedback && <button type="button" className="ib-co-btn" disabled={pending || recording} onClick={() => setWriting(false)}>Cancel</button>}
      {editing && <div className="ib-look-field">
        <textarea autoFocus={writing} rows={1} ref={field} data-field-voice-room="" dir="auto" aria-label="Feedback" placeholder="What would you change?"
          readOnly={pending} value={draft.words} onChange={e => change({ words: e.target.value })} />
        <FieldVoice textareaRef={field} onBusyChange={setRecording} />
      </div>}
      {!!draft.marks.length && <span>{draft.marks.length} {draft.marks.length === 1 ? 'mark' : 'marks'}</span>}
      <button type="button" className="ib-look-go" disabled={pending || recording || (editing && !feedback)} onClick={send}>
        {pending ? 'Sending…' : editing ? 'Send back' : 'Ship it'}
      </button>
    </div>}
  </article>;
}
