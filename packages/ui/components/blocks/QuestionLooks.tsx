/**
 * A question's things to look at (`ParsedQuestion.looks`, every `Shows:` line). In the grouped card (the owner's
 * pick "A · Stakes, then choices", 2026-12-09, which took the round-2 previews) they sit under "Based on": each a
 * small real preview of a picture, or its kind's icon in a tile of the same size, with its name and the reason in
 * grey beside it, wrapped so it is read in full; two to a row from 520 px of card; a 44 px row on a touch screen.
 *
 * A row opens its thing the way its link would: a picture in the card's own picture viewer, a file through the
 * host's link resolver (the Inbox: beside the thread), a web address (a pull request, an issue) in a new tab. A host
 * may open it itself (`QuestionLooksHost.open`: Decision mode's viewer beside the question) and says which one is
 * open (`openIndex`), marked as the open row.
 */
import React, { createContext, useContext, useState } from 'react';
import type { QuestionShows } from '@plannotator/core/question-block';
import { PlanIcon, type PlanIconName } from '../inbox-thread/planIcons';
import { Tip } from '../inbox-thread/Tip';
import { useLocalLinkMatch, useLocalLinkResolver } from '../LocalLinkContext';

export interface QuestionLooksHostValue {
  /**
   * The host's own way to open thing `index` of `looks` (Decision mode: its viewer beside the question), or null
   * when the host does not open that one: the row then opens the way its link or picture would.
   */
  open?: (index: number, looks: readonly QuestionShows[]) => (() => void) | null;
  /** The thing open beside the question now, by its place in `looks`; null for none. */
  openIndex?: (looks: readonly QuestionShows[]) => number | null;
}
export const QuestionLooksHost = createContext<QuestionLooksHostValue | null>(null);

/**
 * True: the first thing, when it is a picture or a recording, is marked `data-question-look-lead` for the host's CSS to
 * draw large, a recording with its first frame. Off by default, so a card draws as it always did.
 */
export const QuestionLooksLead = createContext(false);

export type LookKind = 'picture' | 'recording' | 'log' | 'pr' | 'web' | 'code' | 'file';

const WEB_RE = /^https?:\/\//i;

