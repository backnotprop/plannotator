/**
 * The pictures and recordings a question shows (`Shows:`), drawn under its first paragraph and above its choices, so
 * the person sees the thing before they are asked (owner's pick "One large", 2026-12-18). One picture large in a 16:10
 * frame, every caption beside it; a caption brings its picture up. Files, logs and links stay under "Based on".
 */
import React, { createContext, Fragment, useContext, useState } from 'react';
import { createPortal } from 'react-dom';
import type { QuestionShows } from '@plannotator/core/question-block';
import { FilmIcon } from '../video-timeline/icons';
import { lookIsPicture, lookKindOf, lookName, plainReason, QuestionLooksHost } from './QuestionLooks';

export interface QuestionSeenItem { look: QuestionShows; index: number; url: string; clip: boolean }

interface Props {
  items: readonly QuestionSeenItem[];
  /** Every look of the card, as "Based on" would have listed them: the host opens one by its place here. */
  looks: readonly QuestionShows[];
  /** The question's prompt: names the list of captions. */
  labelledBy: string;
  onImageClick?: (url: string, alt: string) => void;
  /** A picture that will not load leaves the frame and becomes its row under "Based on". */
  onFailed?: (url: string) => void;
}

// The whole picture inside its frame, never cut: set here because the host sizes pictures by their own width.
const FIT: React.CSSProperties = { position: 'absolute', inset: 0, width: '100%', height: '100%', maxWidth: 'none', maxHeight: 'none', aspectRatio: 'auto', objectFit: 'contain', objectPosition: 'center' };
// The picture's column: as wide as a 16:10 picture of the height the window leaves, so the choices stay on screen.
const STAGE = 'min(63%, calc(clamp(200px, 100vh - 640px, 340px) * 1.6))';
const LAYER = 'absolute inset-0 block border-0 bg-transparent p-0 transition-opacity duration-150 ease-out motion-reduce:transition-none';

type Settled = ReadonlyMap<string, 'ok' | 'failed'>;

/**
 * A host's own place for the pictures (the Inbox's enlarged question): the frame is drawn in `el`, as large as the
 * host makes it, and the captions in `list` (the card keeps them without one). `at`: the picture up first, by its
 * place among the pictures.
 * No provider (the default): the card draws exactly as before.
 */
export const QuestionSeenStage = createContext<{ el: HTMLElement; list?: HTMLElement; at?: number } | null>(null);

