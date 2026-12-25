import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode, type Ref } from 'react';
import { Menu } from '@base-ui/react/menu';
import { formatCount, whenTime } from '../format';
import { Icon } from '../icons';
import {
  openActionState,
  openItemsHeading,
  openCounts,
  openItemsLabel,
  openItemsUrgency,
  openQuestionsHeading,
  openQuestionsLabel,
  openQuestionPlaceWords,
  openQuestionState,
  openQuestionSkippable,
  openQuestionSkipped,
  skipAllCandidates,
  skipSelection,
  type OpenActionItem,
  type OpenQuestion,
  type OpenQuestionPlace,
  type OpenQuestionState,
} from '../openQuestions';
import { isInboxPermissionSession } from '@plannotator/core/inbox-permission';
import { Tip } from './Tip';
import { pickWords } from './ReplacedQuestion';
import { plainLabel } from '../folding';
import { decideThreadLabel } from '../decisions/entry';
import { ListCheckGlyph } from '../threadPane/ListCheckGlyph';
import { drawOpenQuestionsForm, drawStepsFit, fitFootRow, footFitCandidates, footFitCandidatesWithSteps, laidOutChildren, markFootClose, openQuestionsFormText, type FootFit, type OpenQuestionsLabelForm } from '../footFit';

/** A row's Stopped or Holds up, as its name says it. */
const stateWordsOf = (state: OpenQuestionState): string => (state?.kind === 'stopped' ? 'Stopped' : state?.kind === 'holds' ? `Holds up ${state.count}` : '');

/** What "Skip…" says on hover (and as its description): it is not sent now. */
const SKIP_MODE_TIP = 'Choose questions to skip. Skips ride your next Send.';

/** The Re-ask item at the list's foot (owner, 2026-10-23): what the foot's Re-ask button did. */
export interface OpenQuestionsReask {
  /** "Re-ask in one new message" / "Re-ask in a new message". */
  label: string;
  /** What pressing it does (the old button's tooltip). */
  tooltip: string;
  /** A Re-ask is being sent: the item is disabled. */
  busy: boolean;
  onReask: () => void;
}

/**
 * Decision mode's one way in (experimental, approval "inbox-decision-mode",
 * thread only since the owner's 2026-10-27 call): "Decide these N", the
 * list's first row. The caller passes it only while decision mode is on and
 * one or more of this thread's decisions wait (`decideEntryShown`).
 */
export interface OpenQuestionsDecide {
  /** The thread's decisions in the queue (the projection's, for this thread). */
  count: number;
  onDecide: () => void;
}

export interface OpenQuestionsButtonProps {
  questions: readonly OpenQuestion[];
  /**
   * The open action items (owner, 2026-10-30): counted beside the questions
   * ("2 questions, 1 action item", or "1 open action item" alone) and listed
   * after them; a row takes the person to its checklist row. No Skip or select
   * mode for them: those stay with the questions.
   */
  actions?: readonly OpenActionItem[];
  /** Re-ask, when it is offered: one item at the list's foot. */
  reask?: OpenQuestionsReask | null;
  /** "Decide these N" (decision mode), when it is offered: the list's first row. */
  decide?: OpenQuestionsDecide | null;
  /** Opens the thread pane on Waiting on you (threadPane/), when the thread offers it: a quiet item in the last row. */
  onPane?: (() => void) | null;
  /** The button itself, for whoever puts focus back on it (the Re-ask route choice's Cancel). */
  triggerRef?: Ref<HTMLButtonElement>;
  /** A phone: the button reads "5 open" at most, the list is a bottom sheet with 44 px targets. */
  phone: boolean;
  /** Where each card sits now, measured when the list opens. */
  measure: () => ReadonlyMap<string, OpenQuestionPlace>;
  /** A row was chosen: scroll to its card (opening a folded message) and ring it. */
  onPick: (question: OpenQuestion) => void;
  /** An action item's row was chosen: scroll to its checklist row (opening a folded message) and ring it. */
  onPickAction?: (action: OpenActionItem) => void;
  /**
   * Skipping from the list (approval "oq-skip-select", variant A): "Skip…"
   * enters a select mode, and its button sets these questions skipped (true)
   * or not (false), each exactly as its card's own Skip / Unskip does (a pick
   * saved as skipped, which goes with the next Send). Absent: no "Skip…".
   */
  onSetSkipped?: (questions: readonly OpenQuestion[], skipped: boolean) => void;
  /**
   * The form the whole foot row chose so that the buttons and the draft
   * status share one line (footFit.ts `fitWholeFootRow`): drawn as it is, no
   * fitting of its own. Null or absent: the button fits itself among the buttons.
   */
  rowForm?: OpenQuestionsLabelForm | null;
  /**
   * A key (Q, shortcuts/thread.shortcuts.ts `openItems`) asks for the list: each increase opens it, as a press does,
   * with focus on the first row. Absent or unchanged: nothing. Already open: nothing (Q is the menu's type-ahead then).
   */
  openRequest?: number;
  /** The button's keycap and `aria-keyshortcuts`, from the registry (the caller reads them; this draws them). */
  keyHint?: ReactNode;
  keyShortcuts?: string;
  /**
   * What this Send does with the unanswered questions (approval "reply-bar-pairs", which moved the foot's
   * "N questions stay open · Skip them" chip here; approval "inbox-explicit-skip"): the list's first row, and
   * "N to skip" on the button once skipped. Absent or no unanswered question: no row.
   */
  skip?: OpenQuestionsSkip | null;
  /** Drawn inside another panel, which this closes (`jumped`: focus is on its way to a card): the list alone, with no button. */
  within?: (jumped: boolean) => void;
}

