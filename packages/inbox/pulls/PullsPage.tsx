/**
 * Reviews (approval "inbox-reviews-page", on approvals "inbox-code-review-direction", items 4 and 5, and
 * "pr-page-review-with-agent", the Inline take): a sidebar row, shown only while Settings → Capabilities →
 * Code review is on. It needs no Board. The list is ReviewsList.tsx; beside a thread, the pane is the Inbox's own.
 *
 * - The stack view beside it (a phone: in its place): the title, then one
 *   review thread per PR or stack and one button for it, under the title:
 *   "Review with an agent" (the picker: a running agent of this project, or a
 *   new one where the Inbox can start one), "Open review thread" once it has
 *   one, or "Start a new review thread" once its agent ended. "Open the diff"
 *   (phase 1's review mode, layer by layer; the whole stack is its switch)
 *   sits beside it in every state, as each layer's row does. Then the layers
 *   from the base branch up, the lowest open one marked "Lands next"; a Board
 *   chip only when the Board is on and a card links it; Reply at the foot goes
 *   into the review thread. No merge button.
 * - A single open PR opens its launchpad instead (PullLaunchpad.tsx, approval
 *   "pr-launchpad"): one row of buttons (Open the diff, Guided review, Picture
 *   it, Start a thread), a line for each
 *   thing made for it, then its details. Starting a review is this view's: the New review box, filled in
 *   with the PR. A Reviews row about one open PR opens it, also once an agent
 *   reviewed that PR (`reviewRowLaunchpad`, the owner's answer, 2026-11-09).
 *
 * - System (approval "system-inbox", screens 3, 4a and 4b; only while `systemShown`): the System button beside the
 *   filter mark lists the drawn projects; one opens its drawing in the pane (`&system=`), with the open PRs that
 *   change it, and a full window (`&full=1`). The list is never filtered by it. A PR's pane opened from it goes back
 *   to the drawing when closed.
 *
 * Read only while the page is open (usePulls). No new keyboard shortcuts.
 */
