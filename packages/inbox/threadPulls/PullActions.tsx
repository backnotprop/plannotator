/**
 * The thread's PR card's actions: ONE row under the recap (the owner's pick, option B, 2026-12-03: "the bottom is
 * basically about actions"), on the card's 14 px edges, every control one height with one gap.
 *
 * - One PR: Open review thread (the tinted primary; "Start a review" while the PR has no review thread, "Open in
 *   Reviews" in the PR's own review thread: `reviewLinkWords`), Post decisions
 *   (where the thread can post them), then at the right end the forge's icon (Open on GitHub) and ⋯, whose menu holds
 *   the rare ones: Add a PR (the row becomes the Add field, PullsCard) and Remove from this thread. On a phone's sheet
 *   Post decisions moves into ⋯ so the row keeps its thumb-sized targets, and so it does wherever the row is too
 *   narrow for it (a larger text size): never a cut word.
 * - Several PRs: each row of the list keeps its own Open review thread; this row has Post decisions › (the thread ⋯
 *   menu's which-PR choice, `PostOnPullGroup`) and Add a PR.
 *
 * Open review thread draws the neutral review-thread icon, never an agent's mark (the owner: "People use different
 * models and harnesses"); when the review thread has an agent, that agent's own mark (its chosen face) trails the
 * words, named "with <agent>". The menus portal into the card, so the card's outside-press, hover and Escape rules
 * treat them as part of it (`data-pr-popover-part`: Escape closes the menu, not the card).
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Menu } from '@base-ui/react/menu';
import type { InboxThreadPullWire } from '@plannotator/core/inbox-types';
import { FORGE_SPECS } from '@plannotator/core/forge-refs';
import { PRPlatformIcon } from '@plannotator/ui/components/PRPlatformIcon';
import { OPEN_IN_REVIEWS } from '../pulls/refCardReviews';
import { HostMark, Icon } from '../icons';
import { Tip } from '../components/Tip';
import { PostOnPullGroup, useDecisionsPostTo } from './PostOnPull';
import type { PullReviewLink } from './model';

/** The card the menus portal into (found from the row once it is drawn; the body when there is none, a test's). */
function usePopoverHost(row: RefObject<HTMLElement | null>): HTMLElement | null {
  const [host, setHost] = useState<HTMLElement | null>(null);
  useEffect(() => setHost(row.current?.closest<HTMLElement>('[data-pr-popover]') ?? null), [row]);
  return host;
}

/**
 * The review button's words, by where it goes (the owner's pick, 2026-12-03): "Open review thread" when the PR has a
 * review thread; "Start a review" with none yet (its page in Reviews, where a review is started); "Open in Reviews" in
 * the PR's own review thread. The one PR row and the several PRs' lines both read them here.
 */
export function reviewLinkWords(link: PullReviewLink): string {
  if (link.kind === 'thread') return 'Open review thread';
  return link.here ? OPEN_IN_REVIEWS : 'Start a review';
}

/** The review button (`reviewLinkWords`); the review thread's agent's mark after it. */
export function ReviewAction({ link, onOpen }: { link: PullReviewLink; onOpen: (link: PullReviewLink) => void }) {
  const inReviews = link.kind === 'launchpad' && link.here === true;
  const agent = link.kind === 'thread' ? link.agent : null;
  const words = reviewLinkWords(link);
  return (
    // Named as two phrases ("Open review thread, with Codex"), not one run-on name.
    <button type="button" className="ib-prpa-btn ib-prpa-primary" onClick={() => onOpen(link)} aria-label={agent ? `${words}, with ${agent.name}` : undefined} data-pr-review={link.kind}>
      <span className="ib-prpa-ic" aria-hidden="true">
        <Icon name={inReviews ? 'reviews' : 'questionBubble'} size={14} />
      </span>
      <span className="ib-prpa-w">{words}</span>
      {agent && (
        <Tip content={`with ${agent.name}`}>
          <span className="ib-prpa-agent" aria-hidden="true" data-pr-review-agent={agent.host ?? ''}>
            <HostMark host={agent.host} agent={agent.session} tip={false} />
          </span>
        </Tip>
      )}
    </button>
  );
}

