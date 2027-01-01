/**
 * After the introduction (Intro.tsx), once: a tip that says where the sidebar's + is, in the Sidebar tip's card. It never
 * takes focus, and leaves on its button, Escape, a press anywhere else, or when `gone`.
 */
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { PAGE_OVERLAYS } from '../idleClock';

const WORDS = 'You can make another Inbox here any time.';
const LEAVE_MS = 130;
const EDGE = 10;
const plus = () => document.querySelector<HTMLElement>('.ib-side .ib-ibx-plus');
const keep = (event: { preventDefault: () => void }) => event.preventDefault();

export function IntroTip({ gone, onSay, onLeave }: { gone: boolean; onSay: (text: string) => void; onLeave: () => void }) {
  const card = useRef<HTMLDivElement>(null);
  const title = useId();
  const [place, setPlace] = useState<{ top: number; left: number; arrow: number } | null>(null);
  const [leaving, setLeaving] = useState(false);
  const latest = useRef(onLeave);
  latest.current = onLeave;
  const leave = () => setLeaving(true);

  useEffect(() => {
    if (gone) leave();
  }, [gone]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => latest.current(), LEAVE_MS);
    return () => clearTimeout(timer);
  }, [leaving]);
  useEffect(() => onSay(WORDS), []); // eslint-disable-line react-hooks/exhaustive-deps -- once.

  useLayoutEffect(() => {
    const at = plus();
    if (!at) return leave();
    const measure = () => {
      const box = at.getBoundingClientRect();
      const width = card.current?.offsetWidth ?? 0;
      if (!box.width) return leave();
      const middle = box.left + box.width / 2;
      const left = Math.round(Math.max(EDGE, Math.min(middle - width / 2, window.innerWidth - width - EDGE)));
      setPlace({ top: Math.round(box.bottom + 8), left, arrow: Math.round(middle - left - 5) });
    };
    measure();
    at.setAttribute('data-tip', '');
    window.addEventListener('resize', measure);
    const observer = new ResizeObserver(measure);
    observer.observe(at.closest('.ib-brand')!);
    return () => {
      at.removeAttribute('data-tip');
      window.removeEventListener('resize', measure);
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || isImeCompositionKey(event) || document.querySelector(PAGE_OVERLAYS)) return;
      event.preventDefault();
      event.stopPropagation();
      leave();
    };
    const onPress = (event: PointerEvent) => {
      if (!card.current?.contains(event.target as Node)) leave();
    };
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onPress, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onPress, true);
    };
  }, []);

  return (
    <div ref={card} className="ib-tour-coach ib-ctip ib-st ib-in-tip" role="group" aria-labelledby={title} aria-hidden={leaving || undefined} data-inboxes-tip="" data-side="below" data-leaving={leaving ? '' : undefined} style={place ? { top: place.top, left: place.left } : { visibility: 'hidden' }}>
      <span className="ib-ctip-arrow" data-side="up" style={place ? { left: place.arrow } : undefined} aria-hidden="true" />
      <h2 id={title}>{WORDS}</h2>
      <div className="ib-tc-acts">
        <button type="button" className="ib-tc-back" tabIndex={leaving ? -1 : undefined} onPointerDown={keep} onMouseDown={keep} onClick={leave}>Got it</button>
      </div>
    </div>
  );
}
