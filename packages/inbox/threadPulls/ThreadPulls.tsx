/**
 * A thread's PRs in the window (approval "inbox-pr-binding", 2026-11-08; the
 * look: `.product/approved/inbox-pr-binding/approval.md`, round 2's pictures).
 *
 * - The row's mark (`RowPullsMark`): the state icon of the PR still in play,
 *   at the right end of the row, never a number: its words and card say how
 *   many. Inside the row's button, so it opens its card on
 *   a pointer's hover only; keyboard users hear the state in the row's name,
 *   and reach the card from the thread's button.
 * - The thread's button (`ThreadPullsButton`), left of the artifacts icon:
 *   the same icon, the count of PRs after it (several only), at the shapes icon's size. Hover or a click
 *   opens the card; a click keeps it open.
 * - The card (`PullsCard`): one PR is the existing hover card (RefCardView) as a
 *   recap, its comment count in its numbers; several are a list in the same
 *   surface, each stack base first and joined ("Stack of 3"), then the others
 *   under a divider with no heading, in the order they were added, each with
 *   its live state. Under it ONE row of actions (PullActions.tsx): the person
 *   adds a PR there (the row becomes the Add field) and removes one; a removal
 *   says so with Undo. On a phone (phone.ts) it opens as a bottom sheet, the
 *   width of the screen at its bottom edge; a tablet gets the card, as its
 *   ⋯ menus do.
 * - With Code review on, each open or draft PR that Reviews lists gets a
 *   review button (`pullReviewLinks`, its words `reviewLinkWords`): "Open
 *   review thread" to its review thread; with none yet, "Start a review", its
 *   page in Reviews where a review is started; in its own review thread, "Open
 *   in Reviews", its page there. One PR: the row's first action; several: a
 *   line under each PR's row. The row itself still goes to the forge.
 *
 * Nothing here has a keyboard shortcut.
 */

import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { InboxThreadPullsAnswer, InboxThreadPullsSummary, InboxThreadPullWire } from '@plannotator/core/inbox-types';
import { forgePullRefShort, parseForgeRefUrl, type ForgeRefCardResult } from '@plannotator/core/forge-ref-card';
import { FORGE_SPECS } from '@plannotator/core/forge-refs';
import { CopyLinkButton } from '@plannotator/ui/components/CopyLinkButton';
import { REF_CARD_CLOSE_MS, REF_CARD_DELAY_MS, RefCardView } from '@plannotator/ui/components/RefHoverCard';
import { forgetRefCard, loadRefCard } from '@plannotator/ui/utils/refCard';
import { cardProblem } from '@plannotator/core/problem-words';
import { PullProblems, pullProblems } from './PullProblems';
import { inboxApi, InboxHeldError } from '../api';
import { useHeldWrite } from '../components/heldWrite';
import { INBOX_UNREACHABLE } from '../toastError';
import { RefMarkIcon } from '../board/RefMark';
import { CountBadge, countBadgeText } from '../components/CountBadge';
import { formatCount } from '../format';
import { isPhone } from '../phone';
import { HostMark, Icon } from '../icons';
import { labelOfKey, pullExtras, pullHeadline, pullsHead, pullsMarkWords, pullStateWord, pullsSummaryOf, threadPullsBus, threadPullsOf, type PullReviewLink } from './model';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { heardPullCard, useShownWithLive } from './liveState';
import { OnePullActions, PullsActions, reviewLinkWords } from './PullActions';
import { Tip } from '../components/Tip';
import { selectableLink } from '../selectableLink';

const WIDTH = 400, LIST_WIDTH = 480;
const EDGE = 12;
const GAP = 6;

export const coarse = () => typeof matchMedia !== 'undefined' && matchMedia('(pointer: coarse)').matches;

/** The state icon with the count of PRs over its top-right corner (several PRs only): the shared CountBadge. `badge: false`, the icon alone (the thread bar's button carries the count as a number after it). */
export function PullsMarkIcon({ summary, size, badge = true }: { summary: InboxThreadPullsSummary; size: number; badge?: boolean }) {
  const counted = badge && summary.count > 1;
  return (
    <span className={counted ? 'ib-prc ib-cnt-host' : 'ib-prc'} data-pr-count={counted ? countBadgeText(summary.count) : undefined} data-state={summary.headline.state}>
      <RefMarkIcon kind="pr" state={summary.headline.state} size={size} />
      {counted && <CountBadge count={summary.count} />}
    </span>
  );
}

/**
 * A thread's PRs, read when `active` and again whenever a `thread_pull` line (or `event: thread-pulls`) names the
 * thread. A read is aborted when a newer one starts or `active` ends (the hover left, the thread closed), so an
 * unanswered read never holds one of the browser's few connections to the Inbox. `failed`: the last read got no
 * answer and nothing is known yet; the card says so instead of loading for ever.
 */
