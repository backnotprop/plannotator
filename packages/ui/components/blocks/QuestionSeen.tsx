/**
 * PROPOSAL, never merged as is: the pictures and recordings a question is about (`Shows:`), drawn above its choices
 * so the person sees the thing before they are asked. Switched by a word on `<html data-card>`: `row` (every picture
 * side by side, its caption under it) or `pager` (one large picture, every caption listed beside it; a caption
 * brings its picture up). Files, logs and links stay under "Based on".
 */
import React, { useContext, useState } from 'react';
import type { QuestionShows } from '@plannotator/core/question-block';
import { lookKindOf, lookName, plainReason, QuestionLooksHost } from './QuestionLooks';

export type QuestionSeenMode = 'row' | 'pager';

export function questionSeenMode(): QuestionSeenMode | null {
  const word = typeof document === 'undefined' ? null : document.documentElement.getAttribute('data-card');
  return word === 'row' || word === 'pager' ? word : null;
}

export interface QuestionSeenItem { look: QuestionShows; index: number; url: string; clip: boolean }

interface Props {
  mode: QuestionSeenMode;
  items: readonly QuestionSeenItem[];
  /** Every look of the card, as "Based on" would have listed them: the host opens one by its place here. */
  looks: readonly QuestionShows[];
  onImageClick?: (url: string, alt: string) => void;
}

// The whole picture inside its frame, never cut: set here because the host sizes pictures by their own width.
const FIT: React.CSSProperties = { position: 'absolute', inset: 0, width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', aspectRatio: 'auto', objectFit: 'contain', objectPosition: 'left top' };
// The pager's picture column: as wide as a 16:10 picture of the height the window leaves, so nothing is cut or empty.
const STAGE = 'min(63%, calc(clamp(200px, 100vh - 640px, 340px) * 1.6))';
const FRAME = 'relative block w-full cursor-zoom-in overflow-hidden rounded-[8px] border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring';

export function QuestionSeen({ mode, items, looks, onImageClick }: Props) {
  const host = useContext(QuestionLooksHost);
  const [at, setAt] = useState(0);
  const openOf = (item: QuestionSeenItem) => host?.open?.(item.index, looks) ?? (item.clip || !onImageClick ? null : () => onImageClick(item.url, lookName(item.look)));
  const media = (item: QuestionSeenItem, play: boolean) => item.clip
    ? <video src={`${item.url}#t=0.1`} muted playsInline preload="metadata" controls={play} className="block" style={FIT} />
    : <img src={item.url} alt={lookName(item.look)} decoding="async" draggable={false} className="block" style={FIT} />;
  const frame = (item: QuestionSeenItem, play: boolean, style: React.CSSProperties) => {
    const open = openOf(item);
    return open && !(play && item.clip)
      ? <button type="button" onClick={open} className={FRAME} style={style} aria-label={`Open ${lookName(item.look)}`} data-question-seen-picture="">{media(item, false)}</button>
      : <span className={FRAME.replace('cursor-zoom-in', '')} style={style} data-question-seen-picture="">{media(item, play)}</span>;
  };
  const caption = (item: QuestionSeenItem) => (
    <span className="flex min-w-0 flex-col">
      <span className="min-w-0 text-[13px] font-medium leading-[1.35] text-foreground [overflow-wrap:anywhere]">{lookName(item.look)}</span>
      {item.look.why && <span className="min-w-0 text-[12px] leading-[1.35] text-muted-foreground [overflow-wrap:anywhere]">{plainReason(item.look.why)}</span>}
    </span>
  );
  if (mode === 'row' && items.length > 1) {
    return (
      <ul className="annotation-exclude m-0 mb-2.5 mt-2.5 grid snap-x list-none auto-cols-[78%] grid-flow-col gap-3 overflow-x-auto p-0 pb-1 @min-[520px]/qcard:grid-flow-row @min-[520px]/qcard:auto-cols-auto @min-[520px]/qcard:grid-cols-[repeat(var(--q-seen-n),minmax(0,1fr))] @min-[520px]/qcard:overflow-visible @min-[520px]/qcard:pb-0" style={{ '--q-seen-n': Math.min(items.length, 3) } as React.CSSProperties} data-pinpoint-ignore="" data-question-seen="row">
        {items.map((item) => (
          <li key={item.index} className="flex min-w-0 snap-start flex-col gap-1.5" data-question-seen-item="">
            {frame(item, false, { aspectRatio: '16 / 10' })}
            {caption(item)}
          </li>
        ))}
      </ul>
    );
  }
  const shown = items[Math.min(at, items.length - 1)]!;
  return (
    <div className="annotation-exclude mb-2.5 mt-2.5 grid gap-x-3 gap-y-2 @min-[520px]/qcard:grid-cols-[var(--q-seen-w)_minmax(0,1fr)]" style={{ '--q-seen-w': STAGE } as React.CSSProperties} data-pinpoint-ignore="" data-question-seen="pager">
      <div className="min-w-0" data-question-seen-stage="">{frame(shown, true, { aspectRatio: '16 / 10' })}</div>
      <ul className="m-0 flex min-w-0 list-none flex-col gap-0.5 p-0" data-question-seen-list="">
        {items.map((item, i) => (
          <li key={item.index} className="min-w-0">
            {items.length > 1 ? (
              <button type="button" onClick={() => setAt(i)} aria-current={i === at ? 'true' : undefined} data-question-seen-pick=""
                className={`flex w-full min-w-0 cursor-pointer items-start rounded-md border-0 px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring pointer-coarse:min-h-11 ${i === at ? 'bg-[var(--ib-sel,var(--muted))]' : 'bg-transparent hover:bg-muted'}`}>
                {caption(item)}
              </button>
            ) : <span className="flex min-w-0 py-0.5">{caption(item)}</span>}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A recording by its address. */
export const seenIsClip = (look: QuestionShows) => lookKindOf(look.src) === 'recording';
