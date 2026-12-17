import { useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { ImageLightbox } from '@plannotator/ui/components/ImageLightbox';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { InboxCoordinatorAsk } from '../../shared/inbox/coordinator-types';
import { attachmentImageUrl, attachmentVideoUrl } from '../attachments';

type Media = { id: string; name: string; kind: string };

/** Keep a normal link for modified clicks. A plain press stays above the goal. */
export function GoalPicture({ src, alt, label = alt }: { src: string; alt: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <a href={src} target="_blank" rel="noreferrer" aria-label={`Open ${label} at full size`} onClick={event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      setOpen(true);
    }}>
      <img src={src} alt={alt} loading="lazy" />
    </a>
    {open && createPortal(<ImageLightbox src={src} alt={alt} swipe onClose={() => setOpen(false)} />, document.body)}
  </>;
}

function Picture({ file, label }: { file: Media; label: string }) {
  return <GoalPicture src={attachmentImageUrl(file, 'sent')} alt={file.name} label={label} />;
}

/** Keep old goals honest. Pictures in the conversation might be sketches, options or bug reports. */
export function GoalPictures({ message, exclude }: { message: InboxMessageWire; exclude?: string[] }) {
  const images = [...(message.inline_images ?? []), ...(message.attachments ?? [])]
    .filter(f => f.kind === 'image' && !exclude?.includes(f.id) && !message.questions?.some(q => q.choices.some(c => c.image?.src === ('ref' in f ? f.ref : null))));
  return images.length ? <div className="ib-goal-pictures">
    {images.map(file => <Picture key={file.id} file={file} label={file.name} />)}
  </div> : null;
}

export function GoalMediaSwitch({ labels, active, choose }: {
  labels: readonly string[];
  active: number;
  choose: (index: number) => void;
}) {
  return <div className="ib-goal-switch" role="group" aria-label="Views">
    {labels.map((label, i) => <button key={i} type="button" className="ib-co-btn" aria-pressed={active === i} onClick={() => choose(i)}>{label}</button>)}
  </div>;
}

export function GoalResult({ result, messages, previous }: {
  result: NonNullable<InboxCoordinatorAsk['result']>;
  messages: readonly InboxMessageWire[];
  previous: boolean;
}) {
  const [before, setBefore] = useState(false);
  const files = useMemo(() => {
    if (!result.media.length) return [];
    const all = messages.flatMap(m => [...(m.inline_images ?? []), ...(m.attachments ?? [])]);
    return result.media.map(id => all.find(f => f.id === id));
  }, [messages, result]);
  const pair = files.length === 2;
  return <section className="ib-goal-result">
    {previous && <small>Previous result</small>}
    <p>{result.text}</p>
    {pair && <GoalMediaSwitch labels={['Before', 'After']} active={before ? 0 : 1} choose={i => setBefore(i === 0)} />}
    <div className="ib-goal-compare">
      {files.map((file, i) => {
        const label = pair ? (i ? 'After' : 'Before') : 'result';
        return <div key={result.media[i]} data-hide={pair && (before !== (i === 0)) || undefined}>
          {pair && <small>{label}</small>}
          {!file ? <small>Picture unavailable</small> : file.kind === 'video'
            ? <video controls playsInline preload="metadata" src={attachmentVideoUrl(file, 'sent')} />
            : <Picture file={file} label={label} />}
        </div>;
      })}
    </div>
  </section>;
}