/** The forge's own mark (GitHub's, GitLab's, Bitbucket's): the PR's page there, named as the card's foot named it ("Open on GitLab"). */
function ForgeAction({ pull }: { pull: InboxThreadPullWire }) {
  const words = `Open on ${FORGE_SPECS[pull.platform].name}`;
  return (
    <Tip content={words}>
      <a className="ib-prpa-ibtn" href={pull.url} target="_blank" rel="noopener noreferrer" aria-label={words} data-pr-forge={pull.platform}>
        {pull.platform === 'github' ? <Icon name="github" size={16} /> : <PRPlatformIcon platform={pull.platform} className="ib-prpa-forge" />}
      </a>
    </Tip>
  );
}

function PostAction({ pull, onPost }: { pull: InboxThreadPullWire; onPost: (ref: string) => void }) {
  return (
    <button type="button" className="ib-prpa-btn" aria-label={`Post decisions on ${pull.ref}`} data-pr-post={pull.ref} onClick={() => onPost(pull.ref)}>
      <span className="ib-prpa-ic" aria-hidden="true">
        <Icon name="send" size={14} />
      </span>
      <span className="ib-prpa-w">Post decisions</span>
    </button>
  );
}

/** A menu of the row, portaled into the card; a phone's opens as the Inbox's menus do there, a sheet. */
function RowMenu({ host, sheet, label, open, onOpenChange, finalFocus, trigger, children }: { host: HTMLElement | null; sheet: boolean; label: string; open: boolean; onOpenChange: (open: boolean) => void; finalFocus: () => boolean; trigger: React.ReactElement; children: React.ReactNode }) {
  return (
    <Menu.Root modal={false} open={open} onOpenChange={onOpenChange}>
      {trigger}
      <Menu.Portal container={host ?? undefined}>
        {sheet && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos ib-prpa-pos" positionMethod="fixed" side="bottom" align="end" sideOffset={4} data-phone={sheet ? '' : undefined} data-pr-popover-part="">
          <Menu.Popup className="ib-pm" aria-label={label} finalFocus={finalFocus}>
            {children}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

export interface OnePullActionsProps {
  pull: InboxThreadPullWire;
  link: PullReviewLink | null;
  onOpenReview?: (link: PullReviewLink) => void;
  /** Post decisions on this PR (the thread has question cards and can post on it). */
  onPost?: (ref: string) => void;
  sheet: boolean;
  locked: boolean;
  /** Add a PR chosen: the row becomes the Add field. */
  onAdd: () => void;
  /** Remove from this thread chosen (keyboard: focus goes to the removal's Undo). */
  onRemove: () => void;
}

/**
 * True when the row cannot hold all its controls (a larger text size, a narrow window): Post decisions then goes into
 * ⋯, as on a phone, rather than anything being cut. It comes back once the row has the room it needed. Measured again
 * when the row's width changes, when a control's own size does (the text size), and when what the row draws does
 * (`content`: the review link or its agent's mark arriving after the first measure), so ⋯ is never pushed out of the
 * card, where its overflow would hide it (and Add a PR and Remove with it).
 */
function useRowTooNarrow(row: RefObject<HTMLElement | null>, on: boolean, content: string): boolean {
  const [narrow, setNarrow] = useState(false);
  const needed = useRef(0);
  const now = useRef(narrow);
  now.current = narrow;
  useLayoutEffect(() => {
    const el = row.current;
    if (!on || !el) return;
    const fit = () => {
      if (!now.current) {
        if (el.scrollWidth > el.clientWidth + 0.5) {
          needed.current = el.scrollWidth;
          setNarrow(true);
        }
      } else if (el.clientWidth + 0.5 >= needed.current) setNarrow(false);
    };
    fit();
    let live = true;
    // The words' widths change once the window's fonts load (the row's own width may not).
    void document.fonts?.ready.then(() => live && fit());
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fit);
    observer?.observe(el);
    for (const child of el.children) observer?.observe(child);
    return () => {
      live = false;
      observer?.disconnect();
    };
  }, [row, on, content]);
  return on && narrow;
}

/** One PR's row. */
export function OnePullActions({ pull, link, onOpenReview, onPost, sheet, locked, onAdd, onRemove }: OnePullActionsProps) {
  const row = useRef<HTMLDivElement>(null);
  const host = usePopoverHost(row);
  const [open, setOpen] = useState(false);
  // An item that moves focus on (the Add field, the removal's Undo) keeps the menu from putting it back on ⋯.
  const movesFocus = useRef(false);
  const shown = link && onOpenReview ? `${link.kind}:${link.kind === 'thread' ? (link.agent?.host ?? '') + (link.agent?.name ?? '') : (link.here ?? '')}` : 'none';
  const narrow = useRowTooNarrow(row, !!onPost && !sheet, shown);
  const postInMenu = sheet || narrow;
  return (
    <div ref={row} className="ib-prpa" data-pr-actions="one">
      {link && onOpenReview && <ReviewAction link={link} onOpen={onOpenReview} />}
      {onPost && !postInMenu && <PostAction pull={pull} onPost={onPost} />}
      <ForgeAction pull={pull} />
      <RowMenu
        host={host}
        sheet={sheet}
        label="More"
        open={open}
        onOpenChange={(next) => {
          if (next) movesFocus.current = false;
          setOpen(next);
        }}
        finalFocus={() => !movesFocus.current}
        trigger={
          <Tip content="More">
            <Menu.Trigger className="ib-prpa-ibtn" aria-label="More" data-pr-more="">
              <Icon name="dots" size={18} />
            </Menu.Trigger>
          </Tip>
        }
      >
        {onPost && postInMenu && (
          <Menu.Item className="ib-pmi" label="Post decisions" onClick={() => onPost(pull.ref)} data-pr-post={pull.ref}>
            <Icon name="send" size={15} />
            Post decisions
          </Menu.Item>
        )}
        <Menu.Item
          className="ib-pmi"
          label="Add a PR"
          onClick={() => {
            movesFocus.current = true;
            onAdd();
          }}
          data-pr-menu-add=""
        >
          <Icon name="plus" size={15} />
          Add a PR
        </Menu.Item>
        <Menu.Separator className="ib-pm-sep" />
        <Menu.Item
          className="ib-pmi"
          label="Remove from this thread"
          disabled={locked}
          onClick={() => {
            movesFocus.current = true;
            onRemove();
          }}
          data-pr-remove={pull.ref}
        >
          <Icon name="x" size={15} />
          Remove from this thread
        </Menu.Item>
      </RowMenu>
    </div>
  );
}

/** Several PRs' row: Post decisions › (which PR, as the thread's ⋯ menu asks) and Add a PR. */
export function PullsActions({ postable, onPost, sheet, onAdd }: { postable: readonly InboxThreadPullWire[]; onPost?: (ref: string) => void; sheet: boolean; onAdd: (opener: HTMLElement) => void }) {
  const row = useRef<HTMLDivElement>(null);
  const host = usePopoverHost(row);
  const [open, setOpen] = useState(false);
  const [postTo, pickPostTo] = useDecisionsPostTo(open);
  return (
    <div ref={row} className="ib-prpa" data-pr-actions="several">
      {onPost && postable.length > 0 && (
        <RowMenu
          host={host}
          sheet={sheet}
          label="Post decisions"
          open={open}
          onOpenChange={setOpen}
          finalFocus={() => true}
          trigger={
            <Menu.Trigger className="ib-prpa-btn" data-pr-post-choice="">
              <span className="ib-prpa-ic" aria-hidden="true">
                <Icon name="send" size={14} />
              </span>
              <span className="ib-prpa-w">Post decisions</span>
              <span className="ib-prpa-ic" aria-hidden="true">
                <Icon name="chevR" size={12} />
              </span>
            </Menu.Trigger>
          }
        >
          <PostOnPullGroup pulls={postable} post={onPost} postTo={postTo} onPostTo={pickPostTo} />
        </RowMenu>
      )}
      <button type="button" className="ib-prpa-btn" onClick={(e) => onAdd(e.currentTarget)} data-pr-act-add="">
        <span className="ib-prpa-ic" aria-hidden="true">
          <Icon name="plus" size={14} />
        </span>
        <span className="ib-prpa-w">Add a PR</span>
      </button>
    </div>
  );
}
