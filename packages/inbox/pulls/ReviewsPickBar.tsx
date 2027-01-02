/**
 * Reviews' picks' bar (reviewPicks.tsx), in the list header's place while picking, one row as the thread list's
 * (PickBar.tsx): the box over every row drawn, the count, then Docket, Approve, Merge, ⋯ (Mark reviewed or Mark not
 * reviewed, Hide N pull requests, Close N last in the warning colour), and Done. An action shows only while it applies
 * to at least one picked PR. Each acts on every open PR of the picked rows (a stack's row, its open layers), through
 * the single action's own route (prs/bulkActions.ts, which the Pull requests board shares).
 *
 *  - Docket is a toggle, pressed while every picked PR is in the docket (its press takes them out), as the PR page's.
 *  - Mark reviewed, Docket and Hide act at once (Hide's toast has Undo).
 *  - Approve and Merge take a second click: the button turns into Confirm and a note under the bar says how many go,
 *    that it can't be taken back, each PR that goes and why each other one stays (the board's words, bulkMerge.ts and
 *    bulkApprove.ts). A click anywhere else, or Escape, drops it; so does a pick, or a refresh that changes what would
 *    go. The second press must be its own (bulkActions.ts `useDeliberateConfirm`): not a double-click, not a held key.
 *  - Close closes every pick with no confirm: Close's toast with Undo, as the board's.
 * After a run what went leaves the picks; what stayed stays picked with its reason on its row, and one toast sums it.
 * A Merge that took every pick ends picking; each row it merged shows merged at once (mergedHere.ts).
 * A phone: the bar is the count and Done; the actions are a sheet at the bottom edge, the note above them.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Menu } from '@base-ui/react/menu';
import { inboxPullRepoKey, type InboxPull, type InboxPullsAnswer } from '@plannotator/core/inbox-types';
import { formatCount } from '@plannotator/core/inbox-format';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { Icon } from '../icons';
import { PickBox } from '../components/PickBar';
import { Tip } from '../components/Tip';
import { useToastAbove } from '../toastAbove';
import { inboxListPickShortcuts } from '../shortcuts/listPick.shortcuts';
import { inOverlay, isComposingKey, isEditableTarget, keyTarget, modalOpen } from '../shortcuts/guards';
import { cantMergeLine, confirmWords, farMergeLine, mergePlan, refusedLine } from '../prs/bulkMerge';
import { approveConfirmWords, approvePlan } from '../prs/bulkApprove';
import { approveOne, closeOne, marksBeforeClose, mergeOne, pullsRan, reopenClosed, runEach, runToast, skippedWords, useBulkRun, useDeliberateConfirm, type Toast } from '../prs/bulkActions';
import { closedToast, closePlan, CLOSE_UNDO_MS, runningWords, type RunOutcome } from '../prs/bulkClose';
import { keepClosed } from '../prs/closedUndo';
import { noteMergedHere } from './mergedHere';
import { BulkConfirmList } from '../prs/BulkConfirmList';
import { useBarFit } from '../prs/useBarFit';
import { DocketGlyph } from './DocketMark';
import { ADD_TO_DOCKET, changeDocketWithToast, docketChoices, DOCKET_WORD, REMOVE_FROM_DOCKET, rowOpenPulls, useDocket } from './docket';
import { MARK_NOT_REVIEWED, MARK_REVIEWED, markChoices, markReviewedWithToast, useReviewedMarks } from './reviewedMarks';
import { hideWords } from './ReviewsList';
import { repoLabels, repoName } from './labels';
import type { ReviewPicks } from './reviewPicks';

type Confirming = { verb: 'merge' | 'approve'; targets: string };

export interface ReviewsPickBarProps {
  picks: ReviewPicks;
  model: InboxPullsAnswer;
  phone: boolean;
  onToast?: Toast;
  /** Read the list again: a run changed something on the forge. */
  onRan: () => void;
  /** Hide these PRs (the page's own Hide: a pane open on one of them closes); true when they hid. */
  onHide: (pulls: InboxPull[]) => Promise<boolean>;
}

/** What the bar's confirm pins (with the picked PRs): the PRs and the heads it was asked for. */
const targetsOf = (pulls: readonly InboxPull[]) => JSON.stringify(pulls.map(({ key, head_sha, base, machine }) => [key, head_sha, base, machine]));