type PlainItem = ComponentProps<'button'> & { label?: string; closeOnClick?: boolean };
/** The list's items as plain buttons, where no menu holds them. */
const PLAIN_ITEMS = {
  Item: ({ label: _label, closeOnClick: _close, ...rest }: PlainItem) => <button type="button" data-disabled={rest.disabled ? '' : undefined} {...rest} />,
  CheckboxItem: ({ label: _label, closeOnClick: _close, checked, onCheckedChange, ...rest }: PlainItem & { checked: boolean; onCheckedChange: (on: boolean) => void }) => (
    <button type="button" role="checkbox" aria-checked={checked} data-checked={checked ? '' : undefined} data-disabled={rest.disabled ? '' : undefined} onClick={() => onCheckedChange(!checked)} {...rest} />
  ),
  Separator: ({ className }: { className?: string }) => <div role="separator" className={className} />,
};

/** The list's skip row: the count it speaks of, whether this Send keeps them open (the default), and the toggle. */
export interface OpenQuestionsSkip {
  count: number;
  keepOpen: boolean;
  onToggle: () => void;
}

/** The skip row's words: "6 stay open when you send" / "6 skipped when you send". */
export function skipRowWords(skip: OpenQuestionsSkip): string {
  const n = formatCount(skip.count);
  return skip.keepOpen ? `${n} ${skip.count === 1 ? 'stays' : 'stay'} open when you send` : `${n} skipped when you send`;
}

/**
 * The "N open questions" button in the thread's foot and the short list it
 * opens (approval "inbox-thread-open-questions", option A): one row per open
 * question with its prompt, its state (Stopped, Holds up, or the draft pick)
 * and where its card is. Choosing a row takes the person to the real card;
 * nothing is answered here. Base UI's Menu carries the keys (arrows,
 * Home/End, type-ahead; Escape and Tab close, focus back to the button) and
 * `aria-haspopup` / `aria-expanded` on the button. On a phone the list is a
 * sheet from the bottom edge, as the project menu's. Q opens it (`openRequest`).
 *
 * The label takes the longest form that keeps the foot's buttons on one line
 * ("5 open questions", "5 open", "5"; footFit.ts), trying each on the row's
 * usual spacing and then a tighter one; a phone tries the long form first too.
 * The name always holds the whole count.
 */
