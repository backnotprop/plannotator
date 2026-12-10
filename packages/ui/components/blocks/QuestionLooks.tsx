/**
 * A question's things to look at (`ParsedQuestion.looks`, two or more `Shows:` lines; the owner's pick "B · Quiet
 * list", 2026-12-08): a quiet "Look at" list above the choices, one row each: a small mark for its kind, its name,
 * then the reason in grey, wrapped so it is read in full (the name above it in a narrow card, beside it in a wide
 * one); a 44 px row on a touch screen.
 *
 * A row opens its thing the way its link would: a picture in the card's own picture viewer, a file through the
 * host's link resolver (the Inbox: beside the thread), a web address (a pull request, an issue) in a new tab. A host
 * may open it itself (`QuestionLooksHost.open`: Decision mode's viewer beside the question) and says which one is
 * open (`openIndex`), marked as the open row.
 */
import React, { createContext, useContext } from 'react';
import type { QuestionShows } from '@plannotator/core/question-block';
import { Icon, type IconName } from '../inbox-thread/icons';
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

export const LOOK_KIND_ICON: Record<LookKind, IconName> = { picture: 'frame', recording: 'film', log: 'terminal', pr: 'pullRequest', web: 'link', code: 'code', file: 'doc' };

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
}

const ROW =
  '-mx-1.5 flex min-h-8 w-[calc(100%+0.75rem)] min-w-0 items-center gap-2.5 rounded-md border-0 px-1.5 py-1 text-left no-underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-ring pointer-coarse:min-h-11';
const ROW_OPEN = 'bg-[var(--ib-sel,var(--muted))] hover:bg-[var(--ib-sel-hover,var(--muted))]';

export function QuestionLooks({ looks, pictureSrc, onImageClick }: QuestionLooksProps) {
  const host = useContext(QuestionLooksHost);
  const resolveLink = useLocalLinkResolver();
  const matchLink = useLocalLinkMatch();
  const openIndex = host?.openIndex?.(looks) ?? null;
  return (
    <div className="annotation-exclude mt-2" data-pinpoint-ignore="" data-question-looks="">
      <p className="m-0 mb-0.5 text-[12.5px] text-muted-foreground">Look at</p>
      <ul className="m-0 grid list-none p-0">
        {looks.map((look, index) => {
          const kind = lookKindOf(look.src);
          const open = openIndex === index;
          // The kind mark sits on the first line (a long reason wraps below it); the group centres in a tall touch row.
          const words = (
            <span className="flex min-w-0 flex-1 items-start gap-2.5">
              <span className="inline-flex h-[17.5px] w-5 shrink-0 items-center justify-center text-muted-foreground" aria-hidden="true">
                <Icon name={LOOK_KIND_ICON[kind]} size={14} />
              </span>
              <span className="flex min-w-0 flex-1 flex-col @min-[520px]/qcard:flex-row @min-[520px]/qcard:items-baseline @min-[520px]/qcard:gap-2">
                <span className="min-w-0 max-w-full shrink-0 truncate text-[13px] font-medium leading-[1.35] text-foreground @min-[520px]/qcard:max-w-[45%]">{lookName(look)}</span>
                {/* The reason wraps: every word the asker wrote can be read here, never cut. Plain words, never a link inside the row. */}
                {look.why && <span className="min-w-0 text-[12.5px] leading-[1.35] text-muted-foreground [overflow-wrap:anywhere]" data-question-look-why="">{plainReason(look.why)}</span>}
              </span>
            </span>
          );
          const cls = `${ROW} ${open ? ROW_OPEN : 'bg-transparent hover:bg-muted'}`;
          const picture = lookIsPicture(look) ? pictureSrc(look.src) : null;
          const resolved = !WEB_RE.test(look.src) && resolveLink && matchLink(look.src) ? resolveLink(look.src) : null;
          const hostOpen = host?.open?.(index, looks) ?? null;
          const opensHere = hostOpen !== null;
          let row: React.ReactNode;
          if (WEB_RE.test(look.src) && !opensHere) {
            row = (
              <a href={look.src} target="_blank" rel="noopener noreferrer" className={cls} data-question-look={kind}>
                {words}
              </a>
            );
          } else if (!opensHere && !(picture && onImageClick) && resolved?.kind !== 'open') {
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
              else if (picture && onImageClick) onImageClick(picture, lookName(look));
              else if (resolved?.kind === 'open') resolved.open();
            };
            row = (
              <button type="button" onClick={press} aria-current={open ? 'true' : undefined} className={cls} data-question-look={kind}>
                {words}
              </button>
            );
          }
          return (
            <li key={index} className="min-w-0">
              {row}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