export function useThreadPulls(
  threadId: string,
  active: boolean,
  read: (threadId: string, signal?: AbortSignal, options?: { retry?: boolean }) => Promise<InboxThreadPullsAnswer> = inboxApi.threadPulls,
) {
  const [state, setState] = useState<{ thread: string; answer: InboxThreadPullsAnswer | null; failed: boolean }>({ thread: threadId, answer: null, failed: false });
  // The person's Try again is in flight (its button says so); what shows stays until it answers, so nothing flickers.
  const [retrying, setRetrying] = useState(false);
  const seq = useRef(0);
  const inFlight = useRef<AbortController | null>(null);
  const load = useCallback(
    (options?: { retry?: boolean }) => {
      const mine = ++seq.current;
      inFlight.current?.abort();
      const controller = new AbortController();
      inFlight.current = controller;
      // A new read: "Loading…" again until it answers.
      setState((now) => (now.failed ? { ...now, failed: false } : now));
      setRetrying(!!options?.retry);
      read(threadId, controller.signal, options?.retry ? { retry: true } : undefined)
        .then((answer) => {
          // Only the newest read lands.
          if (mine === seq.current) setState({ thread: threadId, answer, failed: false });
        })
        .catch(() => {
          // A read this hook aborted says nothing. A failed one keeps what shows; with nothing shown yet, the card says
          // so (hovering again, or the next event, reads again).
          if (mine !== seq.current || controller.signal.aborted) return;
          setState((now) => (now.thread === threadId && now.answer ? now : { thread: threadId, answer: null, failed: true }));
        })
        .finally(() => {
          if (inFlight.current === controller) inFlight.current = null;
          if (mine === seq.current) setRetrying(false);
        });
    },
    [threadId, read],
  );
  useEffect(() => {
    if (!active) return;
    load();
    const unsubscribe = threadPullsBus.subscribe((change) => {
      if (change === '*' || change === threadId) load();
    });
    return () => {
      unsubscribe();
      // The card closed (or the thread changed): its read is no longer wanted.
      seq.current++;
      inFlight.current?.abort();
      inFlight.current = null;
    };
  }, [active, threadId, load]);
  const answer = state.thread === threadId ? state.answer : null;
  const failed = state.thread === threadId && !answer && state.failed;
  return {
    answer,
    failed,
    retrying,
    setAnswer: (next: InboxThreadPullsAnswer) => setState({ thread: threadId, answer: next, failed: false }),
    reload: () => load(),
    retry: () => load({ retry: true }),
  };
}

/**
 * The card's open state and its pointer rules: a hover rests REF_CARD_DELAY_MS; once open, the card closes
 * REF_CARD_CLOSE_MS after the pointer MOVES off both the mark and the card, or leaves the window. A leave the pointer
 * did not make (the list shifted the row from under a resting pointer: a banner or a line drawn above it) closes
 * nothing: nothing closes under the person.
 */
function usePopover() {
  const [open, setOpen] = useState<{ anchor: HTMLElement; sheet: boolean; pinned: boolean } | null>(null);
  const openTimer = useRef<number | null>(null);
  const closeTimer = useRef<number | null>(null);
  const clear = () => {
    if (openTimer.current !== null) window.clearTimeout(openTimer.current);
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    openTimer.current = closeTimer.current = null;
  };
  useEffect(() => clear, []);
  const scheduleClose = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = window.setTimeout(() => setOpen((now) => (now && !now.pinned && !now.sheet ? null : now)), REF_CARD_CLOSE_MS);
  };
  const keep = () => {
    if (closeTimer.current !== null) window.clearTimeout(closeTimer.current);
    closeTimer.current = null;
  };
  // While a hover card is open, where the pointer moves decides: over the mark or the card keeps it, anywhere else
  // closes it; leaving the window closes it too.
  const hovering = !!open && !open.pinned && !open.sheet;
  const anchor = open?.anchor ?? null;
  useEffect(() => {
    if (!hovering || !anchor) return;
    const onMove = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const t = e.target instanceof Element ? e.target : null;
      if (t && (anchor.contains(t) || t.closest('[data-pr-popover]'))) keep();
      else if (closeTimer.current === null) scheduleClose();
    };
    const onOut = (e: PointerEvent) => {
      if (e.pointerType !== 'touch' && e.relatedTarget === null) scheduleClose();
    };
    window.addEventListener('pointermove', onMove, { passive: true });
    document.documentElement.addEventListener('pointerout', onOut);
    return () => {
      window.removeEventListener('pointermove', onMove);
      document.documentElement.removeEventListener('pointerout', onOut);
    };
    // scheduleClose and keep only touch refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hovering, anchor]);
  const hover = {
    onPointerEnter: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch' || coarse()) return;
      const el = e.currentTarget;
      clear();
      openTimer.current = window.setTimeout(() => setOpen((now) => now ?? { anchor: el, sheet: false, pinned: false }), REF_CARD_DELAY_MS);
    },
    onPointerLeave: (e: React.PointerEvent<HTMLElement>) => {
      if (e.pointerType === 'touch' || coarse()) return;
      // Not open yet: the hover did not rest, nothing opens. Open: the pointer's next move decides (above).
      if (openTimer.current !== null) window.clearTimeout(openTimer.current);
      openTimer.current = null;
    },
  };
  const cardHover = {
    onPointerEnter: keep,
    onPointerLeave: () => undefined,
  };
  const close = () => {
    clear();
    setOpen(null);
  };
  return { open, setOpen, hover, cardHover, close };
}