import { reviewBoxPull, type ReviewBoxPull, type ReviewBoxRequest } from '../compose/reviewBox';
import { reviewBoxOfOpen } from '../compose/reviewWhereModel';
import { OnThisComputer } from './OnThisComputer';
import { LocalDiffPane } from './LocalDiffPane';
import { LocalReview } from './LocalReview';
import { closeLocal, openLocal } from './localNav';
import { localOpenKey, type LocalOpen } from './localRoute';
/** App's Reviews list reads PullsPage's address props through here (localRoute.ts). */
export { pullsPageAddress } from './localRoute';
import { forwardRef, useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { inboxPullIsOpen, inboxPullSizeKnown, type InboxPull, type InboxPullItem, type InboxPullLink, type InboxPullRiskJudgment, type InboxPullsAnswer, type InboxPullStack, type InboxReviewRow } from '@plannotator/core/inbox-types';
import { formatCount, plural } from '@plannotator/core/inbox-format';
import { InboxApiError, inboxApi, type ProjectFolder } from '../api';
import { Icon } from '../icons';
import { RefMarkIcon } from '../board/RefMark';
import { RowAgentTiles } from '../components/RowAgents';
import { Tip } from '../components/Tip';
import { relativeTime, relativeWords, useRelativeClock } from '../relativeTime';
import { PhoneSidebarTrigger } from '../shell/sidebar';
import { ListColumnEdge } from '../shell/ListColumnEdge';
import { newUuid } from '../uuid';
import { matchesShortcutBinding, resolveShortcutBindings } from '@plannotator/ui/shortcuts';
import { useShortcutAria, withShortcut } from '../shortcuts/hint';
import { inboxAppShortcuts } from '../shortcuts/app.shortcuts';
import { inboxThreadShortcuts } from '../shortcuts/thread.shortcuts';
import {
  checksWords,
  findStack,
  inboxPullLabel,
  ladderHeading,
  layerPill,
  linkAgentName,
  pullGroups,
  openLayers,
  pullNounWord,
  stackProjects,
  stackTitle,
  type PullFilter,
} from './model';
import { PullFilterControl, PullScopeLine, useFilterTrigger } from './PullFilter';
import { ReviewsList, ReviewsMenu, reviewLinksOf } from './ReviewsList';
import { PageShipLog, ShipsContext, useShipping } from './useShipping';
import { selectedLayerOf } from './selectedLayer';
import { reviewRowLaunchpad, reviewRowProjects, reviewRowsIn } from './reviewsModel';
import { forgeName } from './labels';
import { answeredClis } from './notices';
import { PullLaunchpad, PullPaneBack } from './PullLaunchpad';
import { canStartPullThread, isPullThread } from './startThread';
import { PULL_THREAD_TAKEN, PullThreadStart } from './PullThreadStart';
import { untiedPullThread } from './threadStarts';
import { usePhoneHeadFit } from '../headFit';
import { useInboxTypeKey } from '../inboxFont';
import { filterReviewRows, readRiskFilter, riskLevelWord, saveRiskFilter, stackRisk, stackRiskFailure, type RiskFailures, type RiskFilterValue, type RiskJudgments } from './risk';
import { askRiskPlaces, placesWord, riskPlaceCount } from '../contextNotes/model';
import { RiskFilter } from './RiskFilter';
import { COULD_NOT_RANK, RiskMark } from './RiskMark';
import { RiskRulesDialog } from './RiskRulesDialog';
import { usePullRisk } from './usePullRisk';
import { RISK_ASKED, RiskWaitingDialog } from './RiskWaitingDialog';
import { useClearUnfoundStack, useFocusBackToRow } from './paneClose';
import { useUnsentPaneWords } from './paneWords';
import { landsNextLayer, layerBaseWords, linkOnlyNamed, stackLink, startLayer } from './topology';
import type { PullsState } from './usePulls';
import type { SystemProjectRow } from '@plannotator/core/inbox-system';
import { SystemButton } from '../system/SystemButton';
import { SystemPane } from '../system/SystemPane';
import type { ReactNode } from 'react';
import type { InboxToastModel } from '../components/Toast';
import { focusWhenGone, hiddenLabel, hideWithUndo, itemsBy, showRepoWithToast, showWithToast } from './hiddenPulls';
import { markReviewedWithToast, useReviewedMarks } from './reviewedMarks';
import { ReviewPicksContext, useReviewPicks } from './reviewPicks';
import { useHeldWhileMerging, useReadAfterHold } from './mergedHere';
import { ReviewsPickBar } from './ReviewsPickBar';
import { changeDocketWithToast, docketProgress, useDocket } from './docket';
import { useKeptStack } from './keptStack';
import { withShipState } from './routePull';
import { holdsImeEscape } from '@plannotator/ui/utils/commentSubmitKey';
import { useShownInbox } from '../inboxes/useInboxes';

/** System in Reviews: present only while System shows (`systemShown`). */
export interface PullsSystem {
  /** The projects with their drawing's state; null until read. */
  projects: SystemProjectRow[] | null;
  /** The project whose drawing is open (`&system=`), its sheet (`&sheet=`) and whether it has the whole window (`&full=1`). */
  open: string | null;
  sheet: string | null;
  full: boolean;
  /** Open a project's drawing (the menu), or close it (null). */
  onOpen: (project: string | null) => void;
  onSheet: (sheet: string) => void;
  onFull: (full: boolean) => void;
  /** The menu opened: read the projects again. */
  onMenu: () => void;
}

export interface PullsPageProps {
  state: PullsState;
  /** The stack open beside the list (its id, or any layer's key), or null. */
  stackId: string | null;
  /** The layer the list shows selected: the one open, or the one whose diff closed back to its stack or to the list (`Route.backLayer`). */
  layerId?: string | null;
  project: string | null;
  /** The list's view (`&view=`): All, Mine, To review or Others. */
  filter: PullFilter;
  projects: readonly ProjectFolder[];
  projectNames: ReadonlyMap<string, string>;
  phone: boolean;
  /**
   * The open PR's pane covers the list: a window too narrow for both side by side (App.tsx `useStack`, stack.ts), the
   * rule a thread follows. It then leads with `‹ Reviews` and drops Close, as a covering thread leads with `‹ Inbox`.
   */
  stacked?: boolean;
  /** Reviews' thread open beside the list: the page draws only the list, and the window the thread (the Inbox's own pane). */
  threadId?: string | null;
  /** Beside that thread, a click on the list's edge hides the list (the thread in full screen); drag still resizes. */
  onHide?: () => void;
  /** The header's +, the empty state's New review. */
  onNew: () => void;
  onOpenStack: (id: string | null) => void;
  /** A new view and project from the filter, in one step. */
  onScope: (next: { filter: PullFilter; project: string | null }) => void;
  /** Phase 1's review mode on one layer (`scope` layer), or on the stack up to it (`stack`). */
  onReview: (stackId: string, layerKey: string, scope: 'layer' | 'stack') => void;
  /**
   * `replace`: in place of the PR's page in history (a PR whose page is its thread, `isPullThread`). `reply`: its reply
   * box open (a thread the person just started from the PR's page); words: also these words in it, not sent (what a
   * Start a thread's Send did not send).
   */
  onOpenThread: (threadId: string, replace?: boolean, reply?: boolean | string) => void;
  /** Absent while the Board is off (no card chip shows then: the answer has no cards). */
  onOpenCard?: (cardId: string) => void;
  /** A PR nobody is reviewing: the New review box, filled in with it. */
  onNewReview: (pick: ReviewBoxPull, opener: HTMLElement, ask?: 'picture_it') => void;
  /** "On this computer": the row whose diff is open beside the list (`&local=`), or null. */
  local?: LocalOpen | null;
  /** An "On this computer" diff's Review with an agent: New review on that branch, or on that project's uncommitted changes. */
  onReviewLocal?: (review: ReviewBoxRequest, opener: HTMLElement) => void;
  /** The launchpad's Guided review: that message's guide in its thread. Absent: the thread. */
  onOpenGuide?: (threadId: string, messageId: string) => void;
  onOpenPicture?: (threadId: string, attachmentId: string | null, messageId: string) => void;
  /** System's button and drawing; absent while System does not show. */
  system?: PullsSystem | null;
  /**
   * Pull requests in Reviews (approval "inbox-pr-dashboard", the owner's pick, take C): the board drawn in the right
   * pane while no review, stack or drawing is open there. A phone has no pane: a row at the top of the list opens the
   * board's own page (`onPullRequests`), with its counts (`prsSummary`) once read.
   */
  prBoard?: ReactNode;
  onPullRequests?: () => void;
  prsSummary?: { open: number; needYou: number } | null;
  /** The window's one toast: Hide's count with Undo (hiddenPulls.ts). Absent: no toast. */
  onToast?: (toast: Omit<InboxToastModel, 'id'>, ms: number) => void;
}

const NO_JUDGMENTS: RiskJudgments = {};
const NO_ROWS: readonly InboxReviewRow[] = [];
const NO_LINKS: InboxPullsAnswer['links'] = {};
const NO_FAILURES: RiskFailures = {};

export function PullsPage(given: PullsPageProps) {
  // As they were while rows a Merge here just took are held merged (mergedHere.ts): they leave together, after it.
  const { model, reviews: answer } = useHeldWhileMerging(given.state);
  const inboxShown = useShownInbox()?.id;
  // The filter offers the projects with a review here, or a GitHub or GitLab remote.
  const offered = useMemo(() => {
    const ids = answer ? reviewRowProjects(answer) : new Set(Object.values(model?.projects ?? {}).flat());
    return given.projects.filter((p) => ids.has(p.id));
  }, [answer, model, given.projects]);
  // A project gone from the list (removed, its remote changed, a stale link) is no filter, as an unknown view is All:
  // never a line naming no project over an empty list. Before the projects and the first answer, it stands.
  const gone = !!given.project && !!model && given.projects.length > 0 && !offered.some((p) => p.id === given.project);
  const props = gone ? { ...given, project: null } : given;
  const { state, phone } = props;
  // The person's docket (docket.ts): the Docket view's rows, and its "3 of 7 reviewed".
  const docket = useHeldWhileMerging(useDocket());
  const reviewedMarks = useReviewedMarks();
  const groups = useMemo(() => (model ? pullGroups(model, props.project, props.filter, docket) : null), [model, props.project, props.filter, docket]);
  // A stack the address names opens even when the view leaves it out (a link like `view=mine&stack=…`): never a blank pane.
  const found = useMemo(() => {
    if (!groups || !model || !props.stackId) return null;
    return findStack(groups, props.stackId) ?? (props.filter === 'all' ? null : findStack(pullGroups(model, props.project), props.stackId));
  }, [groups, model, props.stackId, props.filter, props.project]);
  // The list no longer naming the open stack leaves its pane as it is, its draft too (keptStack.ts).
  const open = useKeptStack(found, props.stackId, model);
  // The list a layer's diff closed back to (`#reviews&back=`, no stack open): that layer's stack is the open row.
  const listed = open ?? (groups && !props.stackId && props.layerId ? findStack(groups, props.layerId) : null);
  const rows = useMemo(() => (answer ? reviewRowsIn(answer, props.project, props.filter, docket) : null), [answer, props.project, props.filter, docket]);
  const progress = useMemo(() => (rows && props.filter === 'docket' ? docketProgress(rows, docket, reviewedMarks) : undefined), [rows, props.filter, docket, reviewedMarks]);
  // Risk ranking (inbox-pull-risk.ts). The filter acts only once rules exist, and never closes the stack open beside the list.
  const risk = usePullRisk(model);
  const rulesSet = !!risk.answer?.rules;
  const judgments: RiskJudgments = risk.answer?.judgments ?? NO_JUDGMENTS;
  const riskFailed: RiskFailures = risk.answer?.failed ?? NO_FAILURES;
  const [riskFilter, setRiskFilter] = useState<RiskFilterValue>(readRiskFilter);
  const [rulesOpen, setRulesOpen] = useState(false);
  // The window's, not this page's: the page drawn again (a diff closed back to it) never asks about the same PRs again.
  const riskAsked = { current: RISK_ASKED };
  /** The Reviews row whose menu is open (ReviewsMenu). */
  const [menuRow, setMenuRow] = useState<string | null>(null);
  const activeRisk = rulesSet ? riskFilter : 'all';
  const ranked = useMemo(() => (rows ? filterReviewRows(rows, activeRisk, judgments, riskFailed) : null), [rows, activeRisk, judgments, riskFailed]);
  const trigger = useFilterTrigger();
  const head = useRef<HTMLDivElement>(null);
  const system = props.system ?? null;
  // The drawing shows while no PR's pane does: a PR opened from it closes back to it.
  const systemOpen = system?.open && !open ? system.open : null;
  // An "On this computer" diff, while no PR's pane is open.
  const localOpen = !open ? (props.local ?? null) : null;
  // The drawing closed (its ×, Escape, a phone's "Reviews"): the focus it held returns to the System button.
  const drawingWas = useRef(system?.open ?? null);
  useEffect(() => {
    const was = drawingWas.current;
    drawingWas.current = system?.open ?? null;
    if (!was || system?.open) return;
    requestAnimationFrame(() => {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost) head.current?.querySelector<HTMLElement>('[data-system-button]')?.focus({ preventScroll: true });
    });
  }, [system?.open]);
  const projectName = props.project ? (props.projectNames.get(props.project) ?? offered.find((p) => p.id === props.project)?.name ?? null) : null;
  const shipping = useShipping(answer, phone, props.onToast, state.reload);
  // A pane address the list never had is cleared once the read settles; a closed pane gives focus back to its row.
  useClearUnfoundStack(props.stackId, open?.stack.id ?? null, model);
  const opener = useFocusBackToRow(open?.stack.id ?? null, head);
  // Picking rows (reviewPicks.tsx): the header is the picks' bar meanwhile (ReviewsPickBar.tsx).
  const col = useRef<HTMLElement>(null);
  // Kept across renders: the picks read it, and a new list every render would draw every row again.
  const listRows = useMemo(() => (model && answer && ranked ? [...ranked.rows, ...ranked.notRanked] : NO_ROWS), [model, answer, ranked]);
  const picks = useReviewPicks(listRows, `${props.filter}\n${props.project ?? ''}\n${activeRisk}`, col);
  // After a run the list is read again, but rows a Merge just took stay, merged, for a moment first (mergedHere.ts).
  const readAfter = useReadAfterHold(state.refresh, state.loading);
  const hidePulls = (pulls: InboxPull[]) => {
    // The PR open beside the list leaves with its row.
    if (open && pulls.some((pull) => open.stack.layers.some((layer) => layer.key === pull.key))) props.onOpenStack(null);
    return hideWithUndo(pulls, props.onToast);
  };

  const list = (
    <section ref={col} className={`ib-listcol${phone ? '' : ' ib-narrow ib-resizable'} ib-prlist`} aria-label="Reviews" data-pulls-list="" data-reviews-picking={picks.view.on ? '' : undefined}>
      {picks.view.on && model && <ReviewsPickBar picks={picks} model={model} phone={phone} onToast={props.onToast} onRan={readAfter.later} onHide={hidePulls} />}
      <div className="ib-lhead" ref={head} hidden={picks.view.on && !!model}>
        <PhoneSidebarTrigger />
        <h1 dir="auto" tabIndex={-1} data-pulls-heading="">
          Reviews
        </h1>
        {(model || system) && (
          <span className="ib-pf-slot">
            {system && <SystemButton projects={system.projects} open={systemOpen} phone={phone} portalRef={head} onOpen={system.onOpen} onMenu={system.onMenu} />}
            {/* Shown once a first answer came: before it, there is nothing to filter. */}
            {model && (
              <PullFilterControl
                count={(project, filter) => (answer ? reviewRowsIn(answer, project, filter, docket).length : 0)}
                filter={props.filter}
                project={props.project}
                projects={offered}
                names={props.projectNames}
                phone={phone}
                triggerRef={trigger}
                onChange={props.onScope}
              />
            )}
          </span>
        )}
        {risk.answer && (
          <RiskFilter
            value={activeRisk}
            rulesSet={rulesSet}
            phone={phone}
            onChange={(next) => {
              setRiskFilter(next);
              saveRiskFilter(next);
            }}
            onRules={() => setRulesOpen(true)}
          />
        )}
        <Tip content="New review">
          <button type="button" className="ib-iconbtn ib-pr-new" onClick={props.onNew} aria-label="New review" data-reviews-new="head">
            <Icon name="plus" size={18} />
          </button>
        </Tip>
      </div>
      {model && <PullScopeLine filter={props.filter} projectName={projectName} docket={progress} triggerRef={trigger} onClear={() => props.onScope({ filter: 'all', project: null })} />}
      <ReviewsMenu
        className="ib-lbody"
        busy={state.loading && !model}
        rows={listRows}
        links={model && answer ? reviewLinksOf(model, answer) : NO_LINKS}
        phone={phone}
        onTarget={setMenuRow}
        ship={shipping.handlers}
        onHide={(pulls) => void hidePulls(pulls)}
        onMarkReviewed={(pulls, on) => void markReviewedWithToast(pulls, on, props.onToast)}
        onDocket={(pulls, on) => void changeDocketWithToast(pulls, on, props.onToast)}
        onSelect={picks.start}
        onClickCapture={picks.onClickCapture}
      >
        <ReviewPicksContext.Provider value={picks.view}>
        {!model && state.error && (
          <div className="ib-error" role="alert" style={{ margin: '8px 2px' }}>
            {state.error}
          </div>
        )}
        {!model && !state.error && <p className="ib-pr-empty">Reading your pull requests…</p>}
        {phone && props.onPullRequests && (
          <button type="button" className="ib-prs-entry" onClick={props.onPullRequests} data-prs-entry="">
            <Icon name="pullRequest" size={16} />
            <span className="ib-prs-entry-t">Pull requests</span>
            {props.prsSummary && (
              <span className="ib-prs-entry-n">
                {props.prsSummary.open} open
                {props.prsSummary.needYou > 0 && <span className="ib-prs-you"> · {props.prsSummary.needYou} need you</span>}
              </span>
            )}
            <Icon name="chevR" size={14} />
          </button>
        )}
        {model && answer && ranked && (
          <ReviewsList
            answer={answer}
            model={model}
            rows={ranked.rows}
            filter={props.filter}
            risk={activeRisk}
            notJudged={ranked.notJudged}
            notRanked={ranked.notRanked}
            judgments={judgments}
            riskFailed={riskFailed}
            autoRuns={risk.answer?.auto_runs}
            projectNames={props.projectNames}
            selected={props.threadId ?? listed?.stack.id ?? null}
            selectedLayer={selectedLayerOf(listed?.stack.id ?? null, props)}
            held={!!props.threadId || !!open || !!localOpen}
            phone={phone}
            onOpen={(row) => {
              opener.current = row.id;
              // One open PR opens its launchpad, reviewed or not; else a review its thread, a listed stack its page.
              const launchpad = reviewRowLaunchpad(row);
              if (launchpad) props.onOpenStack(launchpad);
              else if (row.reviewed && row.thread_id) props.onOpenThread(row.thread_id);
              else props.onOpenStack(row.stacks[0]?.id ?? null);
            }}
            // A layer's row opens that layer's diff, as the stack's page and the board open one.
            onOpenLayer={(row, layer) => props.onReview(row.stacks[0]!.id, layer.key, 'layer')}
            onNew={props.onNew}
            menuRow={menuRow}
            ships={shipping.ships}
            onShowAgain={(hidden) => void showWithToast([hidden.key], [hiddenLabel(hidden)], props.onToast)}
            onShowRepo={(repo) => void showRepoWithToast(repo, props.onToast)}
            onOpenThread={props.onOpenThread}
            project={props.project}
            localGroup={(fold) => <OnThisComputer key={inboxShown} project={props.project} projectNames={props.projectNames} openKey={localOpenKey(localOpen)} phone={phone} readAgain={answer} fold={fold} onOpen={(what) => openLocal(what, phone)} />}
          />
        )}
        </ReviewPicksContext.Provider>
      </ReviewsMenu>
      {shipping.log}
      <PullsFoot model={model} loading={state.loading} error={model ? state.error : null} onRefresh={readAfter.now} />
      {!phone && <ListColumnEdge onCollapse={props.threadId ? props.onHide : undefined} />}
      {rulesOpen && risk.answer && (
        <RiskRulesDialog
          answer={risk.answer}
          onClose={() => setRulesOpen(false)}
          onAsked={(keys) => keys.forEach((key) => riskAsked.current.add(key))}
          onSaved={(next) => {
            risk.setAnswer(next);
            setRulesOpen(false);
            // A list read is what starts the judgments of the new rules.
            state.reload();
          }}
        />
      )}
      <RiskWaitingDialog answer={risk.answer} pulls={model?.pulls ?? null} blocked={rulesOpen || !!props.threadId} asked={riskAsked.current} onAnswer={risk.setAnswer} />
    </section>
  );

  if (props.threadId) return list;
  const drawing =
    system && systemOpen ? (
      <SystemPane
        key={systemOpen}
        project={systemOpen}
        sheet={system.sheet}
        full={system.full}
        phone={phone}
        pulls={model}
        onSheet={system.onSheet}
        onFull={system.onFull}
        onClose={() => system.onOpen(null)}
        onOpenStack={(key) => props.onOpenStack(key)}
      />
    ) : null;
  // A row's uncommitted changes or branch (or the last commit): the review page a PR's Open the diff opens, in the
  // list's place as that one is, with the person's own comments (LocalReview.tsx). A folder's whole work keeps the
  // read-only pane: New review has no folder to send it to.
  // A worktree's one kind of changes (New review's Branch row) opens the review page too.
  const localPane = localOpen && (!localOpen.folder || !!localOpen.changes) ? (
    <LocalReview
      key={localOpenKey(localOpen)}
      open={localOpen}
      projectName={props.projectNames.get(localOpen.project) ?? null}
      phone={phone}
      onClose={closeLocal}
      onSend={props.onReviewLocal ? (comments, opener) => props.onReviewLocal!(reviewBoxOfOpen(localOpen, comments), opener) : undefined}
    />
  ) : localOpen ? (
    <LocalDiffPane
      key={localOpenKey(localOpen)}
      open={localOpen}
      projectName={props.projectNames.get(localOpen.project) ?? null}
      phone={phone}
      stacked={!!props.stacked}
      onClose={closeLocal}
    />
  ) : null;
  if (phone && open && model) {
    return (
      <ShipsContext.Provider value={shipping.handlers}>
        <StackView key={open.stack.id} {...props} item={open} model={model} judgments={judgments} riskFailed={riskFailed} phone onClose={() => props.onOpenStack(null)} />
      </ShipsContext.Provider>
    );
  }
  // The review page takes the list's place, as a PR's Open the diff does (App's PullReview); a folder's plain diff stays beside it.
  if (localPane && (phone || !localOpen?.folder)) return localPane;
  if (phone && drawing) return drawing;
  return (
    <>
      {list}
      {!phone &&
        (open && model ? (
          <ShipsContext.Provider value={shipping.handlers}>
            <StackView key={open.stack.id} {...props} item={open} model={model} judgments={judgments} riskFailed={riskFailed} phone={false} onClose={() => props.onOpenStack(null)} />
          </ShipsContext.Provider>
        ) : localPane ? (
          localPane
        ) : drawing ? (
          drawing
        ) : (
          props.prBoard ? (
            props.prBoard
          ) : (
            <div className="ib-pane ib-pempty" data-pulls-pane-empty="">
              {rows && rows.length > 0 ? 'Pick a review to open it.' : null}
            </div>
          )
        ))}
    </>
  );
}

