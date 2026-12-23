import { REVEAL_TIMES, starRevealLeaveCounts, useLineReveal, type LineRevealInput } from '../reveal';
import { Modal } from '../components/Updates';

/**
 * The words of Grid's removal notice (the owner, 2026-12-08: "notify anybody who has grid turned on that we're going to
 * remove it. Unless they report otherwise and to send feedback to us"). Drafted; they need the owner's approval before
 * the notice is switched on (packages/shared/inbox/reveals.ts `GRID_REMOVAL_NOTICE_ON`).
 */
export const GRID_NOTICE_COPY = {
  title: 'Grid is planned for removal',
  body: 'Grid keeps working for now, but we plan to remove it in a later release.',
  ask: 'If you rely on it, tell us how you use it before we decide.',
  feedback: 'Send feedback',
  done: 'Got it',
} as const;

/**
 * Grid's removal notice: a one-time dialog of the line for someone with Grid on, in the intros' frame (`.ib-bi`), text
 * only. "Send feedback" closes it and opens the Inbox's own feedback dialog (Sidebar → Help → Feedback, on its message
 * tab); "Got it", Escape and a click outside close it. Every way out is final (the claim spent it) and changes no
 * setting: Grid stays as it is. No keyboard shortcut.
 */
export function GridNotice({ phone, onClose, onFeedback }: { phone: boolean; onClose: () => void; onFeedback: () => void }) {
  return (
    <Modal labelledBy="ib-gn-title" describedBy="ib-gn-desc" testId="grid-notice" onClose={onClose} ownKeys className={`ib-bi ib-gn${phone ? ' ib-bi-phone' : ''}`}>
      <div className="ib-bi-text">
        <h2 id="ib-gn-title">{GRID_NOTICE_COPY.title}</h2>
        <p id="ib-gn-desc">{GRID_NOTICE_COPY.body}</p>
        <p className="ib-bi-q">{GRID_NOTICE_COPY.ask}</p>
      </div>
      <div className="ib-bi-acts">
        <button type="button" className="ib-btn ib-ghost" onClick={onClose} data-grid-notice-close="">
          {GRID_NOTICE_COPY.done}
        </button>
        <span className="ib-bsp" />
        <button type="button" className="ib-btn ib-pri" onClick={onFeedback} data-grid-notice-feedback="">
          {GRID_NOTICE_COPY.feedback}
        </button>
      </div>
    </Modal>
  );
}

type RevealAt = Pick<LineRevealInput, 'blocked' | 'rows' | 'toast' | 'thread' | 'clear' | 'place' | 'heldBack'>;

export interface GridNoticeRevealInput {
  /** The line names it (`reveal.next === 'grid_notice'`): only while `GRID_REMOVAL_NOTICE_ON` and Grid is on here. */
  due: boolean;
  revealAt: RevealAt;
  idle: boolean;
  listLoaded: boolean;
  firstRun: boolean;
  phone: boolean;
  /** Grid is on now (Settings → Capabilities → Deprecated): turned off meanwhile, the notice is not shown. */
  gridOn: () => boolean;
  /** Opens the Inbox's feedback dialog on its message tab. */
  openFeedback: () => void;
}

/**
 * Grid's removal notice on the page (reveals.ts `grid_notice` names its place; the server, who: Grid on here): the
 * shared calm moment (a thread read 5 s and left, or the page idle, 60 s into the page), held while Grid is off.
 */
export function useGridNoticeReveal(input: GridNoticeRevealInput) {
  const reveal = useLineReveal({
    id: 'grid_notice',
    due: input.due,
    ...input.revealAt,
    leaveCounts: (visit, now) => starRevealLeaveCounts(visit, now),
    idle: input.idle,
    mayClaim: (pageAge) => input.listLoaded && !input.firstRun && pageAge >= REVEAL_TIMES.pageAgeMs,
    holds: input.gridOn,
  });
  const dialog =
    reveal.stage === 'open' ? (
      <GridNotice
        phone={input.phone}
        onClose={reveal.close}
        onFeedback={() => {
          reveal.close();
          input.openFeedback();
        }}
      />
    ) : null;
  return { reveal, dialog };
}