export function ReviewsPickBar({ picks, model, phone, onToast, onRan: readList, onHide }: ReviewsPickBarProps) {
  // The list and the board beside it read the forges again.
  const onRan = () => {
    readList();
    pullsRan();
  };
  const rows = picks.rows;
  // The picked rows' open PRs, in the order drawn, each once.
  const pulls = useMemo(() => [...new Map(rows.flatMap(rowOpenPulls).map((pull) => [pull.key, pull] as const)).values()], [rows]);
  const stacks = useMemo(() => rows.flatMap((row) => row.stacks), [rows]);
  const merge = useMemo(() => mergePlan(pulls, (key) => stacks.find((stack) => stack.layers.some((layer) => layer.key === key)) ?? null), [pulls, stacks]);
  const approve = useMemo(() => approvePlan(pulls, model.machines), [pulls, model.machines]);
  const closing = useMemo(() => closePlan(pulls), [pulls]);
  const docketing = docketChoices(pulls, useDocket());
  const marking = markChoices(pulls, useReviewedMarks());
  const run = useBulkRun();
  const [asked, setAsked] = useState<Confirming | null>(null);
  const pinOf = (verb: Confirming['verb']) => `${pulls.map((pull) => pull.key).join('\n')}\n${targetsOf(verb === 'merge' ? merge.merge : approve.approve)}`;
  const confirming = asked && asked.targets === pinOf(asked.verb) && !run ? asked : null;
  // A confirm whose picks or targets changed (a pick, a moved head, a refresh) is dropped, never only hidden: it can't
  // come back by itself when they change back.
  useEffect(() => {
    if (asked && !confirming) setAsked(null);
  }, [asked, confirming]);
  const deliberate = useDeliberateConfirm();
  const sheet = useToastAbove();
  const n = rows.length;
  // The ⋯'s menu portals into the Inbox's root, as the thread list's bar's.
  const moreRef = useRef<HTMLButtonElement>(null);
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPortal(moreRef.current?.closest<HTMLElement>('.pn-inbox') ?? null), [n > 0, run === null]);

  // A click anywhere but the Confirm drops it.
  useEffect(() => {
    if (!confirming) return;
    const onDown = (event: PointerEvent) => {
      if ((event.target as Element | null)?.closest?.('[data-reviews-confirm-button]')) return;
      setAsked(null);
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [confirming]);
  // Escape: the confirm first, then picking (the thread list's Escape), once nothing inside the page took it.
  useShortcutScope({
    scope: inboxListPickShortcuts,
    target: 'document',
    handlers: {
      leavePicks: {
        when: (event) => {
          if (run || event.defaultPrevented || isComposingKey(event) || modalOpen()) return false;
          const from = keyTarget(event);
          return !(from && (isEditableTarget(from) || inOverlay(from) || from.closest('[role="menu"], [role="listbox"], [aria-expanded="true"]')));
        },
        handle: () => (confirming ? setAsked(null) : leave()),
      },
    },
  });

  // A run takes the bar's actions away from under the focus: it goes to the count, never to the page.
  const countRef = useRef<HTMLSpanElement>(null);
  const keepFocus = () =>
    setTimeout(() => {
      const at = document.activeElement;
      if (!at || at === document.body) countRef.current?.focus({ preventScroll: true });
    });
  // Done (or Escape) takes the bar away: the focus goes to the first row that was picked, else the list's first row.
  const leave = () => {
    const first = rows[0]?.id ?? null;
    const list = countRef.current?.closest('.ib-prlist') ?? document;
    picks.leave();
    setTimeout(() => {
      const at = document.activeElement;
      if (at && at !== document.body) return;
      const row = (first && list.querySelector<HTMLElement>(`[data-reviews-row="${CSS.escape(first)}"]`)) || list.querySelector<HTMLElement>('[data-reviews-row]');
      row?.focus({ preventScroll: true });
    });
  };

  /** After a run: what went leaves the picks, the rest stay with their words, one toast sums it, the list is read again. */
  const finish = (verb: 'merge' | 'approve', outcomes: readonly RunOutcome[], skipped: readonly { pull: InboxPull; why: string }[]) => {
    const failed = new Map<string, string>();
    for (const { pull, why } of skipped) failed.set(pull.key, skippedWords(verb, why));
    for (const outcome of outcomes) if (!outcome.ok) failed.set(outcome.pull.key, outcome.why);
    const went = outcomes.flatMap((outcome) => (outcome.ok ? [outcome.pull] : []));
    if (verb === 'merge' && failed.size === 0) leave();
    else picks.afterRun(failed, new Set(went.map((pull) => pull.key)));
    onToast?.(runToast(verb, went, failed.size), CLOSE_UNDO_MS);
    if (went.length > 0) onRan();
  };
  const press = (verb: 'merge' | 'approve', event: { detail: number }) => {
    if (run) return;
    const plan = verb === 'merge' ? merge.merge : approve.approve;
    if (!confirming || confirming.verb !== verb) {
      deliberate.arm();
      setAsked({ verb, targets: pinOf(verb) });
      return;
    }
    // A double-click's second click, or a press too soon after the first, confirms nothing.
    if (!deliberate.confirms(event)) return;
    setAsked(null);
    keepFocus();
    if (verb === 'merge') void runEach('merge', plan, mergeOne, (pull) => noteMergedHere(pull)).then((outcomes) => finish('merge', outcomes, merge.skip));
    else void runEach('approve', plan, approveOne).then((outcomes) => finish('approve', outcomes, approve.skip));
  };
  /** Close: no confirm (the toast's Undo is the pause, as the board's); what the host refused stays picked with its words. */
  const close = () => {
    if (run) return;
    const list = closing.close;
    const labels = repoLabels(stacks);
    // Their docket places and Reviewed marks, before the server forgets them: Undo puts them back.
    const marks = marksBeforeClose(list);
    let firstAt = 0;
    keepFocus();
    void runEach('close', list, closeOne, () => void (firstAt ||= Date.now())).then((sent) => {
      const outcomes = [...sent, ...closing.skip];
      const closed = outcomes.flatMap((outcome) => (outcome.ok ? [outcome.pull] : []));
      picks.afterRun(new Map(outcomes.flatMap((outcome) => (outcome.ok ? [] : [[outcome.pull.key, outcome.why] as const]))), new Set(closed.map((pull) => pull.key)));
      if (closed.length === 0) return;
      const repos = Object.fromEntries(closed.map((pull) => inboxPullRepoKey(pull.host, pull.repo)).map((key) => [key, labels.get(key) ?? repoName(key.slice(key.indexOf('/') + 1))]));
      const batch = keepClosed(closed, firstAt, repos, marks);
      onToast?.({ icon: 'check', about: `close ${batch.id}`, ...closedToast(closed, (key) => repos[key] ?? key), onUndo: () => reopenClosed(batch.id, onToast, onRan), noKey: true }, CLOSE_UNDO_MS);
      onRan();
    });
  };

  const confirmButton = (verb: 'merge' | 'approve', label: string, className: string) => (
    <button
      type="button"
      className={className}
      onClick={(event) => press(verb, event)}
      onKeyDown={deliberate.onKeyDown}
      data-confirm={confirming?.verb === verb ? '' : undefined}
      aria-describedby={confirming?.verb === verb ? 'ib-rvpick-note' : undefined}
      data-reviews-confirm-button=""
      data-reviews-bulk={verb}
      data-size-as={confirming?.verb === verb ? label : 'Confirm'}
    >
      {confirming?.verb === verb ? 'Confirm' : label}
    </button>
  );
  const docketPressed = !docketing.add && docketing.remove;
  // One row however narrow the column (prs/useBarFit.ts, measured on the bar): Docket goes into the ⋯ first, then the
  // buttons draw tighter (reviewPicks.css).
  const barRef = useRef<HTMLDivElement>(null);
  const acts = n > 0 && !run;
  // An armed confirm holds the bar as it was (the step, so Docket stays where it was; Approve and Merge already as wide
  // as "Confirm"): the second press at the first one's spot is Confirm, never a neighbour.
  const fit = useBarFit(barRef, !phone && acts, `${n} ${approve.approve.length} ${merge.merge.length} ${docketing.add || docketing.remove}`, !!confirming);
  const docketInMore = !phone && fit !== 'full';
  const docketButton = (className: string) =>
    (docketing.add || docketing.remove) && (
      <Tip content={docketPressed ? REMOVE_FROM_DOCKET : ADD_TO_DOCKET}>
        <button type="button" className={className} aria-pressed={docketPressed} onClick={() => void changeDocketWithToast(pulls, !docketPressed, onToast)} data-reviews-bulk="docket">
          {DOCKET_WORD}
        </button>
      </Tip>
    );
  const more = (className: string, trigger: React.ReactNode) => (
    <Menu.Root modal={false}>
      <Menu.Trigger ref={moreRef} className={className} aria-label="More for the selected pull requests" data-reviews-bulk="more">
        {trigger}
      </Menu.Trigger>
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side={phone ? 'top' : 'bottom'} align="end" sideOffset={4} data-phone={phone ? '' : undefined}>
          <Menu.Popup className="ib-pm" aria-label={`${formatCount(n)} selected`} data-reviews-bulk-menu="">
            {/* A bar too narrow for Docket (a 380 px column, a three-digit count, the window's controls): it is here. */}
            {docketInMore && (docketing.add || docketing.remove) && (
              <Menu.Item className="ib-pmi" label={docketPressed ? REMOVE_FROM_DOCKET : ADD_TO_DOCKET} onClick={() => void changeDocketWithToast(pulls, !docketPressed, onToast)} data-reviews-bulk="docket">
                {docketPressed ? <Icon name="x" size={15} /> : <DocketGlyph size={15} />}
                {docketPressed ? REMOVE_FROM_DOCKET : ADD_TO_DOCKET}
              </Menu.Item>
            )}
            {marking.mark && (
              <Menu.Item className="ib-pmi" label={MARK_REVIEWED} onClick={() => void markReviewedWithToast(pulls, true, onToast)} data-reviews-bulk="reviewed">
                <Icon name="checkCircle" size={15} />
                {MARK_REVIEWED}
              </Menu.Item>
            )}
            {marking.unmark && (
              <Menu.Item className="ib-pmi" label={MARK_NOT_REVIEWED} onClick={() => void markReviewedWithToast(pulls, false, onToast)} data-reviews-bulk="not-reviewed">
                <Icon name="x" size={15} />
                {MARK_NOT_REVIEWED}
              </Menu.Item>
            )}
            <Menu.Item className="ib-pmi" label={hideWords(pulls)} onClick={() => void onHide(pulls).then((hid) => hid && leave())} data-reviews-bulk="hide">
              <Icon name="eyeOff" size={15} />
              {hideWords(pulls)}
            </Menu.Item>
            {closing.close.length > 0 && <Menu.Separator className="ib-pm-sep" />}
            {closing.close.length > 0 && (
              <Menu.Item className="ib-pmi ib-rvpick-danger" label={`Close ${closing.close.length}`} onClick={close} data-reviews-bulk="close">
                <Icon name="xCircle" size={15} />
                Close {closing.close.length}
              </Menu.Item>
            )}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );

  // The confirm's note: how many go and that it can't be taken back (its first sentence strong), then each PR.
  const plan = confirming?.verb === 'merge' ? merge.merge : approve.approve;
  const far = confirming?.verb === 'merge' ? farMergeLine(plan, model.machines) : null;
  const words = confirming ? `${confirming.verb === 'merge' ? confirmWords(plan.length, phone) : approveConfirmWords(plan.length, phone)}${far ? ` ${far}` : ''}` : '';
  const cut = words.indexOf('. ') + 1;
  const note = confirming && (
    <div className="ib-rvpick-note" id="ib-rvpick-note" data-reviews-confirm={confirming.verb}>
      <p className="ib-rvpick-say">
        <b>{words.slice(0, cut)}</b>
        {words.slice(cut)}
      </p>
      <BulkConfirmList
        go={plan}
        stay={
          confirming.verb === 'merge'
            ? merge.skip.map(({ pull, why }) => ({ key: pull.key, line: cantMergeLine(pull, why) }))
            : approve.skip.map(({ pull, why }) => ({ key: pull.key, line: refusedLine(pull, why) }))
        }
      />
    </div>
  );
  const running = run && (
    <span className="ib-prs-merging" role="status" data-reviews-running={run.verb}>
      {runningWords(run.verb, run.done, run.total)}
    </span>
  );
  return (
    <>
      <div ref={barRef} className="ib-lhead ib-pickbar ib-rvpick" role="toolbar" aria-label="Selected pull requests" data-reviews-pick-bar="">
        <PickBox state={picks.drawnState} label="Select all" onPick={() => !run && picks.pickDrawn()} />
        <span ref={countRef} className="ib-pick-n" role="status" tabIndex={-1} data-reviews-pick-count={n}>
          {n > 0 && (phone ? `${formatCount(n)} selected` : <>{formatCount(n)}<span className="ib-sr"> selected</span></>)}
        </span>
        {!phone && running}
        {!phone && acts && (
          <>
            {/* Always drawn, so the bar measures the same: a narrow fit hides it (reviewPicks.css) and the ⋯ has it. */}
            {docketButton('ib-pick-btn')}
            {approve.approve.length > 0 && confirmButton('approve', 'Approve', 'ib-pick-btn')}
            {merge.merge.length > 0 && confirmButton('merge', 'Merge', 'ib-pick-btn')}
            {more('ib-pick-btn ib-pick-ico', <Icon name="dots" size={16} />)}
          </>
        )}
        <button type="button" className="ib-pick-btn ib-pick-end" onClick={leave} disabled={!!run} data-reviews-pick-done="">
          Done
        </button>
        {!phone && note}
      </div>
      {phone && (n > 0 || run) && (
        <div ref={sheet} className="ib-picksheet ib-rvpick-sheet" role="toolbar" aria-label="Selected pull requests" data-reviews-pick-sheet="">
          {note}
          {running}
          {acts && (
            <div className="ib-rvpick-tools">
              {docketButton('ib-pick-tool')}
              {approve.approve.length > 0 && confirmButton('approve', 'Approve', 'ib-pick-tool')}
              {merge.merge.length > 0 && confirmButton('merge', 'Merge', 'ib-pick-tool')}
              {more('ib-pick-tool', <Icon name="dots" size={20} />)}
            </div>
          )}
        </div>
      )}
    </>
  );
}