/** A `#reviews` or `#pulls` link while Settings → Capabilities → Code review is off: what is here, and the way to turn it on. Nothing is read. */
export function ReviewsOff({ phone, onSettings }: { phone: boolean; onSettings: () => void }) {
  return (
    <>
      <section className={`ib-listcol${phone ? '' : ' ib-narrow ib-resizable'} ib-prlist`} aria-label="Reviews" data-reviews-off="">
        <div className="ib-lhead">
          <PhoneSidebarTrigger />
          <h1 dir="auto" tabIndex={-1}>
            Reviews
          </h1>
        </div>
        <div className="ib-lbody ib-pr-off">
          <div className="ib-pr-empty">
            <p className="ib-pr-empty-h">Code review is off</p>
            <p>Reviews of your local changes and pull requests show here when it’s on.</p>
            <button type="button" className="ib-btn" onClick={onSettings} data-reviews-off-settings="">
              Open Settings
            </button>
          </div>
        </div>
        {!phone && <ListColumnEdge />}
      </section>
      {!phone && <div className="ib-pane ib-pempty" />}
    </>
  );
}

function PullsFoot({ model, loading, error, onRefresh }: { model: InboxPullsAnswer | null; loading: boolean; error: string | null; onRefresh: () => void }) {
  const now = useRelativeClock(true);
  // Shift+R runs this ↻ on Reviews (approval "inbox-refresh-key"): its keycap and key name, gone with single keys off.
  const refreshKeys = useShortcutAria({ scope: inboxAppShortcuts, action: 'refresh' });
  // Only the CLIs that answered: a host that failed is said in the list, by name.
  const answered = model ? answeredClis(model) : [];
  const when = model?.fetched_at ? relativeWords(model.fetched_at, now) : null;
  const words = error
    ? error
    : !model
      ? 'From gh and glab on this computer'
      : answered.length > 0
        ? `From ${answered.join(' and ')} on this computer${when ? ` · ${when}` : ''}`
        : model.hosts.length > 0
          ? 'Nothing read this time'
          : 'Nothing read on this computer';
  return (
    <div className="ib-pr-foot" data-pulls-foot="">
      {/* As the list's ↻ (the owner, on #2911): "Refresh" with Shift+R's two keycaps, which Shift+R runs here. */}
      <Tip content={withShortcut('Refresh', { scope: inboxAppShortcuts, action: 'refresh' })}>
        <button
          type="button"
          className="ib-iconbtn ib-pr-refresh"
          onClick={onRefresh}
          aria-label="Read the pull requests again"
          aria-keyshortcuts={refreshKeys}
          data-refreshing={loading ? '' : undefined}
          data-pulls-refresh=""
        >
          <Icon name="refresh" size={14} />
        </button>
      </Tip>
      {/* No live region: the time and a read's outcome change with every read, and a read is no news to announce. */}
      <span className="ib-pr-foot-t" title={words || undefined} data-pulls-foot-words="">
        {words}
      </span>
    </div>
  );
}