export function OpenQuestionsButton({ questions, actions = [], reask = null, decide = null, onPane = null, triggerRef, phone, measure, onPick, onPickAction, onSetSkipped, rowForm = null, openRequest = 0, keyHint = null, keyShortcuts, skip = null, within }: OpenQuestionsButtonProps) {
  const [open, setOpen] = useState(!!within);
  const Items = within ? PLAIN_ITEMS : Menu;
  /** Select mode (approval "oq-skip-select"): rows are checkboxes; ticks save nothing until the bar's button. */
  const [selecting, setSelecting] = useState(false);
  const [tickedIds, setTickedIds] = useState<ReadonlySet<string>>(new Set());
  /**
   * What "Skip all N" covers, taken when select mode starts: a question that lands while the person
   * is choosing is never skipped by it (it is the snapshot met with the questions open now).
   */
  const [skipAllIds, setSkipAllIds] = useState<ReadonlySet<string>>(new Set());
  /** After entering or leaving select mode, where focus goes: the first row, or "Skip…". */
  const focusAfter = useRef<'row' | 'skip' | null>(null);
  /**
   * Back at rest from select mode, until the list next opens: no "Work and decisions". At rest it sits where the bar's
   * Apply was, so a second press there (a double click on "Skip N") would open the pane; without it the last row is
   * as it was before the pane came, "Skip…" in that place.
   */
  const [fromSelect, setFromSelect] = useState(false);
  const popupRef = useRef<HTMLDivElement>(null);
  const [places, setPlaces] = useState<ReadonlyMap<string, OpenQuestionPlace>>(new Map());
  const trigger = useRef<HTMLButtonElement>(null);
  /** A row was chosen: focus goes to its card, not back to the button. */
  const picked = useRef(false);
  // The list is drawn inside the window's root, so the window's styles (and theme) reach it.
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setPortal(trigger.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  // The button counts both kinds: "3 open questions", "1 open action item", "2 questions, 1 action item". Only the
  // unanswered questions: one picked and not sent is the draft's to count (approval "reply-bar-pairs"); its row stays.
  const { questions: n, actions: a } = openCounts(questions, actions);
  // Only a launched agent's permission prompts wait (no other question, no action item): "1 permission waiting" (screen 09).
  const permission = a === 0 && n > 0 && questions.every((q) => isInboxPermissionSession(q.question.asked_by_agent_id));
  // This Send skips the questions the skip row counted: "6 to skip", with the skip glyph (its count, not the unanswered
  // ones now: a question that lands after Skip them stays open).
  const skipRow = skip && skip.count > 0 ? skip : null;
  const skipping = skipRow !== null && !skipRow.keepOpen;
  const skipCount = skipping ? skipRow.count : null;
  // Every listed question answered in the draft (and no action item): the icon alone, "? ⌄" (approval "reply-bar-pairs").
  const answered = n + a === 0 && questions.length > 0;
  // "Stopped" or "Holds up 2" beside the count, in amber. While this Send skips the questions ("6 to skip") only the
  // action items, which it never skips, can say it.
  const urgency = stateWordsOf(openItemsUrgency(skipCount === null ? questions : [], actions));
  /** Said once the skip row's toggle is pressed, in the list's live region: the row's words now. */
  const [said, setSaid] = useState('');
  const reaskTipId = useId();
  const skipTipId = useId();
  // The long form first on a phone too (owner, 2026-10-30: "it should say both"); "5 open" and "5" when it does not fit.
  const max: OpenQuestionsLabelForm = 'full';
  const [fitted, setFitted] = useState<FootFit>({ form: max, tight: false });
  const words = useRef<HTMLSpanElement>(null);
  /** What the last fit was made for: the row's width, the other buttons' words, the count. */
  const fittedFor = useRef('');
  /**
   * The longest form that keeps the row's buttons on one line, tried on the page itself (footFit.ts). Only
   * when the row's width, the buttons beside it or the count changed since the last fit.
   */
  const fit = useCallback(
    (force = false) => {
      const button = trigger.current;
      const buttons = button?.parentElement;
      const row = buttons?.parentElement;
      if (!button || !words.current || !buttons || !row) return;
      if (rowForm) {
        // The row chose: draw it (the row's own fit already left the page this way).
        fittedFor.current = `row:${rowForm}|${n}|${a}|${permission}|${skipCount}|${answered}`;
        const next = { form: rowForm, tight: false };
        drawOpenQuestionsForm(button, next);
        // The row's `steps` step narrows the checklist there (data-fit), not this fit.
        drawStepsFit(buttons, false);
        setFitted((current) => (current.form === next.form && current.tight === next.tight ? current : next));
        return;
      }
      const others = laidOutChildren(buttons)
        .filter((el) => el !== button)
        .map((el) => el.textContent ?? '')
        .join('|');
      // Space reserved for Stop and fonts can change after mount without changing the
      // outer width. Refit if the controls wrapped in the meantime.
      const { width, height } = row.getBoundingClientRect();
      const key = `${width}|${height}|${n}|${a}|${permission}|${skipCount}|${answered}|${urgency}|${max}|${others}`;
      if (!force && key === fittedFor.current) return;
      fittedFor.current = key;
      markFootClose(buttons);
      // The checklist button beside it gives way first (its chevron), so these words stay whole longest.
      const withSteps = buttons.querySelector(':scope > [data-steps-line]') !== null;
      const apply = (next: FootFit & { steps?: boolean }) => {
        drawOpenQuestionsForm(button, next);
        drawStepsFit(buttons, next.steps === true);
      };
      const candidates: (FootFit & { steps?: boolean })[] = withSteps ? footFitCandidatesWithSteps(max) : footFitCandidates(max);
      const next = fitFootRow(buttons, candidates, apply) ?? { form: max, tight: false };
      // The page now shows `next` (or the longest form, where there is no layout): React draws the same.
      apply(next);
      setFitted((current) => (current.form === next.form && current.tight === next.tight ? current : next));
    },
    [n, a, permission, skipCount, answered, urgency, max, rowForm],
  );
  // Every render: a button beside it may have come or gone (Send, 👍) with no resize.
  useLayoutEffect(() => fit());
  useEffect(() => {
    const row = trigger.current?.parentElement?.parentElement;
    if (!row || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => fit());
    observer.observe(row);
    // Words measured in a fallback font fit differently once the real one loads.
    void document.fonts?.ready.then(() => fit(true));
    return () => observer.disconnect();
  }, [fit]);
  const form = rowForm ?? fitted.form;
  const tight = rowForm ? false : fitted.tight;
  // The button can go while its list is open (the last open questions were answered elsewhere): focus would
  // fall to the page with the list, so it goes to the foot's Reply (or Edit draft) instead.
  const openRef = useRef(false);
  openRef.current = open;
  useEffect(() => {
    const row = trigger.current?.parentElement ?? null;
    return () => {
      if (!openRef.current || !row) return;
      setTimeout(() => {
        const active = document.activeElement;
        if (active && active !== document.body) return;
        if (!row.isConnected) return;
        row.querySelector<HTMLElement>('[data-reply-button]')?.focus();
      }, 0);
    };
  }, []);
  // Skipping: what this Send skips, then the action items, which it never skips ("3 questions skipped when you send,
  // 1 open action item").
  const counted =
    skipCount !== null
      ? `${formatCount(skipCount)} question${skipCount === 1 ? '' : 's'} skipped when you send${a > 0 ? `, ${openQuestionsLabel(a, 'action item')}` : ''}`
      : n + a === 0
        ? answered
          ? 'Questions, all answered in your draft'
          : 'Questions'
        : permission
          ? openQuestionsLabel(n, 'permission')
          : openItemsLabel(n, a);
  // The short forms hide the urgency's words ("4"): the name keeps them.
  const label = urgency ? `${counted}, ${urgency}` : counted;
  // The list's name counts its rows: a question in the draft is listed too ("Draft · Yes").
  const heading = permission ? openQuestionsHeading(questions.length, 'permission') : openItemsHeading(questions.length, a);

  // Skipping from the list (approval "oq-skip-select", variant A).
  const canSkip = !!onSetSkipped && (!within || questions.length > 1) && questions.some(openQuestionSkippable);
  // A tick on a question that left the list (answered elsewhere) no longer counts.
  const ticks = new Set(questions.filter((q) => tickedIds.has(q.id)).map((q) => q.id));
  const { skip: toSkip, unskip: toUnskip } = skipSelection(questions, ticks);
  const allToSkip = skipAllCandidates(questions).filter((q) => skipAllIds.has(q.id));
  const applyReady = toSkip.length + toUnskip.length > 0;
  const applyLabel =
    toSkip.length > 0 && toUnskip.length > 0
      ? `Skip ${formatCount(toSkip.length)}, unskip ${formatCount(toUnskip.length)}`
      : toUnskip.length > 0
        ? `Unskip ${formatCount(toUnskip.length)}`
        : toSkip.length > 0
          ? `Skip ${formatCount(toSkip.length)}`
          : 'Skip';
  const enterSelect = () => {
    setTickedIds(new Set());
    setSkipAllIds(new Set(skipAllCandidates(questions).map((q) => q.id)));
    focusAfter.current = 'row';
    setSelecting(true);
  };
  /** Cancel, Escape, or the work done: ticks are dropped, focus back on "Skip…". */
  const leaveSelect = () => {
    setTickedIds(new Set());
    setSkipAllIds(new Set());
    focusAfter.current = 'skip';
    setFromSelect(true);
    setSelecting(false);
  };
  /** The list closes and starts at rest next time: no select mode, no ticks, no focus to move. */
  const resetSelect = () => {
    setSaid('');
    setSelecting(false);
    setFromSelect(false);
    setTickedIds(new Set());
    setSkipAllIds(new Set());
    focusAfter.current = null;
  };
  /** Every close the list makes itself (the phone's Close, a row, Re-ask) goes through here. */
  const close = () => {
    resetSelect();
    if (within) within(picked.current);
    else setOpen(false);
  };
  useEffect(() => {
    if (within) setPlaces(measure());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const tick = (id: string, on: boolean) =>
    setTickedIds((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  const apply = () => {
    if (!onSetSkipped || !applyReady) return;
    if (toSkip.length > 0) onSetSkipped(toSkip, true);
    if (toUnskip.length > 0) onSetSkipped(toUnskip, false);
    leaveSelect();
  };
  const skipAll = () => {
    if (!onSetSkipped || allToSkip.length === 0) return;
    onSetSkipped(allToSkip, true);
    leaveSelect();
  };
  const skipAllButton =
    allToSkip.length > 0 ? (
      <Items.Item
        className={phone ? 'ib-oq-skipmode' : 'ib-oq-bbtn ib-oq-ghost'}
        data-open-questions-skip-all=""
        label={`Skip all ${formatCount(allToSkip.length)}`}
        closeOnClick={false}
        onClick={() => skipAll()}
      >
        Skip all {formatCount(allToSkip.length)}
      </Items.Item>
    ) : null;
  // The Q key: open as a press does (the places measured now), and land on the first row so the arrows work at once.
  const seenRequest = useRef(openRequest);
  useEffect(() => {
    if (openRequest === seenRequest.current) return;
    seenRequest.current = openRequest;
    if (openRef.current) return;
    resetSelect();
    picked.current = false;
    setPlaces(measure());
    setOpen(true);
    // The list mounts a frame or two later and the menu then places its own focus: keep putting it on the first row
    // (a question, else an action item) until it holds, and stop once the person has moved it themselves.
    let frames = 0;
    let landed = false;
    let frame = requestAnimationFrame(function land() {
      const popup = popupRef.current;
      const row = popup?.querySelector<HTMLElement>('.ib-oq-row:not([data-disabled])');
      if (row && document.activeElement !== row) {
        if (landed) return;
        row.focus();
      }
      if (row && document.activeElement === row) landed = true;
      frames += 1;
      if (frames < (landed ? 6 : 30)) frame = requestAnimationFrame(land);
    });
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openRequest]);
  // Focus follows the mode: the first row on the way in, "Skip…" on the way out (the items remount).
  useLayoutEffect(() => {
    const where = focusAfter.current;
    if (!where || !open) return;
    focusAfter.current = null;
    const popup = popupRef.current;
    const target =
      where === 'row'
        ? popup?.querySelector<HTMLElement>('[data-open-question]:not([data-disabled])')
        : popup?.querySelector<HTMLElement>('[data-open-questions-skip-mode]');
    target?.focus();
  }, [selecting, open]);

  const content = (
    <>
      {selecting && (
        <div className="ib-oq-selhead" role="none" data-open-questions-select-head="">
          {/* Heard through the live region below, not here: the menu's name says the mode. */}
          <span aria-hidden="true">{ticks.size > 0 ? `${formatCount(ticks.size)} selected` : 'Select questions to skip'}</span>
          {phone && skipAllButton}
        </div>
      )}
      {/* What this Send does with the unanswered questions (the foot's skip chip, moved here): its words and
          Skip them / Keep open, which leaves the list open so the person sees the change. Not in select mode. */}
      {skipRow && !selecting && (
        <>
          <div className="ib-oq-skiprow" role="none" data-open-questions-skip-row={skipRow.keepOpen ? 'keep' : 'skip'}>
            <span className="ib-oq-skipico" aria-hidden="true">
              <Icon name={skipRow.keepOpen ? 'question' : 'forward'} size={phone ? 16 : 14} />
            </span>
            <span className="ib-oq-skipwords">{skipRowWords(skipRow)}</span>
            <Items.Item
              className="ib-oq-skipbtn"
              data-skip-toggle=""
              label={skipRow.keepOpen ? `Skip ${skipRow.count === 1 ? 'it' : 'them'}` : 'Keep open'}
              aria-label={`${skipRow.keepOpen ? `Skip ${skipRow.count === 1 ? 'it' : 'them'}` : 'Keep open'}: ${skipRowWords(skipRow)}`}
              closeOnClick={false}
              onClick={() => {
                skipRow.onToggle();
                setSaid(skipRowWords({ ...skipRow, keepOpen: !skipRow.keepOpen }));
              }}
            >
              {skipRow.keepOpen ? `Skip ${skipRow.count === 1 ? 'it' : 'them'}` : 'Keep open'}
            </Items.Item>
          </div>
          <Items.Separator className="ib-oq-sep" />
        </>
      )}
      {/* Decision mode's way in: the same dialog, scoped to this thread. Not while choosing what to skip. */}
      {decide && !selecting && (
        <>
          <Items.Item
            className="ib-oq-decide"
            data-thread-decide=""
            label={decideThreadLabel(decide.count, questions.length)}
            aria-haspopup="dialog"
            onClick={() => {
              // Focus goes into the dialog, not back to the button (the dialog puts it back when it closes).
              picked.current = true;
              close();
              decide.onDecide();
            }}
          >
            <Icon name="todo" size={15} />
            <span>{decideThreadLabel(decide.count, questions.length)}</span>
            <Icon name="chevR" size={15} />
          </Items.Item>
          <Items.Separator className="ib-oq-sep" />
        </>
      )}
      <div className="ib-oq-list">
        {questions.map((q, i) => {
          const state = openQuestionState(q);
          // A question inside an attached file (issue #2828) is where the file is: "in plan.md".
          const place = q.question.attachment ? `in ${q.question.attachment.name}` : openQuestionPlaceWords(places.get(q.id) ?? 'below');
          const when = whenTime(q.at);
          const skipped = openQuestionSkipped(q);
          const prompt = q.command ?? plainLabel(q.prompt);
          const stateWords = skipped
            ? 'Skipped'
            : state?.kind === 'draft'
              ? `Draft, ${q.question.answer ? pickWords(q.question.answer) : ''}`
              : state?.kind === 'stopped'
                ? 'Stopped'
                : state?.kind === 'holds'
                  ? `Holds up ${state.count}`
                  : '';
          const ariaLabel = [prompt, stateWords, `${when}, ${place}`].filter(Boolean).join('. ');
          const body = (
            <>
              <span className="ib-oq-main">
                <span className="ib-oq-p" dir="auto">
                  {q.command ? <code className="ib-mono">{prompt}</code> : prompt}
                </span>
                <span className="ib-oq-meta">
                  {/* Skipped: the row goes quiet ("Skipped · time · place"), never "Draft · Skipped". */}
                  {skipped && <span className="ib-oq-skipped">Skipped</span>}
                  {!skipped && state?.kind === 'draft' && (
                    <span className="ib-draft-l ib-oq-draft">
                      <b>Draft</b> <span aria-hidden="true">·</span> <span dir="auto">{q.question.answer ? pickWords(q.question.answer) : ''}</span>
                    </span>
                  )}
                  {!skipped && state?.kind === 'stopped' && <span className="ib-badge ib-b-stop ib-oq-badge">Stopped</span>}
                  {!skipped && state?.kind === 'holds' && <span className="ib-badge ib-b-hold ib-oq-badge">Holds up {state.count}</span>}
                  <span className="ib-oq-when">
                    {when} · {place}
                  </span>
                </span>
              </span>
              <span className="ib-oq-go" aria-hidden="true">
                <Icon name="chevR" size={15} />
              </span>
            </>
          );
          if (selecting) {
            // Select mode (approval "oq-skip-select", variant A): the number turns into a round check.
            // A tick saves nothing; the bar's button does.
            return (
              <Items.CheckboxItem
                key={q.id}
                className="ib-oq-row"
                label={prompt}
                data-open-question={q.id}
                data-select=""
                data-skipped={skipped ? '' : undefined}
                aria-label={ariaLabel}
                closeOnClick={false}
                disabled={!openQuestionSkippable(q)}
                checked={ticks.has(q.id)}
                onCheckedChange={(on) => tick(q.id, on)}
              >
                <span className="ib-oq-ck" aria-hidden="true">
                  <Icon name="check" size={phone ? 13 : 11} />
                </span>
                {body}
              </Items.CheckboxItem>
            );
          }
          return (
            <Items.Item
              key={q.id}
              className="ib-oq-row"
              label={prompt}
              data-open-question={q.id}
              data-skipped={skipped ? '' : undefined}
              aria-label={ariaLabel}
              onClick={() => {
                picked.current = true;
                close();
                // After the list has closed: focus put on the card while the menu is still open is lost
                // with it (the page's body ends up focused).
                requestAnimationFrame(() => onPick(q));
              }}
            >
              <span className="ib-oq-n" aria-hidden="true">
                {skipped ? <Icon name="forward" size={phone ? 14 : 12} /> : i + 1}
              </span>
              {body}
            </Items.Item>
          );
        })}
        {/* The open action items (owner, 2026-10-30), after the questions: each row takes the person to its
            checklist row. Not in select mode, which chooses questions to skip. */}
        {!selecting && actions.length > 0 && (
          <>
            {questions.length > 0 && <Items.Separator className="ib-oq-sep" />}
            {actions.map((item) => {
              const state = openActionState(item);
              const place = openQuestionPlaceWords(places.get(item.id) ?? 'below');
              const when = whenTime(item.at);
              const prompt = plainLabel(item.prompt);
              const ariaLabel = [prompt, 'Action item', stateWordsOf(state), `${when}, ${place}`].filter(Boolean).join('. ');
              return (
                <Items.Item
                  key={item.id}
                  className="ib-oq-row"
                  label={prompt}
                  data-open-action={item.id}
                  aria-label={ariaLabel}
                  onClick={() => {
                    picked.current = true;
                    close();
                    // After the list has closed: focus put on the row while the menu is still open is lost
                    // with it (the page's body ends up focused).
                    requestAnimationFrame(() => onPickAction?.(item));
                  }}
                >
                  {/* The action item's box (the list row's action badge), where a question has its number. */}
                  <span className="ib-oq-n ib-oq-act" aria-hidden="true">
                    <Icon name="todoOpen" size={phone ? 15 : 13} />
                  </span>
                  <span className="ib-oq-main">
                    <span className="ib-oq-p" dir="auto">
                      {prompt}
                    </span>
                    <span className="ib-oq-meta">
                      {state?.kind === 'stopped' && <span className="ib-badge ib-b-stop ib-oq-badge">Stopped</span>}
                      {state?.kind === 'holds' && <span className="ib-badge ib-b-hold ib-oq-badge">Holds up {state.count}</span>}
                      <span className="ib-oq-when">
                        {when} · {place}
                      </span>
                    </span>
                  </span>
                  <span className="ib-oq-go" aria-hidden="true">
                    <Icon name="chevR" size={15} />
                  </span>
                </Items.Item>
              );
            })}
          </>
        )}
      </div>
      {selecting ? (
        <>
          {questions.length > 0 && <Items.Separator className="ib-oq-sep" />}
          <div className="ib-oq-selbar" role="none" data-open-questions-select-bar="">
            <Items.Item className="ib-oq-bbtn ib-oq-ghost" data-open-questions-cancel="" label="Cancel" closeOnClick={false} onClick={() => leaveSelect()}>
              Cancel
            </Items.Item>
            <span className="ib-oq-sp" />
            {!phone && skipAllButton}
            <Items.Item
              className="ib-oq-bbtn ib-oq-pri"
              data-open-questions-apply=""
              label={applyLabel}
              closeOnClick={false}
              disabled={!applyReady}
              onClick={() => apply()}
            >
              {applyLabel}
            </Items.Item>
          </div>
        </>
      ) : (
        (reask || canSkip || onPane) && (
          <>
            {questions.length + actions.length > 0 && <Items.Separator className="ib-oq-sep" />}
            {/* The list's last row (approval "oq-skip-select"): Re-ask on the left, a quiet "Skip…" on the right. */}
            <div className="ib-oq-last" role="none">
              {reask && (
                <Tip content={reask.tooltip}>
                  <Items.Item
                    className="ib-oq-reask"
                    data-reask=""
                    label={reask.label}
                    disabled={reask.busy}
                    aria-describedby={reaskTipId}
                    onClick={() => {
                      // Focus goes back to the button (or to the route choice, which takes it).
                      close();
                      reask.onReask();
                    }}
                  >
                    <Icon name="refresh" size={15} />
                    <span>{reask.label}</span>
                  </Items.Item>
                </Tip>
              )}
              <span className="ib-oq-sp" />
              {canSkip && (
                <Tip content={SKIP_MODE_TIP}>
                  <Items.Item
                    className="ib-oq-skipmode"
                    data-open-questions-skip-mode=""
                    label="Skip…"
                    closeOnClick={false}
                    aria-describedby={skipTipId}
                    onClick={() => enterSelect()}
                  >
                    Skip…
                  </Items.Item>
                </Tip>
              )}
              {/* The thread pane's way in (its Waiting on you tab): quiet, at the row's end; not back from
                  select mode (`fromSelect`). */}
              {onPane && !fromSelect && (
                <Items.Item
                  className="ib-oq-skipmode ib-oq-pane"
                  data-open-questions-pane=""
                  label="Work and decisions"
                  onClick={() => {
                    // Focus goes into the pane, not back to the button.
                    picked.current = true;
                    close();
                    onPane();
                  }}
                >
                  <ListCheckGlyph size={phone ? 16 : 14} />
                  Work and decisions
                </Items.Item>
              )}
            </div>
            {/* The tooltips tag nothing for a screen reader: the same words as the items' descriptions. */}
            {reask && (
              <span id={reaskTipId} hidden>
                {reask.tooltip}
              </span>
            )}
            {canSkip && (
              <span id={skipTipId} hidden>
                {SKIP_MODE_TIP}
              </span>
            )}
          </>
        )
      )}
    </>
  );
  if (within) {
    return (
      <div
        ref={popupRef}
        className="ib-ask-questions"
        data-open-questions-list=""
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !selecting) return;
          event.stopPropagation();
          leaveSelect();
        }}
      >
        <span className="ib-sr" role="status" aria-live="polite">{selecting ? (ticks.size > 0 ? `${formatCount(ticks.size)} selected` : '') : said}</span>
        {content}
      </div>
    );
  }
  return (
    <Menu.Root
      open={open}
      modal={false}
      onOpenChange={(next, details) => {
        // Escape leaves select mode (dropping the ticks) before it closes the list.
        if (!next && selecting && details.reason === 'escape-key') {
          details.cancel();
          details.event.preventDefault();
          leaveSelect();
          return;
        }
        // Whatever closed it, the list opens at rest again (never in select mode with old ticks).
        resetSelect();
        if (next) {
          picked.current = false;
          setPlaces(measure());
        }
        setOpen(next);
      }}
    >
      <Menu.Trigger
        ref={(el: HTMLButtonElement | null) => {
          trigger.current = el;
          if (typeof triggerRef === 'function') triggerRef(el);
          else if (triggerRef) (triggerRef as { current: HTMLButtonElement | null }).current = el;
        }}
        className="ib-btn ib-oq-btn"
        data-open-questions=""
        // A shorter form ("5 open", "5"): the name keeps the whole count.
        aria-label={form === 'full' && !skipping && !answered && !urgency ? undefined : label}
        aria-keyshortcuts={keyShortcuts}
        data-label-form={form}
        data-fit-tight={tight ? '' : undefined}
        // What footFit.ts draws each form from.
        data-oq-n={n}
        data-oq-actions={a}
        data-oq-permission={permission ? '' : undefined}
        data-oq-skipping={skipCount !== null ? String(skipCount) : undefined}
        data-oq-answered={answered ? '' : undefined}
        data-oq-label={label}
        data-oq-urgent={urgency ? '' : undefined}
      >
        <Icon name={skipping ? 'forward' : 'question'} size={15} />
        <span ref={words} data-oq-words="">
          {openQuestionsFormText(n, form, a, permission, skipCount, answered)}
        </span>
        {urgency && (
          <span className="ib-oq-why" data-oq-why="">
            <span aria-hidden="true">· </span>
            {urgency}
          </span>
        )}
        {keyHint}
        <span className="ib-oq-chev" aria-hidden="true">
          <Icon name="chevU" size={13} />
        </span>
      </Menu.Trigger>
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-oq-scrim" data-open-questions-scrim="" />}
        {/* The count of ticks, said politely as it changes (outside the menu, whose children are its items). */}
        <span className="ib-sr" role="status" aria-live="polite" data-open-questions-select-live="">
          {selecting ? (ticks.size > 0 ? `${formatCount(ticks.size)} selected` : '') : said}
        </span>
        <Menu.Positioner
          className="ib-oq-pos"
          side="top"
          align="start"
          sideOffset={8}
          collisionPadding={16}
          data-phone={phone ? '' : undefined}
        >
          <Menu.Popup
            ref={popupRef}
            className="ib-oq"
            aria-label={selecting ? 'Select questions to skip' : heading}
            data-open-questions-list=""
            // Back on the button, wherever focus was when Q opened the list (a press leaves it on the button already).
            finalFocus={() => (picked.current ? false : (trigger.current ?? true))}
          >
            {/* No drawn heading or foot line (owner, 2026-10-23): the popup's name (aria-label) carries the count. */}
            {phone && (
              <div className="ib-oq-head">
                <button type="button" className="ib-oq-x" aria-label="Close" data-open-questions-close="" onClick={() => close()}>
                  <Icon name="x" size={16} />
                </button>
              </div>
            )}
            {content}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