/** What a thing is, from its address: its row's mark and the viewer it opens in. */
export function lookKindOf(src: string): LookKind {
  const s = src.toLowerCase().split(/[?#]/)[0]!;
  if (WEB_RE.test(s)) return /\/(?:pull|pulls|issues|merge_requests)\/\d+/.test(s) ? 'pr' : 'web';
  if (/\.(?:png|jpe?g|gif|webp|avif|svg)$/.test(s)) return 'picture';
  if (/\.(?:mp4|mov|webm|m4v)$/.test(s)) return 'recording';
  if (/\.(?:log|txt|out)$/.test(s)) return 'log';
  if (/\.(?:diff|patch|[cm]?[jt]sx?|py|rb|go|rs|swift|kt|java|c|h|cpp|cs|sh|json|ya?ml|toml|css|sql)$/.test(s)) return 'code';
  return 'file';
}

/**
 * A thing that is a picture: written as one (`![alt](src)`) and not, by its address, a recording, a log or code.
 * `![clip](a.mp4)` is a recording however it is written.
 */
export function lookIsPicture(look: QuestionShows): boolean {
  if (look.kind !== 'image') return false;
  const kind = lookKindOf(look.src);
  return kind === 'picture' || kind === 'file' || kind === 'web';
}

/** A reason as plain words: a link or picture in it reads as its text, its marks (`**`, `` ` ``) go. Never a link in a row. */
export function plainReason(text: string): string {
  return text
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/(\*\*|__|`)(.+?)\1/g, '$2')
    .replace(/<((?:https?:\/\/|mailto:)[^>\s]+)>/gi, '$1');
}

export const LOOK_KIND_ICON: Record<LookKind, PlanIconName> = { picture: 'frame', recording: 'film', log: 'terminal', pr: 'pullRequest', web: 'link', code: 'code', file: 'doc' };

/** A thing's name: its label as written, else the last part of its address. */
export function lookName(look: QuestionShows): string {
  if (look.label) return look.label;
  const bare = look.src.split(/[?#]/)[0]!.replace(/\/+$/, '');
  return bare.slice(bare.lastIndexOf('/') + 1) || look.src;
}

interface QuestionLooksProps {
  looks: readonly QuestionShows[];
  /** The card's own address for a picture (`![alt](src)`), null when it has none to show. */
  pictureSrc: (src: string) => string | null;
  /** The card's picture viewer. */
  onImageClick?: (url: string, alt: string) => void;
  /**
   * The card's inline markdown: with no host link resolver (`LocalLinkContext`), a file's name is drawn as its
   * markdown link, as the `Shows` chip always drew it, so the card's own link handling still opens it.
   */
  renderLink?: (markdown: string) => React.ReactNode;
  /** Places in `looks` drawn elsewhere (the pictures above the choices): no row, but the host still opens by place. */
  skip?: ReadonlySet<number>;
}

const ROW =
  '-mx-1.5 flex min-h-8 w-[calc(100%+0.75rem)] min-w-0 items-center gap-2.5 rounded-md border-0 px-1.5 py-1 text-left no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring pointer-coarse:min-h-11';
const ROW_OPEN = 'bg-[var(--ib-sel,var(--muted))] hover:bg-[var(--ib-sel-hover,var(--muted))]';

// A preview's frame: 60 × 38, 6 px corners, a hairline. A picture fills it; any other thing is its kind's icon.
const PREVIEW = 'inline-flex h-[38px] w-[60px] shrink-0 items-center justify-center overflow-hidden rounded-[6px]';
const PREVIEW_EDGE: React.CSSProperties = { boxShadow: '0 0 0 0.5px color-mix(in oklab, var(--foreground) 18%, transparent)' };

/**
 * The things to look at, under the card's "Based on": each a small real preview (a picture) or a kind icon of the
 * same size, with its name and the agent's reason beside it. Two to a row from 520 px of card, one below.
 */
export function QuestionLooks({ looks, pictureSrc, onImageClick, renderLink, skip }: QuestionLooksProps) {
  const host = useContext(QuestionLooksHost);
  const leads = useContext(QuestionLooksLead);
  const resolveLink = useLocalLinkResolver();
  const matchLink = useLocalLinkMatch();
  const [failed, setFailed] = useState<ReadonlySet<string>>(() => new Set());
  const openIndex = host?.openIndex?.(looks) ?? null;
  return (
    <div className="annotation-exclude mt-1.5" data-pinpoint-ignore="" data-question-looks="">
      <ul className="m-0 grid list-none gap-x-4 gap-y-0.5 p-0 @min-[520px]/qcard:grid-cols-2">
        {looks.map((look, index) => {
          if (skip?.has(index)) return null;
          const kind = lookKindOf(look.src);
          const open = openIndex === index;
          const picture = lookIsPicture(look) ? pictureSrc(look.src) : null;
          const shown = picture && !failed.has(picture) ? picture : null;
          const clip = leads && index === 0 && kind === 'recording' ? pictureSrc(look.src) : null;
          const playable = clip && !failed.has(clip) ? clip : null;
          const lead = leads && index === 0 && !!(shown || playable);
          const hostOpen = host?.open?.(index, looks) ?? null;
          const opensHere = hostOpen !== null;
          // A file with no host to resolve it: its name is its markdown link (the card's own link handling).
          const asLink = look.kind === 'link' && !WEB_RE.test(look.src) && !resolveLink && !opensHere && !!renderLink;
          const words = (
            <span className="flex min-w-0 flex-1 items-center gap-2.5">
              {shown ? (
                <span className={PREVIEW} style={PREVIEW_EDGE} data-question-look-preview="">
                  <img src={shown} alt="" loading="lazy" decoding="async" draggable={false} className="h-full w-full object-cover" onError={() => setFailed((was) => new Set(was).add(shown))} />
                </span>
              ) : playable ? (
                <span className={PREVIEW} style={PREVIEW_EDGE} data-question-look-preview="">
                  <video src={`${playable}#t=0.1`} muted playsInline preload="metadata" className="h-full w-full object-cover" onError={() => setFailed((was) => new Set(was).add(playable))} />
                </span>
              ) : (
                <span className={`${PREVIEW} bg-muted text-muted-foreground`} style={PREVIEW_EDGE} aria-hidden="true" data-question-look-tile="">
                  <PlanIcon name={LOOK_KIND_ICON[kind]} size={16} />
                </span>
              )}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="min-w-0 max-w-full truncate text-[13px] font-medium leading-[1.35] text-foreground">
                  {asLink ? renderLink!(`[${lookName(look)}](${look.src})`) : lookName(look)}
                </span>
                {/* The reason wraps: every word the asker wrote can be read here, never cut. Plain words, never a link inside the row. */}
                {look.why && <span className="min-w-0 text-[12px] leading-[1.35] text-muted-foreground [overflow-wrap:anywhere]" data-question-look-why="">{plainReason(look.why)}</span>}
              </span>
            </span>
          );
          const cls = `${ROW} ${open ? ROW_OPEN : 'bg-transparent hover:bg-muted'}`;
          const resolved = !WEB_RE.test(look.src) && resolveLink && matchLink(look.src) ? resolveLink(look.src) : null;
          let row: React.ReactNode;
          if (asLink) {
            row = (
              <span className={`${ROW} bg-transparent`} data-question-look={kind}>
                {words}
              </span>
            );
          } else if (WEB_RE.test(look.src) && !opensHere) {
            row = (
              <a href={look.src} target="_blank" rel="noopener noreferrer" className={cls} data-question-look={kind}>
                {words}
              </a>
            );
          } else if (!opensHere && !(shown && onImageClick) && resolved?.kind !== 'open') {
            // Nothing to open (not attached, or no link the card can follow): plain words, never a dead button.
            const inert = (
              <span className={`${ROW} bg-transparent`} data-question-look={kind} data-question-look-unavailable="">
                {words}
              </span>
            );
            row = resolved?.kind === 'unavailable' ? <Tip content={resolved.title}>{inert}</Tip> : inert;
          } else {
            const press = () => {
              if (hostOpen) hostOpen();
              else if (shown && onImageClick) onImageClick(shown, lookName(look));
              else if (resolved?.kind === 'open') resolved.open();
            };
            row = (
              <button type="button" onClick={press} aria-current={open ? 'true' : undefined} className={cls} data-question-look={kind}>
                {words}
              </button>
            );
          }
          return (
            <li key={index} className="min-w-0" data-question-look-lead={lead ? "" : undefined} data-question-look-at={index}>
              {row}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