export function QuestionSeen({ items, looks, labelledBy, onImageClick, onFailed }: Props) {
  const host = useContext(QuestionLooksHost);
  const stage = useContext(QuestionSeenStage);
  // By place in `looks`, so a picture that fails and leaves `items` moves no other caption. `want`: the caption pressed.
  // `last`: the picture on screen when it was pressed, kept until `want` has decoded.
  const [want, setWant] = useState((items[stage?.at ?? 0] ?? items[0]!).index);
  const [last, setLast] = useState((items[stage?.at ?? 0] ?? items[0]!).index);
  const [settled, setSettled] = useState<Settled>(() => new Map());
  const at = (index: number) => items.find((item) => item.index === index) ?? items[0]!;
  const wanted = at(want).index;
  const shownIndex = settled.has(at(want).url) ? wanted : at(last).index;
  const settle = (url: string, how: 'ok' | 'failed') => { setSettled((was) => (was.has(url) ? was : new Map(was).set(url, how))); if (how === 'failed') onFailed?.(url); };
  const press = (index: number) => { setLast(shownIndex); setWant(index); };
  const openOf = (item: QuestionSeenItem) => host?.open?.(item.index, looks) ?? (item.clip || !onImageClick ? null : () => onImageClick(item.url, lookName(item.look)));

  const layer = (index: number) => {
    const item = at(index);
    const on = index === shownIndex && settled.get(item.url) === 'ok';
    const style = { opacity: on ? 1 : 0 };
    const cls = `${LAYER} ${on ? '' : 'pointer-events-none'}`;
    if (settled.get(item.url) === 'failed') return null;
    if (item.clip) {
      const open = on ? openOf(item) : null;
      return (
        <Fragment key={item.index}>
        <video src={`${item.url}#t=${item.look.at ?? 0.1}`} playsInline preload="metadata" controls={on} className={cls} style={{ ...FIT, ...style }} aria-label={lookName(item.look)}
          onLoadedData={() => settle(item.url, 'ok')} onError={() => settle(item.url, 'failed')} />
        {open && (
          <button type="button" onClick={open} aria-label={`Open ${lookName(item.look)}`} data-question-seen-open="" data-question-look-at={item.index}
            className="absolute right-2 top-2 flex size-8 cursor-pointer items-center justify-center rounded-md border-0 bg-black/55 text-white hover:bg-black/75 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring pointer-coarse:size-11">
            <FilmIcon name="expand" />
          </button>
        )}
        </Fragment>
      );
    }
    const img = (
      <img src={item.url} alt={lookName(item.look)} decoding="async" draggable={false} className="block" style={FIT}
        onLoad={(e) => { const url = item.url; Promise.resolve(e.currentTarget.decode?.()).catch(() => {}).finally(() => settle(url, 'ok')); }}
        onError={() => settle(item.url, 'failed')} />
    );
    const open = openOf(item);
    return open
      ? <button key={item.index} type="button" onClick={open} tabIndex={on ? 0 : -1} className={`${cls} cursor-zoom-in rounded-[8px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring`} style={style} data-question-seen-open="" data-question-look-at={item.index}>{img}</button>
      : <span key={item.index} className={cls} style={style}>{img}</span>;
  };

  const caption = (item: QuestionSeenItem) => (
    <span className="flex min-w-0 flex-col">
      <span className="min-w-0 text-[13px] font-medium leading-[1.35] text-foreground [overflow-wrap:anywhere]">{lookName(item.look)}</span>
      {item.look.why && <span className="min-w-0 text-[12px] leading-[1.35] text-muted-foreground [overflow-wrap:anywhere]">{plainReason(item.look.why)}</span>}
    </span>
  );
  const shownOk = settled.get(at(shownIndex).url) === 'ok';
  // The picture leaving stays under the one arriving until it has faded out: no blank frame between them.
  const layers = [...new Set([at(last).index, wanted])];
  const frame = (
    <div className={`relative aspect-[16/10] w-full overflow-hidden rounded-[8px] transition-colors duration-150 motion-reduce:transition-none ${shownOk ? 'bg-transparent' : 'bg-[color-mix(in_oklab,var(--foreground)_5%,transparent)]'}`} data-question-seen-frame="">
      {layers.map(layer)}
    </div>
  );
  const one = items.length === 1;
  const list = one ? null : (
    <div className="relative min-h-0 min-w-0">
      <ul aria-labelledby={labelledBy} className="m-0 flex max-h-[13.75rem] min-w-0 list-none flex-col gap-0.5 overflow-y-auto p-0 @min-[520px]/qcard:overscroll-contain @min-[520px]/qcard:absolute @min-[520px]/qcard:inset-0 @min-[520px]/qcard:max-h-none" data-question-seen-list="">
        {items.map((item) => (
          <li key={item.index} className="min-w-0">
            <button type="button" onClick={() => press(item.index)} aria-current={item.index === wanted ? 'true' : undefined} data-question-seen-pick=""
              className={`flex w-full min-w-0 cursor-pointer items-start rounded-md border-0 px-2 py-1.5 text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring pointer-coarse:min-h-11 ${item.index === wanted ? 'bg-[var(--ib-sel,var(--muted))]' : 'bg-transparent hover:bg-muted'}`}>
              {caption(item)}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
  if (stage) {
    const words = one ? caption(items[0]!) : list;
    return <div className={stage.list ? 'hidden' : 'annotation-exclude mb-4 mt-3'} data-pinpoint-ignore="" data-question-seen="" data-question-seen-staged="">{createPortal(frame, stage.el)}{stage.list ? createPortal(words, stage.list) : words}</div>;
  }
  return (
    <div className={`annotation-exclude mb-4 mt-3 grid gap-x-3 gap-y-2 ${one ? '' : '@min-[520px]/qcard:grid-cols-[var(--q-seen-w)_minmax(0,1fr)]'}`} style={{ '--q-seen-w': STAGE } as React.CSSProperties} data-pinpoint-ignore="" data-question-seen="">
      <div className={`min-w-0 ${one ? '@min-[520px]/qcard:w-[var(--q-seen-w)]' : ''}`}>{frame}</div>
      {one ? <div className="@min-[520px]/qcard:w-[var(--q-seen-w)]">{caption(items[0]!)}</div> : list}
    </div>
  );
}

/**
 * Which of the card's things go above the choices: every picture and recording with an address; none on a card with
 * picture choices (`on` false), whose pictures are the choices. A picture the card already knows failed stays a row below.
 */
export function questionSeen(looks: readonly QuestionShows[] | null, on: boolean, src: (src: string) => string | null) {
  const seen: QuestionSeenItem[] = [];
  if (on) looks?.forEach((look, index) => {
    const clip = lookKindOf(look.src) === 'recording';
    const url = clip || lookIsPicture(look) ? src(look.src) : null;
    if (url) seen.push({ look, index, url, clip });
  });
  const skip = seen.length ? new Set(seen.map((item) => item.index)) : undefined;
  return { seen, skip, below: skip && looks ? looks.filter((_, index) => !skip.has(index)) : looks };
}

/** The context split where the pictures go: under its first paragraph, unless it opens with a list, heading, quote, table, fence or picture. */
export function seenContext(context: string | null | undefined, on: boolean): [string | null, string | null | undefined] {
  if (!on || !context || /^\s*(?:[-*#|>]|\d+\.|```|!\[)/.test(context)) return [null, context];
  const at = context.indexOf('\n\n');
  return at > 0 ? [context.slice(0, at), context.slice(at).trim()] : [context, null];
}