/** The floating card (or the sheet), beside its anchor: below and right-aligned, above when there is no room. */
export function PullsPopover({ anchor, sheet, label, onClose, cardHover, width = WIDTH, children }: { anchor: HTMLElement; sheet: boolean; width?: number; label: string; onClose: (restoreFocus?: boolean) => void; cardHover: ReturnType<typeof usePopover>['cardHover']; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (sheet) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const h = ref.current?.offsetHeight ?? 200;
      const w = Math.min(width, window.innerWidth - EDGE * 2);
      const left = Math.max(EDGE, Math.min(r.right - w, window.innerWidth - w - EDGE));
      let top = r.bottom + GAP;
      if (top + h > window.innerHeight - EDGE) top = Math.max(EDGE, r.top - GAP - h);
      setPos({ left, top });
    };
    place();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
    if (ref.current) observer?.observe(ref.current);
    // The card stays with its row when the list moves it (a banner or a line drawn above): checked each frame while open.
    let last = `${anchor.getBoundingClientRect().top},${anchor.getBoundingClientRect().right}`;
    let frame = requestAnimationFrame(function follow() {
      const r = anchor.getBoundingClientRect();
      const now = `${r.top},${r.right}`;
      if (now !== last) {
        last = now;
        place();
      }
      frame = requestAnimationFrame(follow);
    });
    return () => {
      observer?.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [anchor, sheet, width]);
  // Escape closes (focus back on the anchor), and so do a press outside, a scroll outside and a resize. A part of the
  // card that answers Escape itself (a menu of its row, the Add field opened from the row) keeps it: it closes only
  // that part.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isImeCompositionKey(e)) return;
      if (e.target instanceof Element && e.target.closest('[data-pr-popover-part]')) return;
      e.preventDefault();
      e.stopPropagation();
      onClose(true);
    };
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.contains(t)) return;
      // The sheet's scrim closes it on its click (below), not on the press: closed on the press, the touch's click
      // would land on what was under the scrim (the thread header's Back, a link), as BottomSheet.tsx says.
      if (t instanceof Element && t.closest('[data-pr-scrim]')) return;
      onClose();
    };
    const onScroll = (e: Event) => {
      if (!sheet && !ref.current?.contains(e.target as Node)) onClose();
    };
    const onResize = () => onClose();
    window.addEventListener('keydown', onKey, true);
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [anchor, onClose, sheet]);
  // Inside a row's button the card's clicks and keys must never reach the row (it would open the thread).
  const stop = (e: React.SyntheticEvent) => e.stopPropagation();
  const surface = (
    <div
      ref={ref}
      id={`ib-prpop-${id.replace(/[^A-Za-z0-9_-]/g, '')}`}
      role="dialog"
      aria-label={label}
      className={`ib-prpop fixed z-[120] flex flex-col overflow-hidden border border-border bg-popover text-popover-foreground shadow-2xl ${sheet ? 'ib-prpop-sheet' : 'rounded-xl'}`}
      data-pr-popover=""
      data-sheet={sheet ? '' : undefined}
      style={sheet ? undefined : { width: Math.min(width, window.innerWidth - EDGE * 2), left: pos?.left ?? -9999, top: pos?.top ?? -9999, maxHeight: 'min(560px, calc(100dvh - 24px))' }}
      onPointerEnter={cardHover.onPointerEnter}
      onPointerLeave={cardHover.onPointerLeave}
      onClick={stop}
      onPointerDown={stop}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') e.stopPropagation();
      }}
    >
      {sheet && <div aria-hidden="true" className="ib-prpop-grab" />}
      {children}
    </div>
  );
  return createPortal(
    sheet ? (
      <>
        <div
          className="ib-prpop-scrim"
          data-pr-scrim=""
          onClick={(e) => {
            e.stopPropagation();
            onClose();
          }}
        />
        {surface}
      </>
    ) : (
      surface
    ),
    anchor.closest<HTMLElement>('dialog[open], .pn-inbox') ?? document.body,
  );
}

/**
 * One PR: the full hover card when the forge answers (its loading state meanwhile); else (no gh or glab, signed
 * out, a phone) the list's row from what the Inbox knows, never a card that makes up a description or comments.
 */
