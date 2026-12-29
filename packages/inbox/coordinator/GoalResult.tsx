import { useState } from 'react';
import { createPortal } from 'react-dom';
import { ImageLightbox } from '../viewerParts';
import { PicturesLightbox } from '../choicePictures';
import type { PictureFile } from '../pictureComments';
import { outsideImageUrl } from '../images';

/** Keep a normal link for modified clicks. A plain press stays above the goal. */
export function GoalPicture({ src, alt, label = alt, file }: { src: string; alt: string; label?: string; /** Its file, where it takes comments. */ file?: PictureFile }) {
  const [open, setOpen] = useState(false);
  return <>
    <a href={outsideImageUrl(src)} target="_blank" rel="noreferrer" aria-label={`Open ${label} at full size`} onClick={event => {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      setOpen(true);
    }}>
      <img src={src} alt={alt} loading="lazy" />
    </a>
    {open && createPortal(file
      ? <PicturesLightbox pictures={[{ name: alt, src, file }]} index={0} onClose={() => setOpen(false)} />
      : <ImageLightbox src={src} alt={alt} swipe onClose={() => setOpen(false)} />, document.body)}
  </>;
}

/** The names of a card's pictures, one pressed: Review's and a goal's. */
export function GoalMediaSwitch({ labels, active, choose }: {
  labels: readonly string[];
  active: number;
  choose: (index: number) => void;
}) {
  return <div className="ib-goal-switch" role="group" aria-label="Views">
    {labels.map((label, i) => <button key={i} type="button" className="ib-co-btn" aria-pressed={active === i} onClick={() => choose(i)}>{label}</button>)}
  </div>;
}
