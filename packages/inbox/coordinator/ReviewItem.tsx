import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import type { InboxAttachmentState } from '@plannotator/core/inbox-types';
import type { Annotation } from '@plannotator/ui/types';
import { attachmentImageUrl, attachmentVideoUrl } from '../attachments';
import { ImageAttachmentView } from '../components/ImageAttachmentView';
import { FieldVoice } from '../components/FieldVoice';
import { useLookSeen } from './useLookSeen';
import { Icon } from '../icons';
import { GoalMediaSwitch } from './GoalResult';
import { LookText } from '../decisions/DecisionLook';
import { isLivePreview, LiveLook } from './LiveLook';
import { SourceLink, type Source } from './QuestionSource';

export interface ReviewPicture {
  label: string;
  file: InboxAttachmentState;
}

export interface ReviewLook {
  id: string;
  title: string;
  status: ReactNode;
  resultLabel?: string;
  words: string;
  time?: string;
  summary: string;
  why?: string;
  agent?: string;
  pictures: ReviewPicture[];
  start: number;
  waiting: boolean;
  ships: boolean;
}

export interface ReviewDraft {
  picture?: number;
  point?: { x: number; y: number; file: string };
  words: string;
  marks: { file: string; annotation: Annotation }[];
}

export interface ReviewItemProps {
  active?: boolean;
  onSeen?: () => void;
  step?: (dir: 1 | -1) => void;
  item: ReviewLook;
  draft: ReviewDraft;
  change: (patch: Partial<ReviewDraft>) => void;
  thread: () => void;
  source?: Source;
  send: () => void;
  approve?: () => void;
  pending: boolean;
  error?: string;
}