function OnePull({ pull, sheet, onClose, onRetry, retrying, touch = sheet }: { pull: InboxThreadPullWire; sheet: boolean; onClose: () => void; onRetry?: () => void; retrying?: boolean; /** Thumb-sized problem actions (a phone's sheet), even where the card itself draws as on a computer. */ touch?: boolean }) {
  const target = parseForgeRefUrl(pull.url);
  const [result, setResult] = useState<ForgeRefCardResult | null | undefined>(undefined);
  const problemCode = pull.problem?.code ?? null;
  const lastCode = useRef(problemCode);
  useEffect(() => {
    if (!target) return;
    // The PR's problem changed (signed in since, a Try again): a failure kept for this ref is asked again.
    if (lastCode.current !== problemCode) forgetRefCard(target);
    lastCode.current = problemCode;
    let live = true;
    loadRefCard(pull.url, target)
      .then((answer) => {
        heardPullCard(pull.pull, answer);
        if (live) setResult(answer);
      })
      .catch(() => live && setResult(null));
    return () => {
      live = false;
    };
    // The card is per PR; its url says which.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pull.url, problemCode]);
  // The full card once the forge answers. While it loads, its skeleton, unless the Inbox already knows why the PR
  // can't be read: then what is known and why show at once, never a skeleton that turns into a failure. A recap: its
  // actions (Open review thread, Open on GitHub, …) are the card's row under it.
  if (target && (result?.ok || (result === undefined && !pull.problem))) {
    return <RefCardView target={target} href={pull.url} result={result} sheet={sheet} onClose={onClose} recap />;
  }
  const problem = pull.problem ?? (target ? cardProblem(result, target) : null);
  return (
    <>
      <PullsList answer={{ pulls: [pull], groups: [{ kind: 'related', pulls: [pull.pull] }], removed: [] }} />
      <PullProblems problems={problem ? [{ problem, pull }] : []} onRetry={onRetry} retrying={retrying} touch={touch} linked={pull.url} />
    </>
  );
}

/** How the card names a PR whose title is not known yet, and in Remove: short, never the URL (`forgePullRefShort`). */
function shortOf(pull: InboxThreadPullWire): string {
  const at = pull.repo.lastIndexOf('/');
  if (!pull.host || at <= 0 || !pull.number) return pull.ref;
  return forgePullRefShort({ platform: pull.platform, host: pull.host, owner: pull.repo.slice(0, at), repo: pull.repo.slice(at + 1), number: pull.number });
}

/**
 * Decisions post on GitHub and GitLab PRs only: the server refuses a Bitbucket or Forgejo one (`forge_unsupported`), so
 * no Post decisions button or menu row is offered for it.
 */
export function canPostDecisionsOn(pull: Pick<InboxThreadPullWire, 'platform'>): boolean {
  return pull.platform === 'github' || pull.platform === 'gitlab';
}

/**
 * The thread header's PR list only (Code review on, this machine's thread): `linkOf` says where each row's "Open
 * review thread" goes (`pullReviewLinks`, given the thread the list is in), `onOpen` goes there.
 */
interface PullReviewLinks {
  linkOf: (pull: InboxThreadPullWire) => PullReviewLink | null;
  onOpen: (link: PullReviewLink) => void;
}

/** What the thread's button is given for those links: `here` is its own thread. */
export interface ThreadPullReview {
  linkOf: (pull: InboxThreadPullWire, here: string) => PullReviewLink | null;
  onOpen: (link: PullReviewLink) => void;
}

/**
 * A PR's line under its row (`reviewLinkWords`): "Open review thread", then the review thread's agent when there is
 * one; "Start a review" with no review thread yet (its page in Reviews, no agent); "Open in Reviews" in the PR's own
 * review thread (its page in Reviews, where its diff opens). The row's own link still goes to the forge; this one
 * stays in the Inbox.
 */
function ReviewLine({ link, onOpen, of }: { link: PullReviewLink; onOpen: (link: PullReviewLink) => void; of?: string }) {
  // The icon of a review card's "In Reviews" link: this line goes to Reviews, not to a thread.
  const inReviews = link.kind === 'launchpad' && link.here === true;
  return (
    <button type="button" className="ib-prpop-rv" onClick={() => onOpen(link)} aria-describedby={of} data-pr-review={link.kind}>
      <span className="ib-prpop-rv-ic" aria-hidden="true">
        <Icon name={inReviews ? 'reviews' : 'questionBubble'} size={14} />
      </span>
      <span className="ib-prpop-rv-w">{reviewLinkWords(link)}</span>
      {link.kind === 'thread' && link.agent && (
        <span className="ib-prpop-rv-with">
          {' · with'}
          <HostMark host={link.agent.host} agent={link.agent.session} /> <span className="ib-prpop-rv-n">{link.agent.name}</span>
        </span>
      )}
    </button>
  );
}

function PullRow({ pull, oneRepo, onRemove, review }: { pull: InboxThreadPullWire; oneRepo: boolean; onRemove?: (pull: InboxThreadPullWire) => void; review?: PullReviewLinks }) {
  const extras = pullExtras(pull), marked = pull.state === 'merged' || extras.length > 1; // the mark's colour says the state
  const link = review?.linkOf(pull) ?? null;
  const titleId = useId();
  const removeButton = onRemove && (
    <button type="button" className="ib-prpop-rm" aria-label={`Remove ${shortOf(pull)} from this thread`} data-pr-remove={pull.ref} onClick={() => onRemove(pull)}>
      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
        <path d="M4 4l8 8M12 4l-8 8" />
      </svg>
    </button>
  );
  return (
    <li className="ib-prpop-row" data-pr-row={pull.ref} data-state={pull.state} data-rv={link ? '' : undefined}>
      <a className="ib-prpop-link" href={pull.url} target="_blank" rel="noopener noreferrer" title={pull.title ?? undefined} {...selectableLink}>
        <span className="ib-prpop-ic">
          <RefMarkIcon kind="pr" state={pull.state} size={16} />
        </span>
        <span className="ib-prpop-main">
          <span className="ib-prpop-title" id={titleId}>{pull.title ?? shortOf(pull)}</span>{' '}
          <span className="ib-prpop-sub">
            <span className={marked ? 'ib-sr' : `ib-prpop-st ib-prpop-st-${pull.state}`}>{pullStateWord(pull.state)}</span>
            {!oneRepo && <span>{marked ? ' ' : ' · '}{pull.repo.split('/').at(-1)}</span>}
            {extras.map((word, at) => (
              <span key={word} className={word === 'checks failing' ? 'ib-prpop-bad' : undefined}>
                {marked && oneRepo && at === 0 ? ' ' : ' · '}
                {word}
              </span>
            ))}
          </span>{' '}
          <span className="ib-prpop-num">{pull.label}</span>
        </span>
      </a>
      <span className="ib-prpop-acts">
        <CopyLinkButton url={pull.url} of={shortOf(pull)} className="ib-prpop-rm" />
        {removeButton}
      </span>
      {link && review && <ReviewLine link={link} onOpen={review.onOpen} of={titleId} />}
    </li>
  );
}

/** "GitHub and GitLab", "GitHub, GitLab, and Bitbucket": the forges in the order the specs list them. */
function forgeNames(forges: readonly InboxThreadPullWire['platform'][]): string {
  const names = (Object.keys(FORGE_SPECS) as InboxThreadPullWire['platform'][]).filter((p) => forges.includes(p)).map((p) => FORGE_SPECS[p].name);
  return names.length > 2 ? `${names.slice(0, -1).join(', ')}, and ${names.at(-1)}` : names.join(' and ');
}

/** Several PRs: each stack base first and joined, then the others (no heading) in the order they were added. */
function PullsList({ answer, onRemove, review }: { answer: InboxThreadPullsAnswer; onRemove?: (pull: InboxThreadPullWire) => void; review?: PullReviewLinks }) {
  const head = pullsHead(answer);
  const byKey = new Map(answer.pulls.map((pull) => [pull.pull, pull]));
  const only = answer.groups.length === 1;
  const forges = new Set(answer.pulls.map((pull) => pull.platform));
  return (
    <div className="ib-prpop-list" data-pr-list="">
      <div className="ib-prpop-head">
        <span className="ib-prpop-repo">{head.repo}</span>
        <span className="ib-prpop-n">{head.count}</span>
      </div>
      {answer.groups.map((group, index) => (
        // The thread's other PRs follow the stacks under the divider, with no heading (the owner, 2026-11-08: "it's
        // intuitive already"); only a stack is named.
        <section key={`${group.kind}-${index}`} className="ib-prpop-group" data-pr-group={group.kind} aria-label={group.kind === 'stack' ? `Stack of ${group.pulls.length}` : undefined}>
          {!only && group.kind === 'stack' && <div className="ib-prpop-gh">Stack of {group.pulls.length}</div>}
          <ol className={`ib-prpop-rows${group.kind === 'stack' ? ' ib-prpop-stack' : ''}`}>
            {group.pulls.flatMap((key) => byKey.get(key) ?? []).map((pull) => (
              <PullRow key={pull.pull} pull={pull} oneRepo={head.oneRepo} onRemove={onRemove} review={review} />
            ))}
          </ol>
        </section>
      ))}
      {forges.size > 1 && <div className="ib-prpop-foot">{forgeNames([...forges])}</div>}
    </div>
  );
}

/**
 * The one PR's description fades at its foot while there is more of it to scroll (`data-more`, as the sidebar's
 * projects do), so its last line is never cut through the middle. The card comes after its read: watched for.
 */
function useDescriptionFade(box: React.RefObject<HTMLDivElement | null>, on: boolean) {
  useEffect(() => {
    const el = box.current;
    if (!on || !el) return;
    const resized = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(() => update());
    const update = () => {
      const body = el.querySelector<HTMLElement>('[data-ref-card-body]');
      if (!body) return;
      resized?.observe(body);
      body.toggleAttribute('data-more', body.scrollTop + body.clientHeight < body.scrollHeight - 1);
    };
    update();
    el.addEventListener('scroll', update, true);
    const changed = new MutationObserver(update);
    changed.observe(el, { childList: true, subtree: true });
    return () => {
      el.removeEventListener('scroll', update, true);
      resized?.disconnect();
      changed.disconnect();
    };
  }, [box, on]);
}

/**
 * The card's body: the PRs (one: the hover card as a recap; several: the list), then the row of actions
 * (PullActions.tsx) or, with no PR or once Add a PR is chosen, the Add field in its place (its × or Escape puts the row
 * back, focus on the row's ⋯ or Add a PR), and after a removal its Undo. `onPost` (a thread with question cards): Post
 * decisions in the row. `postOnAdd` (Export decisions › Post on a pull request › Add a pull request…): the first PR
 * added gets the post, and the card closes for its toast. `review`: each open PR's "Open review thread" (the thread
 * header's card only).
 */
export function PullsCard({
  threadId,
  answer,
  failed = false,
  onAnswer,
  sheet,
  onClose,
  adding = false,
  onRetry,
  retrying = false,
  onPost,
  postOnAdd = false,
  review,
}: {
  threadId: string;
  answer: InboxThreadPullsAnswer | null;
  failed?: boolean;
  onAnswer: (answer: InboxThreadPullsAnswer) => void;
  sheet: boolean;
  onClose: () => void;
  adding?: boolean;
  /** Try again on a problem that offers it (the read asks the forge again at once). */
  onRetry?: () => void;
  retrying?: boolean;
  onPost?: (ref: string) => void;
  postOnAdd?: boolean;
  review?: PullReviewLinks;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const held = useHeldWrite(setError); // a change held for the thread's linked computer: a status until it confirms
  const [busy, setBusy] = useState(false);
  const [removed, setRemoved] = useState<InboxThreadPullWire | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const undo = useRef<HTMLButtonElement>(null);
  // The Add field in the row's place: `fromRow` when the row's Add a PR opened it (Escape then puts the row back);
  // the thread's ⋯ menu opens it with the card (Escape closes the card, as before).
  const [field, setField] = useState<{ fromRow: boolean } | null>(adding ? { fromRow: false } : null);
  useEffect(() => {
    if (adding) setField({ fromRow: false });
  }, [adding]);
  const fieldOpen = !!field;
  useEffect(() => {
    if (fieldOpen) input.current?.focus({ preventScroll: true });
  }, [fieldOpen]);
  // Focus that has somewhere to go once the row draws again: back on the row (⋯, or Add a PR with several PRs), or on
  // the Undo of a removal chosen from ⋯.
  const focusNext = useRef<'row' | 'undo' | null>(null);
  const closeField = () => {
    focusNext.current = 'row';
    setField(null);
    setError((line) => (held.isHeld(line) ? line : null));
  };
  // While a change is on its way to the linked computer the buttons stay busy: a second press would send it again.
  const locked = busy || held.waiting;
  // What the card is open for now: an Add that lands late posts only if it is still open for that post.
  const live = useRef({ postOnAdd, onPost, onClose });
  live.current = { postOnAdd, onPost, onClose };
  const opened = useRef(0);
  useEffect(() => void (opened.current += 1), [adding, postOnAdd]);
  /**
   * One change; `then`: what follows it, with the list it answered (at once, or once the linked computer took it).
   * True when it landed at once.
   */
  const change = async (body: { add?: string[]; remove?: string[] }, then: (next: InboxThreadPullsAnswer) => void = () => {}): Promise<boolean> => {
    if (locked) return false;
    setBusy(true);
    setError(null);
    const landed = (next: InboxThreadPullsAnswer) => {
      onAnswer(next);
      then(next);
    };
    try {
      landed(await inboxApi.changeThreadPulls(threadId, body));
      return true;
    } catch (cause) {
      // Held for the linked computer: a status where the error goes; once it took it, its answer is the list (seen
      // only through a whole outbox read, no answer: the list is read again, the one shown stays meanwhile).
      if (cause instanceof InboxHeldError) held.say(cause, '', { delivered: (answer) => void (answer == null ? inboxApi.threadPulls(threadId).then(landed, () => {}) : landed(threadPullsOf(answer))) });
      else setError(cause instanceof Error ? cause.message.replace(/^validation_error:\s*/, '') : 'That did not save. Try again.');
      return false;
    } finally {
      setBusy(false);
    }
  };
  // By the row's URL, which keeps its host: its short text (`group/project!45`) can name another row of the thread.
  const remove = (pull: InboxThreadPullWire) => change({ remove: [pull.url] }, () => setRemoved(pull));
  const add = async () => {
    const typed = text;
    const refs = text.split(/[\s,]+/).filter(Boolean);
    if (refs.length === 0) return;
    const before = new Set((answer?.pulls ?? []).map((pull) => pull.pull));
    const pressed = opened.current;
    await change({ add: refs }, (next) => {
      const now = live.current;
      // Words typed since (a change that landed late) stay.
      setText((now) => (now === typed ? '' : now));
      setRemoved(null);
      // Added: the row comes back (focus on it, when it was in the field).
      if (body.current?.querySelector('form')?.contains(document.activeElement)) focusNext.current = 'row';
      setField(null);
      // Added to post on it: the post goes on the first PR that is new here (or the one named, already on the thread).
      const target = next.pulls.find((pull) => !before.has(pull.pull)) ?? next.pulls.find((pull) => refs.includes(pull.ref));
      if (pressed === opened.current && now.postOnAdd && now.onPost && target) {
        now.onPost(target.ref);
        now.onClose();
      }
    });
  };
  const pulls = answer?.pulls ?? [];
  const oneBox = useRef<HTMLDivElement>(null);
  useDescriptionFade(oneBox, pulls.length === 1);
  const showField = !!field || pulls.length === 0;
  useLayoutEffect(() => {
    const next = focusNext.current;
    if (next === 'row' && !showField) {
      focusNext.current = null;
      body.current?.querySelector<HTMLElement>('[data-pr-act-add], [data-pr-more]')?.focus({ preventScroll: true });
    } else if (next === 'undo' && removed) {
      focusNext.current = null;
      undo.current?.focus({ preventScroll: true });
    }
  }, [showField, removed]);
  const one = pulls.length === 1 ? pulls[0]! : null;
  const oneLink = one ? (review?.linkOf(one) ?? null) : null;
  return (
    <div ref={body} className="ib-prpop-body flex min-h-0 flex-1 flex-col" data-pr-card="">
      {one ? (
        // A column, so the hover card's description is what gives way when the card meets its height: as a block, the
        // card kept its full height and this box scrolled, cutting off the row under it.
        <div ref={oneBox} className="ib-prpop-one flex min-h-0 flex-col overflow-y-auto" data-pr-one="">
          <OnePull pull={one} sheet={false} touch={sheet} onClose={onClose} onRetry={onRetry} retrying={retrying} />
        </div>
      ) : pulls.length > 1 ? (
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          <PullsList answer={answer!} onRemove={(pull) => void remove(pull)} review={review} />
          <PullProblems problems={pullProblems(pulls)} onRetry={onRetry} retrying={retrying} touch={sheet} />
        </div>
      ) : answer ? (
        <div className="ib-prpop-empty">No pull requests on this thread.</div>
      ) : failed ? (
        // The read got no answer: said plainly, never "Loading…" for ever. Hovering again reads again.
        <div className="ib-prpop-empty" role="status" data-pr-failed="">
          {INBOX_UNREACHABLE}
        </div>
      ) : (
        <div className="ib-prpop-empty" aria-busy="true">
          Loading…
        </div>
      )}
      <div className="ib-prpop-edit" data-pr-edit="">
        {removed && (
          <div className="ib-prpop-undo" role="status" data-pr-removed={removed.ref}>
            <span className="min-w-0 flex-1 truncate">Removed {shortOf(removed)}</span>
            <button
              ref={undo}
              type="button"
              className="ib-prpop-tbtn"
              disabled={locked}
              onClick={() => void change({ add: [removed.url] }, () => setRemoved(null))}
              data-pr-undo=""
            >
              Undo
            </button>
          </div>
        )}
        {!showField && one ? (
          <OnePullActions
            pull={one}
            link={oneLink}
            onOpenReview={review?.onOpen}
            onPost={onPost && canPostDecisionsOn(one) ? onPost : undefined}
            sheet={sheet}
            locked={locked}
            onAdd={() => setField({ fromRow: true })}
            onRemove={() => {
              focusNext.current = 'undo';
              void remove(one).then((landed) => {
                if (landed) return;
                // Not removed (refused, or held for the linked computer): no Undo to go to, now or once it lands; focus
                // back on ⋯, never left on the page.
                focusNext.current = null;
                if (!body.current?.contains(document.activeElement)) body.current?.querySelector<HTMLElement>('[data-pr-more]')?.focus({ preventScroll: true });
              });
            }}
          />
        ) : !showField ? (
          <PullsActions postable={pulls.filter(canPostDecisionsOn)} onPost={onPost} sheet={sheet} onAdd={() => setField({ fromRow: true })} />
        ) : (
          <form
            className="ib-prpop-add"
            // Opened from the row, Escape puts the row back (the card's own Escape leaves it to this form).
            data-pr-popover-part={field?.fromRow ? '' : undefined}
            onKeyDown={(e) => {
              if (e.key !== 'Escape' || !field?.fromRow || isImeCompositionKey(e.nativeEvent)) return;
              e.preventDefault();
              e.stopPropagation();
              closeField();
            }}
            onSubmit={(e) => {
              e.preventDefault();
              void add();
            }}
          >
            <input
              ref={input}
              className="ib-prpop-input"
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setError((line) => (held.isHeld(line) ? line : null));
              }}
              placeholder="Add a PR: owner/repo#123 or its link"
              aria-label="Add a pull request to this thread"
              aria-invalid={error && !held.isHeld(error) ? true : undefined}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              data-pr-add-input=""
            />
            <button type="submit" className="ib-prpop-tbtn" disabled={locked || text.trim() === ''} data-pr-add="">
              Add
            </button>
            {pulls.length > 0 && (
              // Back to the row (there is one to go back to).
              <Tip content="Close">
                <button type="button" className="ib-prpa-ibtn" aria-label="Close" onClick={closeField} data-pr-add-close="">
                  <Icon name="x" size={15} />
                </button>
              </Tip>
            )}
          </form>
        )}
        {held.view(error, (text) => (
          <div className="ib-prpop-err" role="alert" data-pr-error="">
            {text}
          </div>
        ))}
        {sheet && (
          <button type="button" className="ib-prpop-close" onClick={onClose}>
            Close
          </button>
        )}
      </div>
    </div>
  );
}

/**
 * The row's mark: the state icon alone at the row's right end; its words and its card say how many. A pointer's hover
 * opens the card after the hover card's delay; on a touch screen a tap opens the sheet instead of the thread.
 */
export function RowPullsMark({ threadId, summary }: { threadId: string; summary: InboxThreadPullsSummary | undefined }) {
  // Most rows have no PR: they set up no card (its hooks were eleven per row, on all ~2,200 rows a large Inbox mounts).
  return summary ? <RowPullsMarkShown threadId={threadId} summary={summary} /> : null;
}

function RowPullsMarkShown({ threadId, summary }: { threadId: string; summary: InboxThreadPullsSummary }) {
  const { open, setOpen, hover, cardHover, close } = usePopover();
  const { answer, failed, retrying, setAnswer, retry } = useThreadPulls(threadId, !!open);
  // Once read, the card's answer is the newest (the row's summary follows on the next list read).
  const shown = (answer && pullsSummaryOf(answer)) ?? summary;
  const words = pullsMarkWords(shown, labelOfKey(shown.headline.key));
  return (
    <>
      <span
        className="ib-prmark"
        data-pr-mark={shown.headline.state}
        data-pr-n={shown.count}
        {...hover}
        onClickCapture={(e) => {
          if (!coarse()) return;
          // A tap on the mark opens its card, not the thread.
          e.preventDefault();
          e.stopPropagation();
          setOpen({ anchor: e.currentTarget, sheet: isPhone(), pinned: true });
        }}
      >
        <span className="ib-sr">{words}</span>
        <span aria-hidden="true">
          <PullsMarkIcon summary={shown} size={14} badge={false} />
        </span>
      </span>
      {open && (
        <PullsPopover anchor={open.anchor} sheet={open.sheet} label={words} onClose={close} cardHover={cardHover} width={shown.count > 1 ? LIST_WIDTH : WIDTH}>
          <PullsCard threadId={threadId} answer={answer} failed={failed} onAnswer={setAnswer} sheet={open.sheet} onClose={close} onRetry={retry} retrying={retrying} />
        </PullsPopover>
      )}
    </>
  );
}

/**
 * The thread's button, left of the artifacts icon: the state icon with the count after it (several PRs only; its name
 * and card say how many too). Hover opens the card; a click opens it and keeps it open (a tap: the sheet). `adding`: the thread's ⋯
 * menu asked to add a PR, so the button shows with none and its card opens on the Add field. `review` (Code review
 * on): each open PR's "Open review thread"; following one closes the card.
 */
export function ThreadPullsButton({ threadId, summary, adding = false, onAddingDone, onPost, postOnAdd = false, review }: { threadId: string; summary: InboxThreadPullsSummary | undefined; adding?: boolean; onAddingDone?: () => void; onPost?: (ref: string) => void; postOnAdd?: boolean; review?: ThreadPullReview }) {
  const { open, setOpen, hover, cardHover, close } = usePopover();
  const button = useRef<HTMLButtonElement>(null);
  // The thread is open: its PRs are read now (states older than 30 s again), and on every change.
  const { answer, failed, retrying, setAnswer, reload, retry } = useThreadPulls(threadId, true);
  const shown = useShownWithLive(threadId, (answer && pullsSummaryOf(answer)) ?? summary, answer);
  const known = answer?.pulls.length;
  useEffect(() => {
    if (summary && known !== undefined && summary.count !== known) reload();
  }, [summary?.count, known]);
  // The row's summary came with another state for a PR than the last read: read again, so the button follows it.
  const readState = answer?.pulls.find((p) => p.pull === summary?.headline.key)?.state;
  useEffect(() => {
    if (summary && readState !== undefined && summary.headline.state !== readState) reload();
  }, [summary?.headline.key, summary?.headline.state]);
  useEffect(() => {
    if (adding && button.current) setOpen({ anchor: button.current, sheet: isPhone(), pinned: true });
  }, [adding, setOpen]);
  const closeAll = (restoreFocus?: boolean) => {
    close();
    onAddingDone?.();
    if (restoreFocus) button.current?.focus({ preventScroll: true });
  };
  // No PRs: no button, unless the ⋯ menu asked to add one (the card opens on it, at the button's place).
  if (!shown && !open && !adding) return null;
  const headline = answer ? pullHeadline(answer) : null;
  const words = shown ? pullsMarkWords(shown, headline?.label ?? labelOfKey(shown.headline.key)) : 'Pull requests';
  return (
    <>
      <button
        ref={button}
        type="button"
        className="ib-iconbtn ib-artbtn ib-prbtn"
        aria-label={words}
        aria-haspopup="dialog"
        aria-expanded={!!open}
        data-pr-button={shown?.headline.state ?? 'none'}
        data-pr-n={shown?.count ?? 0}
        {...hover}
        onClick={(e) => {
          // Read now: React clears currentTarget once the handler returns, before the update runs.
          const anchor = e.currentTarget;
          setOpen((now) => (now?.pinned ? null : { anchor, sheet: isPhone(), pinned: true }));
        }}
      >
        {shown ? <PullsMarkIcon summary={shown} size={17} badge={false} /> : <RefMarkIcon kind="pr" state="unknown" size={17} />}
        {shown && shown.count > 1 && (
          <span className="ib-artbtn-n" aria-hidden="true">
            {formatCount(shown.count)}
          </span>
        )}
      </button>
      {open && (
        <PullsPopover anchor={open.anchor} sheet={open.sheet} label={words} onClose={closeAll} cardHover={cardHover} width={(answer?.pulls.length ?? shown?.count ?? 0) > 1 ? LIST_WIDTH : WIDTH}>
          <PullsCard
            threadId={threadId}
            answer={answer}
            failed={failed}
            onAnswer={setAnswer}
            sheet={open.sheet}
            onClose={() => closeAll(true)}
            adding={adding}
            onRetry={retry}
            retrying={retrying}
            onPost={onPost}
            postOnAdd={postOnAdd}
            review={
              review && {
                linkOf: (pull) => review.linkOf(pull, threadId),
                onOpen: (link) => {
                  closeAll();
                  review.onOpen(link);
                },
              }
            }
          />
        </PullsPopover>
      )}
    </>
  );
}