function StackView(props: PullsPageProps & { item: InboxPullItem; model: InboxPullsAnswer; judgments: RiskJudgments; riskFailed: RiskFailures; phone: boolean; onClose: () => void }) {
  const { item, model, phone, judgments, riskFailed } = props;
  // A layer whose ship merged says merged here, as its Reviews row's "Merged <time>" does (the launchpad reads no forge).
  const ships = useContext(ShipsContext)?.ships;
  const stack = useMemo(() => withShipState(item.stack, ships), [item.stack, ships]);
  // The stack's one review thread: its lowest open linked layer's (`stackLink`), whoever else linked a layer above.
  const link = stackLink(stack, model.links);
  const agent = linkAgentName(link);
  // Start a thread pressed: the page is an empty thread for the PR (`PullThreadStart`) until it is sent or left.
  const [drafting, setDrafting] = useState(false);
  // A PR whose thread was started from its page: that thread is its page from then on (mock "V1"), in place of this one.
  const threadPage = stack.layers.length === 1 && !!startLayer(stack) && isPullThread(link) ? link!.thread_id : null;
  useEffect(() => {
    if (threadPage) props.onOpenThread(threadPage, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadPage]);
  // The Board is optional: a card shows only while the Board is on and one links a layer (the answer has none otherwise).
  const card = stack.layers.map((l) => model.cards?.[l.key]).find((c) => !!c) ?? null;
  const now = useRelativeClock(true);
  // "Lands next" only where the base is one it lands on (a merged layer in the middle, or an unread base, gets none).
  const next = landsNextLayer(stack);
  // An agent whose session ended stays named, marked ended; a new review thread can start (Reply gives way).
  const ended = link?.agent?.ended === true;
  const start = startLayer(stack);
  const open = openLayers(stack);
  // What a review thread is about (`handoffStack`): with none yet, the whole stack (a tree: the chain to its top); a new
  // one after its agent ended, the layers that thread had. A tree's sibling left out of that chain shows nothing of
  // its own here.
  const top = open[open.length - 1] ?? stack.layers[stack.layers.length - 1]!;
  const titleId = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // A stack opened from the list: its title takes focus only on a phone (the list stays where the person is otherwise).
    if (phone) heading.current?.focus({ preventScroll: true });
  }, [stack.id, phone]);
  const forge = forgeName(stack);
  const many = open.length > 1;
  // A phone's bar gives way as a thread's header does (headFit.ts; the launchpad's bar too).
  const bar = useRef<HTMLDivElement>(null);
  usePhoneHeadFit(bar, phone, [!!props.stacked, stack.id, useInboxTypeKey()].join('|'));
  // A thread that only named the PR isn't a review of it: the page's rows say so, the stack stays Open, not reviewed.
  const mentioned = linkOnlyNamed(stack, link, props.state.reviews);
  // One review thread at a time: the picker opens only while there is none, or its agent has ended.
  const canStart = open.length > 0 && (!link || ended || mentioned);
  const primary = canStart ? (
    <button
      type="button"
      className="ib-btn ib-pri"
      onClick={(event) => props.onNewReview(reviewBoxPull(stack, { reviewed: false, thread_id: null, link, review: null }, model.links, projects), event.currentTarget)}
      data-pulls-primary={link && !mentioned ? 'again' : 'review'}
    >
      <Icon name="plus" size={15} />
      {link && !mentioned ? 'Start a new review thread' : 'Review with an agent'}
    </button>
  ) : link && !ended ? (
    <button type="button" className="ib-btn ib-pri" onClick={() => props.onOpenThread(link.thread_id)} data-pulls-primary="open">
      <Icon name="questionBubble" size={15} />
      Open review thread
    </button>
  ) : null;
  // The person's own review, in every state: straight into phase 1's review mode (layer by layer for a stack), no stop on the way.
  // A stack's whole diff is the review's own "This layer | Whole stack" switch, not a second button here.
  const openThread = mentioned ? (
    <button type="button" className="ib-btn" onClick={() => props.onOpenThread(link!.thread_id)} data-pulls-open-thread="">
      Open thread
    </button>
  ) : null;
  const openDiff = start ? (
    <button type="button" className="ib-btn" onClick={() => props.onReview(stack.id, start.key, 'layer')} data-pulls-open-diff="">
      <Icon name="code" size={15} />
      Open the diff
    </button>
  ) : null;
  const projects = stackProjects(model, stack);
  const judged = stackRisk(stack, judgments);
  const riskFailure = stackRiskFailure(stack, judgments, riskFailed);
  // How the agent ranked the PR's risk against the person's rules (pulls/risk.ts): under the title, on both pages.
  const riskLines =
    riskFailure || judged ? (
      <>
        {riskFailure && (
          <p className="ib-pr-riskline" data-pulls-risk-line="failed">
            <span className="ib-risk" data-risk="failed">
              {COULD_NOT_RANK}
            </span>
            <span dir="auto">{riskFailure}</span>
          </p>
        )}
        {judged && (
          <p className="ib-pr-riskline" data-pulls-risk-line={judged.level}>
            <span className="ib-risk" data-risk={judged.level}>
              {riskLevelWord[judged.level]} risk
            </span>{' '}
            <span dir="auto">{judged.why}</span>
            {/* A high judgment's places (context notes): the diff opens at the first one. */}
            {riskPlaceCount(judged) > 0 && (
              <button
                type="button"
                className="ib-ctxn-places"
                data-pulls-risk-places={riskPlaceCount(judged)}
                onClick={() => {
                  askRiskPlaces(judged.key);
                  props.onReview(stack.id, judged.key, 'layer');
                }}
              >
                See the {placesWord(riskPlaceCount(judged))}
              </button>
            )}
          </p>
        )}
      </>
    ) : null;
  // One open PR opens its launchpad; a stack of several keeps this page. One that merged or closed while its page was
  // open (held: keptStack.ts) keeps its launchpad, its state mark the forge's, and a thread being started stays.
  const lone = stack.layers.length === 1 ? (start ?? (open.length === 0 ? stack.layers[0]! : null)) : null;
  if (lone) {
    const newReview = (opener: HTMLElement, ask?: 'picture_it') => props.onNewReview(reviewBoxPull(stack, { reviewed: false, thread_id: null, link, review: null }, model.links, projects), opener, ask);
    const hide = () => {
      // The pane closes onto a row that leaves with it: focus goes to the Reviews row now in its place.
      const list = () => document.querySelector('.pn-inbox .ib-lbody');
      const gone = list()?.querySelector(`[data-pulls-row="${CSS.escape(props.item.stack.id)}"]`)?.getAttribute('data-reviews-row');
      if (gone) focusWhenGone(itemsBy(list, 'data-reviews-row'), gone, () => document.querySelector<HTMLElement>('[data-pulls-heading]'));
      props.onClose();
      void hideWithUndo([lone], props.onToast);
    };
    if (drafting && (canStartPullThread(lone, link, projects) || !inboxPullIsOpen(lone))) {
      return (
        <PullThreadStart
          stack={stack}
          pr={lone}
          projects={projects}
          phone={phone}
          stacked={!phone && !!props.stacked}
          onClose={props.onClose}
          onHide={hide}
          onLeave={() => {
            setDrafting(false);
            // Back on the PR's page, on the button that left it.
            requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-pulls-stack="${CSS.escape(stack.id)}"] [data-launch-go="start-thread"]`)?.focus());
          }}
          onGuide={canStart ? (opener) => newReview(opener) : null}
          onDiff={() => props.onReview(stack.id, lone.key, 'layer')}
          onStarted={(threadId, carried) => {
            props.state.reload();
            props.onOpenThread(threadId, true, carried || true);
          }}
          onTaken={(threadId, carried, detail) => {
            props.state.reload();
            props.onOpenThread(threadId, true, carried || undefined);
            props.onToast?.({ icon: 'check', lead: PULL_THREAD_TAKEN, detail }, 8000);
          }}
        />
      );
    }
    return (
      <PullLaunchpad
        stack={stack}
        pr={lone}
        link={link}
        mentioned={mentioned}
        phone={phone}
        stacked={!phone && !!props.stacked}
        now={now}
        heading={heading}
        start={canStart ? { onStart: (opener) => newReview(opener), onPictureIt: (opener) => newReview(opener, 'picture_it') } : null}
        startThread={canStartPullThread(lone, link, projects) ? () => setDrafting(true) : null}
        untiedThread={link ? null : untiedPullThread(lone.key)}
        risk={riskLines}
        ship={<PageShipLog pullKey={lone.key} />}
        onClose={props.onClose}
        onDiff={() => props.onReview(stack.id, lone.key, 'layer')}
        onThread={props.onOpenThread}
        onGuide={(thread, message) => (props.onOpenGuide ? props.onOpenGuide(thread, message) : props.onOpenThread(thread))}
        onPicture={(thread, page) => (props.onOpenPicture ? props.onOpenPicture(thread, page.attachment_id, page.message_id) : props.onOpenThread(thread))}
        onAsked={props.state.reload}
        onHide={hide}
        onToast={props.onToast}
        foot={link?.last && !ended ? <StackReply key={link.thread_id} link={link} agent={agent ?? 'the agent'} onOpenThread={() => props.onOpenThread(link.thread_id)} /> : null}
      />
    );
  }
  return (
    <section className="ib-pane ib-prpane" aria-labelledby={titleId} data-pulls-stack={stack.id}>
      <div ref={bar} className="ib-pr-bar">
        <PullPaneBack phone={phone} stacked={!phone && !!props.stacked} onClose={props.onClose} />
        <a className="ib-pr-ext" href={(many ? top : (start ?? top)).url} target="_blank" rel="noreferrer noopener" data-pulls-open-forge="">
          <Icon name="external" size={15} />
          {phone ? <span className="ib-sr">Open on {forge}</span> : `Open on ${forge}`}
        </a>
        <span className="ib-sp" />
        {!phone && !props.stacked && (
          <Tip content="Close">
            <button type="button" className="ib-iconbtn" onClick={props.onClose} aria-label="Close the stack">
              <Icon name="x" />
            </button>
          </Tip>
        )}
      </div>
      <div className="ib-pr-body">
        <h2 id={titleId} ref={heading} tabIndex={-1} className="ib-pr-h" dir="auto">
          {stackTitle(stack, model.links)}
        </h2>
        <div className="ib-pr-meta">
          <span dir="auto">{stack.host === 'github.com' ? stack.repo : `${stack.host}/${stack.repo}`}</span>
          {stack.layers.length > 1 && <span>{plural(stack.layers.length, pullNounWord(stack.platform))}</span>}
          {phone && next && (
            <span data-pulls-lands-next-head="">
              Lands next: <span className="ib-pr-num">{inboxPullLabel(next)}</span>
            </span>
          )}
          {card && props.onOpenCard && (
            <Tip content="Open its card on the Board">
              <button type="button" className="ib-pr-chip" onClick={() => props.onOpenCard!(card.id)} data-pulls-card={card.id}>
                <Icon name="board" size={13} />
                <span className="ib-pr-chip-k">Board</span>
                <span dir="auto">{card.title}</span>
              </button>
            </Tip>
          )}
        </div>
        {riskLines}
        {link && <ThreadLine link={link} ended={ended} mentioned={mentioned} now={now} />}
        {(primary || openDiff) && (
          <div className="ib-pr-actions">
            {primary}
            {openThread}
            {openDiff}
          </div>
        )}
        <div className="ib-pr-order">
          <div className="ib-pr-order-h">
            <b>{ladderHeading(stack)}</b>
          </div>
          <ol className="ib-pr-ladder" reversed>
            {[...stack.layers].reverse().map((layer) => (
              <Layer key={layer.key} layer={layer} stack={stack} next={next?.key === layer.key} now={now} layerRisk={stack.layers.length > 1 ? judgments[layer.key] : undefined} layerFailed={stack.layers.length > 1 ? riskFailed[layer.key] : undefined} onReview={() => props.onReview(stack.id, layer.key, 'layer')} />
            ))}
            <li className="ib-pr-base" aria-label={`Base branch ${stack.base}`}>
              <span className="ib-pr-dot" aria-hidden="true" />
              <code>{stack.base}</code>
            </li>
          </ol>
        </div>
      </div>
      {link?.last && !ended && <StackReply key={link.thread_id} link={link} agent={agent ?? 'the agent'} onOpenThread={() => props.onOpenThread(link.thread_id)} />}
    </section>
  );
}

/**
 * The review thread's agent, under the title: its tile, "Review thread with Claude Code" and where it stands (the ask
 * on its way, the last answer's time, or none yet), its last words under it; "Claude Code ended" once its session
 * ended. No box. Focus lands here when a thread has just started.
 */
const ThreadLine = forwardRef<HTMLDivElement, { link: InboxPullLink; ended: boolean; mentioned?: boolean; now: number }>(function ThreadLine({ link, ended, mentioned, now }, ref) {
  const name = linkAgentName(link) ?? 'Agent';
  // The ask (the person started it), until the agent's guided review arrives in the thread.
  // A thread started from the PR's page (`thread`) asked for nothing: the launchpad's own rule (`onItsWay`).
  const asked = link.via === 'owner' && (link.ask === 'guide' || link.ask === 'custom') && !link.guide?.review ? (link.ask === 'custom' ? 'Custom curation on the way' : 'Guided review on the way') : null;
  return (
    <div ref={ref} tabIndex={-1} className="ib-pr-thread" data-pulls-thread-line={ended ? 'ended' : asked ? 'asked' : 'live'} data-pulls-thread={link.thread_id}>
      <div className="ib-pr-thread-h">
        <RowAgentTiles participants={undefined} agent={{ kind: 'agent', host: link.agent?.host ?? null }} tip={false} />
        {ended ? (
          <span>
            <b>{name}</b> ended
          </span>
        ) : (
          <>
            <span>
              {mentioned ? 'Thread' : 'Review thread'} with <b>{name}</b>
            </span>
            <span className="ib-mut" data-pulls-ask={asked ? link.ask : undefined}>
              {asked ?? (link.last ? relativeTime(link.last.at, now) : 'No answer yet')}
            </span>
          </>
        )}
      </div>
      {!ended && !asked && link.last && (
        <p className="ib-pr-thread-p" dir="auto">
          {link.last.preview}
        </p>
      )}
    </div>
  );
});

function Layer({ layer, stack, next, now, layerRisk, layerFailed, onReview }: { layer: InboxPull; stack: InboxPullStack; next: boolean; now: number; layerRisk?: InboxPullRiskJudgment; layerFailed?: string; onReview: () => void }) {
  const pill = layerPill(layer);
  const checks = checksWords(layer);
  const base = layerBaseWords(layer, stack);
  const merged = layer.state === 'merged';
  const body = (
    <>
      <span className="ib-pr-lmark ib-bc-mark" data-card-mark={layer.state} data-card-mark-kind="pr" aria-hidden="true">
        <RefMarkIcon kind="pr" state={layer.state} size={15} />
      </span>
      <span className="ib-pr-lmain">
        <span className="ib-pr-l1">
          <span className="ib-pr-num">{inboxPullLabel(layer)}</span>
          {/* Whose move it is on this PR (Your review, Approved, ...): it sits with the PR's number, not alone at the row's end. */}
          {pill && (
            <span className="ib-pr-pill" data-tone={pill.tone}>
              {pill.text}
            </span>
          )}
          <span className="ib-pr-lt" dir="auto">
            {layer.title}
          </span>
          {next && (
            <span className="ib-pr-pill" data-tone="next" data-pulls-lands-next="">
              Lands next
            </span>
          )}
          {layerRisk && <RiskMark judgment={layerRisk} />}
          {!layerRisk && layerFailed && <RiskMark failed={layerFailed} />}
        </span>
        <span className="ib-pr-l2">
          {merged ? (
            <span>
              Merged {layer.merged_at ? relativeWords(layer.merged_at, now) : ''}
              {layer.mine ? ' by you' : ''}
            </span>
          ) : (
            <>
              {inboxPullSizeKnown(layer) && (
                <>
                  <span className="ib-add">+{formatCount(layer.additions)}</span>
                  <span className="ib-del">−{formatCount(layer.deletions)}</span>
                  <span>{plural(layer.files, 'file')}</span>
                </>
              )}
              {checks && (
                <span className="ib-pr-checks" data-checks={layer.checks}>
                  <Icon name={layer.checks === 'success' ? 'check' : layer.checks === 'failure' ? 'x' : 'clock'} size={12} />
                  {checks}
                </span>
              )}
              {base && <span className="ib-pr-basew">{base}</span>}
            </>
          )}
        </span>
      </span>
    </>
  );
  return (
    <li className="ib-pr-layer" data-pulls-layer={layer.key} data-state={layer.state}>
      {merged || layer.state === 'closed' ? (
        <div className="ib-pr-lrow">{body}</div>
      ) : (
        <button type="button" className="ib-pr-lrow" onClick={onReview} aria-label={`Open diff ${inboxPullLabel(layer)} ${layer.title}${next ? ', lands next' : ''}`}>
          {body}
          <span className="ib-pr-lgo" aria-hidden="true">
            Open diff
            <Icon name="chevR" size={13} />
          </span>
        </button>
      )}
    </li>
  );
}

/** Reply at the foot: one reply into the agent's thread, to its last message, as the thread's reply box sends it. */
function StackReply({ link, agent, onOpenThread }: { link: InboxPullLink; agent: string; onOpenThread: () => void }) {
  const [open, setOpen] = useState(false);
  const [words, setWords] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const key = useRef<string | null>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const sendKeys = useShortcutAria({ scope: inboxThreadShortcuts, action: 'send' });
  useEffect(() => {
    if (open) box.current?.focus();
  }, [open]);
  // Escape never closes the pane over words in the open box (paneWords.ts). Cancelled, the box is shut and holds nothing
  // back: Escape closes the pane and the words go with it, as they do by its ×.
  useUnsentPaneWords(open && words.trim() !== '');
  const send = async () => {
    const text = words.trim();
    if (!text || sending || !link.last) return;
    setSending(true);
    setError(null);
    key.current ??= newUuid();
    try {
      await inboxApi.reply(link.last.message_id, { idempotency_key: key.current, words: text, questions: [] });
      key.current = null;
      setWords('');
      setOpen(false);
      setSent(true);
    } catch (cause) {
      setError(cause instanceof InboxApiError || cause instanceof Error ? cause.message : 'Your reply was not sent.');
    } finally {
      setSending(false);
    }
  };
  return (
    <div className="ib-pr-replyfoot" data-pulls-reply="">
      {open ? (
        <div className="ib-pr-replybox">
          <textarea
            ref={box}
            className="ib-pr-replyin"
            rows={3}
            value={words}
            placeholder={`Reply to ${agent}`}
            aria-label={`Reply to ${agent}`}
            onChange={(event) => setWords(event.target.value)}
            onKeyDown={(event) => {
              if (holdsImeEscape(event)) return;
              // The registry's Send (`inboxThreadShortcuts.send`, Mod+Enter), as the thread's reply box and compose match it.
              if (!event.nativeEvent.isComposing && resolveShortcutBindings(inboxThreadShortcuts.shortcuts.send).some((binding) => matchesShortcutBinding(event.nativeEvent, binding))) {
                event.preventDefault();
                void send();
              } else if (event.key === 'Escape' && !words.trim()) {
                event.preventDefault();
                setOpen(false);
              }
            }}
            disabled={sending}
          />
          {error && (
            <div className="ib-error" role="alert">
              {error}
            </div>
          )}
          <div className="ib-pr-replyacts">
            <span className="ib-mut">Goes to {agent}’s thread</span>
            <span className="ib-sp" />
            <button type="button" className="ib-btn" onClick={() => setOpen(false)} disabled={sending}>
              Cancel
            </button>
            <button type="button" className="ib-btn ib-pri" onClick={() => void send()} disabled={sending || !words.trim()} aria-keyshortcuts={sendKeys} data-pulls-reply-send="">
              {sending ? 'Sending…' : 'Send'}
            </button>
          </div>
        </div>
      ) : (
        <div className="ib-pr-replyrow">
          <button
            type="button"
            className="ib-pr-replybtn"
            onClick={() => {
              setSent(false);
              setOpen(true);
            }}
            data-pulls-reply-open=""
          >
            <Icon name="reply" size={15} />
            <b>Reply</b> <span className="ib-mut">to {agent}</span>
          </button>
          {sent && (
            <span className="ib-pr-sent" role="status">
              Sent.{' '}
              <button type="button" className="ib-pr-linkbtn" onClick={onOpenThread}>
                Open the thread
              </button>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