/** Only the selected state loads full size. A mark stays with its exact sent file. */
export function ReviewItem({ item, draft, change, thread, source, send, approve, pending, error, active = true, onSeen, step }: ReviewItemProps) {
  const [loaded, setLoaded] = useState<string>();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const stage = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  const [bounds, setBounds] = useState<{ width: number; height: number; left: number }>();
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
  const preview = item.pictures.find(isLivePreview);
  const ready = preview ? loaded === preview.file.id : !item.pictures.length || (index === item.start && file && loaded === file.id && !failure);
  useLookSeen(stage, item.id, active && ready ? onSeen : undefined);
  useLayoutEffect(() => {
    const img = image.current;
    const node = stage.current;
    if (!img || !node || file?.id !== loaded) return;
    const fit = () => {
      if (!img.naturalWidth || !img.naturalHeight) return;
      const scale = Math.min(node.clientWidth / img.naturalWidth, node.clientHeight / img.naturalHeight);
      const width = img.naturalWidth * scale;
      setBounds({ width, height: img.naturalHeight * scale, left: (node.clientWidth - width) / 2 });
    };
    fit();
    const observer = new ResizeObserver(fit);
    observer.observe(node);
    return () => observer.disconnect();
  }, [file?.id, loaded, zoom]);
  const marks = draft.marks.filter(m => m.file === file?.id).map(m => m.annotation);
  const feedback = !!(draft.words.trim() || draft.marks.length);
  const editing = writing || feedback;
  const choose = (picture: number) => {
    setFailure('');
    change({ picture });
  };
  const close = () => {
    // At once, never a frame later: by then the person may be in the words field, and their typing would go nowhere.
    flushSync(() => setZoom(false));
    enlarge.current?.focus({ preventScroll: true });
  };
  const point = draft.point?.file === file?.id ? draft.point : undefined;
  const openComment = (spot?: ReviewDraft['point']) => {
    if (!draft.words || !draft.point || point) change({ point: spot });
    setWriting(true);
    requestAnimationFrame(() => field.current?.focus());
  };
  return <article className="ib-look" aria-label={item.title} data-zoom={zoom || undefined} data-text={!item.pictures.length || undefined}
    onTouchStart={e => {
      const finger = e.touches[0];
      touch.current = !zoom && step && e.touches.length === 1 && !(e.target as Element).closest('textarea,video,.ib-goal-switch,.ib-look-foot')
        ? { x: finger.clientX, y: finger.clientY } : null;
    }}
    onTouchEnd={e => {
      const start = touch.current;
      touch.current = null;
      const finger = e.changedTouches[0];
      if (!start || !finger || Math.abs(finger.clientY - start.y) > 40) return;
      const dx = finger.clientX - start.x;
      if (Math.abs(dx) > 60) step?.(dx < 0 ? 1 : -1);
    }}>
    <div className="ib-look-body">
      <div className="ib-look-context">
        {!zoom && <div className="ib-look-copy">
          <div><h2 dir="auto">{source?.name === item.title ? <SourceLink source={source} open={thread} /> : item.title}</h2>
            {item.why && item.why !== item.title && item.why !== item.summary && <p className="ib-look-why" dir="auto">{item.why}</p>}
          </div>
          {item.words && <section className="ib-look-words"><small>{item.waiting ? 'You said' : 'You asked'}{item.time && ', ' + item.time}</small><p dir="auto">{item.words}</p></section>}
          {item.summary && item.summary !== item.title && <section><small>{item.resultLabel ?? (item.waiting ? 'What changed' : 'What was done')}</small><p dir="auto">{item.summary}</p></section>}
          <div className="ib-look-status" data-waiting={item.ships || undefined}>
            {item.status && <div>{item.status}</div>}
            {item.ships && !editing && <button type="button" className="ib-look-go" disabled={pending} onClick={send}>{pending ? 'Sending…' : 'Ship it'}</button>}
            {preview && approve && !item.ships && !editing && <button type="button" className="ib-look-go" disabled={pending} onClick={approve}>Approve</button>}
            {source && source.name !== item.title && <SourceLink source={source} open={thread} />}
          </div>
        </div>}
      </div>
      <div className="ib-look-result">
        {preview ? <LiveLook key={preview.file.id} preview={preview} pictures={item.pictures} onRead={() => setLoaded(preview.file.id)}
          tools={!editing && <button type="button" className="ib-co-btn" onClick={() => openComment()}><Icon name="comment" size={16} /> Comment</button>} />
        : <>
        <div className="ib-look-controls" ref={context}>
          {item.pictures.length > 1 && <GoalMediaSwitch labels={item.pictures.map(p => p.label)} active={index} choose={choose} />}
          <span className="ib-look-spacer" />
          {!zoom && !editing && <button type="button" className="ib-co-btn" onClick={() => openComment()}><Icon name="comment" size={16} /> Comment</button>}
          {!zoom && file?.kind === 'image' && <button type="button" ref={enlarge} className="ib-iconbtn" aria-label={'Enlarge ' + picture.label} onClick={() => setZoom(true)}><Icon name="expand" size={16} /></button>}
          {zoom && <button type="button" className="ib-iconbtn" aria-label="Close picture" autoFocus onClick={close}><Icon name="x" size={18} /></button>}
        </div>
        </>}
      <div className="ib-look-media" ref={stage} data-live={preview ? '' : undefined} onLoadCapture={() => file && !preview && setLoaded(file.id)}>
      {!preview && item.pictures.length > 0 && <div className="ib-look-view" key={file?.id}>
        {!file || failure ? <p role="status">{failure || 'Picture unavailable'}</p>
          : file.kind === 'html' ? <LookText file={file} onRead={() => setLoaded(file.id)} />
          : file.kind === 'video' ? <video onLoadedData={() => setLoaded(file.id)} controls playsInline preload="metadata" src={attachmentVideoUrl(file, 'sent')} />
          : zoom ? <ImageAttachmentView attachment={file} version="sent" annotations={marks} selectedId={null} readOnly={pending}
            onSave={async annotation => {
              change({ marks: [...draft.marks.filter(m => m.annotation.id !== annotation.id), { file: file.id, annotation }] });
              return true;
            }}
            onRemove={id => change({ marks: draft.marks.filter(m => m.annotation.id !== id) })}
            onSwipe={item.pictures.length > 1 ? dir => choose((index + dir + item.pictures.length) % item.pictures.length) : undefined}
            onError={setFailure} />
          : <button type="button" style={loaded === file.id && bounds ? { width: bounds.width, height: bounds.height, alignSelf: 'start' } : undefined} aria-label={'Comment on ' + picture.label} disabled={pending} onClick={e => {
            const img = e.currentTarget.querySelector('img')!;
            const r = img.getBoundingClientRect();
            if (!e.detail || !r.width || !r.height) return openComment();
            openComment({ file: file.id, x: (e.clientX - r.left) / r.width, y: (e.clientY - r.top) / r.height });
          }}>
            <img ref={image} src={attachmentImageUrl(file, 'sent')} alt={picture.label} onError={() => setFailure('Picture unavailable')} />
            {point && <i className="ib-look-pin" style={{ left: point.x * 100 + '%', top: point.y * 100 + '%' }} />}
          </button>}
      </div>}
      {!zoom && editing && <div className="ib-look-foot" style={point && bounds ? {
        left: 'clamp(0px, ' + (bounds.left + point.x * bounds.width) + 'px, 100% - min(100%, 330px))',
        top: 'clamp(0px, ' + (point.y * bounds.height + 8) + 'px, 100% - 190px)',
      } : undefined}>
        <div className="ib-look-field">
          <textarea autoFocus={writing} rows={2} ref={field} data-field-voice-room="" dir="auto" aria-label="Feedback" placeholder="What would you change?"
            readOnly={pending} value={draft.words} onChange={e => change({ words: e.target.value })} />
          <FieldVoice textareaRef={field} onBusyChange={setRecording} />
        </div>
        {draft.point && !point && <span>{item.pictures.find(p => p.file.id === draft.point?.file)?.label}</span>}
        {!!draft.marks.length && <span>{draft.marks.length} {draft.marks.length === 1 ? 'mark' : 'marks'}</span>}
        {!feedback && <button type="button" className="ib-co-btn" onMouseDown={e => e.preventDefault()} disabled={pending || recording} onClick={() => { change({ point: undefined }); setWriting(false); }}>Cancel</button>}
        {/* Blurring the field collapses its voice notice. Keep the target still until click. */}
        <button type="button" className="ib-look-go" onMouseDown={e => e.preventDefault()} disabled={pending || recording || !feedback} onClick={send}>
          {pending ? 'Sending…' : 'Send'}
        </button>
      </div>}
      </div>
      </div>
    </div>
    {error && <p className="ib-look-error" role="alert">{error}</p>}
  </article>;
}
