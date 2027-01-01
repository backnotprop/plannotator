import { createPortal } from 'react-dom';
import { PicturesLightbox } from '../choicePictures';
import { pullMediaAttachment, type PullMediaItem } from './pullMedia';
import { pullMediaUrl } from './pullUrls';

/** A pull request's picture or film, large. `from`: the one in the text it was opened from. */
export function PullMediaViewer({ pullKey, item, from, onClose }: { pullKey: string; item: PullMediaItem; from: Element | null; onClose: () => void }) {
  const src = pullMediaUrl(pullKey, item.url);
  const { name } = pullMediaAttachment(item);
  const small = () => (from?.isConnected ? (from.querySelector('img, video') ?? from) : null);
  return createPortal(
    <PicturesLightbox pictures={[{ name, src, alt: item.name, film: item.kind === 'video' ? { src } : undefined, from: small, download: src }]} index={0} onClose={onClose} />,
    document.querySelector('.pn-inbox') ?? document.body,
  );
}
