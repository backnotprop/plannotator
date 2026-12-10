import { useEffect, useRef, useState } from 'react';
import face from '../assets/tab-icon/face-256.png';
import './assistant.css';

/**
 * The Inbox assistant's mark: the Plannotator guy (the agents' "Face" picture, assets/tab-icon/face-256.png, the
 * mascot's head in his goggles) in an iridescent sheen, violet, indigo, blue, teal and soft pink, that slowly swirls
 * over him, always, so it stands apart from every agent's mark wherever it is a sender or a destination (New message's
 * To, its Settings section, the line on a thread it placed a message in). It fills the same box as an agent's mark.
 *
 * How (assistant.css `.ib-amk`): the face picture, and over it two soft colour layers blended with
 * `mix-blend-mode: color` (their hue, the face's own light and dark, so his eyes, goggles and smile stay legible), the
 * whole mark masked to the face's outline. Only the layers move, by `transform` (the compositor runs the loop: no
 * style, layout or paint work each frame): a wide gradient drifts back and forth (11 s, eased), and two soft glows
 * circle the other way (17 s), so the colour seems to swirl rather than scroll, and no loop has a seam. It pauses
 * while off screen (as the sidebar's Tater does, components/TaterMark.tsx), and a hidden tab runs no frames; under
 * prefers-reduced-motion it is the same sheen, still.
 */
/** Its colours (assistant.css): `aurora`, jewel tones that take all of his hue; `sheen`, softer, his warm tone showing. */
const ASSISTANT_MARK_LOOK: 'aurora' | 'sheen' = 'aurora';

export function AssistantMark({ size = 16 }: { size?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [offscreen, setOffscreen] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (el === null || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver(([entry]) => setOffscreen(!(entry?.isIntersecting ?? true)));
    io.observe(el);
    return () => io.disconnect();
  }, []);
  const outline = `url(${face})`;
  return (
    <span ref={ref} className="ib-amk" data-assistant-mark="" data-look={ASSISTANT_MARK_LOOK} data-paused={offscreen ? '' : undefined} aria-hidden="true" style={{ width: size, height: size, maskImage: outline, WebkitMaskImage: outline }}>
      <img src={face} alt="" draggable={false} width={size} height={size} />
      <span className="ib-amk-sheen">
        <span className="ib-amk-drift" />
        <span className="ib-amk-swirl" />
      </span>
    </span>
  );
}
