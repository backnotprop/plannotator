/**
 * A plan's goal and key decisions on its card (plan/PlanCard.tsx; the owner's pick, 2026-12-10, "A · A line above the
 * steps"). At rest the card reads as before plus two quiet lines: the goal under the summary, and "3 key decisions ›"
 * where the steps begin. That line opens the decisions in place, one row each in the steps' grid ("Chunk size: Fixed
 * 8 MB chunks"), the chevrons in the steps' column, "Not doing: …" last. A row opens to Why, Cost and each choice the
 * agent turned down with "Use this instead"; switched, it reads "· changed" and shows the agent's pick with "Switch
 * back". No icons on decisions. Their words take comments as a step's do.
 */
import { useState } from 'react';
import { inboxPlanDecisionPick, INBOX_PLAN_DECISIONS_MAX, type InboxPlanDecision, type ParsedInboxPlan } from '@plannotator/core/inbox-actions';
import { Icon } from '../inbox-thread/icons';
import { planDecisionsWords, type PlanSwitches } from './planDecisionsModel';

/** The note on a card whose agent wrote more decisions than a plan holds (the rest follow as written). */
export const PLAN_DECISIONS_OVER_WORDS = `Only the first ${INBOX_PLAN_DECISIONS_MAX} are key decisions; the rest follow as written.`;

/** The goal: one muted line under the summary, on its left edge; "Goal:" its lead word, no badge. */
export function PlanGoal({ plan }: { plan: ParsedInboxPlan }) {
  // With no decision to open, "Not doing:" has no list to close: it sits under the goal, in the goal's look.
  const notDoing = plan.decisions ? undefined : plan.not_doing;
  if (!plan.goal && !notDoing) return null;
  return (
    <>
      {plan.goal && (
        <p className="ib-pd-goal" dir="auto" data-plan-goal="">
          <span className="ib-pd-k">Goal:</span> {plan.goal}
        </p>
      )}
      {notDoing && (
        <p className="ib-pd-goal" dir="auto" data-plan-not-doing="">
          <span className="ib-pd-k">Not doing:</span> {notDoing}
        </p>
      )}
    </>
  );
}

/** Which decision rows are open, and whether the list is. */
export function useDecisionFold() {
  const [listed, setListed] = useState(false);
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  const toggle = (key: number) =>
    setOpen((now) => {
      const next = new Set(now);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  return { listed, toggle: () => setListed(!listed), open, toggleRow: toggle };
}

/** "3 key decisions ›" where the steps begin, in a phase caption's words; its chevron in the steps' chevron column. */
export function DecisionsLine({ count, changed, comments, listed, onToggle }: { count: number; changed: number; comments: number; listed: boolean; onToggle: () => void }) {
  return (
    <li className="ib-pd-head annotation-exclude" role="presentation">
      <button type="button" className="ib-pd-head-b" aria-expanded={listed} onClick={onToggle} data-plan-decisions-toggle="">
        <span className="ib-pd-head-w">{planDecisionsWords(count, changed)}</span>
        <span className="ib-pd-head-c">
          {!listed && comments > 0 && (
            <span className="ib-pc-cmark" data-plan-decisions-comments={comments}>
              <Icon name="comment" size={13} />
            </span>
          )}
          <Icon name={listed ? 'chevD' : 'chevR'} size={14} />
        </span>
      </button>
    </li>
  );
}

/**
 * The decisions, one row each in the steps' grid (the number column empty), then "Not doing:" and any decisions past
 * the 7th as written. `onSwitch` is absent on a card that cannot answer (started, sent back, read-only): no buttons.
 */
export function DecisionRows({ plan, switches, onSwitch, counts, open, onToggle, renderText }: { plan: ParsedInboxPlan; switches: PlanSwitches; onSwitch?: (key: number, to: string | null) => void; counts: readonly number[]; open: ReadonlySet<number>; onToggle: (key: number) => void; renderText: (markdown: string) => React.ReactNode }) {
  return (
    <>
      {(plan.decisions ?? []).map((d, i) => (
        <DecisionRow key={`d${d.key}`} decision={d} to={switches.get(d.key)} onSwitch={onSwitch} comments={counts[i] ?? 0} isOpen={open.has(d.key)} onToggle={() => onToggle(d.key)} />
      ))}
      {plan.not_doing && (
        <li className="ib-pc-step ib-pd-not" data-plan-not-doing="">
          <span className="ib-pc-n" aria-hidden="true" />
          <div className="ib-pc-body ib-pd-not-w" dir="auto">
            <span className="ib-pd-k">Not doing:</span> {plan.not_doing}
          </div>
        </li>
      )}
      {plan.decisions_text && (
        <li className="ib-pc-step ib-pd-not" data-plan-decisions-text="">
          <span className="ib-pc-n" aria-hidden="true" />
          <div className="ib-pc-body">
            {plan.decisions_over ? <p className="ib-pc-note" data-plan-decisions-over={plan.decisions_over}>{PLAN_DECISIONS_OVER_WORDS}</p> : null}
            {renderText(plan.decisions_text)}
          </div>
        </li>
      )}
    </>
  );
}

function DecisionRow({ decision, to, onSwitch, comments, isOpen, onToggle }: { decision: InboxPlanDecision; to: string | undefined; onSwitch?: (key: number, to: string | null) => void; comments: number; isOpen: boolean; onToggle: () => void }) {
  const pick = inboxPlanDecisionPick(decision);
  const used = (to !== undefined ? decision.options.find((o) => !o.chosen && o.label === to) : undefined) ?? pick;
  const changed = used !== pick;
  const turnedDown = decision.options.filter((o) => o !== used && o !== pick);
  const choice = (option: typeof pick, agents: boolean) => (
    <p key={decision.options.indexOf(option)} className="ib-pd-alt" data-plan-decision-option={option.label}>
      <span className="ib-pd-k">{agents ? "Agent's pick:" : 'Turned down:'}</span> {option.label}
      {option.note ? ` (${option.note})` : ''}
      {onSwitch && (
        <>
          {' '}
          <button
            type="button"
            className="ib-pd-use annotation-exclude"
            aria-label={agents ? `Switch back: ${option.label}` : `Use this instead: ${option.label}`}
            onClick={() => onSwitch(decision.key, agents ? null : option.label)}
            data-plan-decision-use={agents ? 'back' : option.label}
          >
            {agents ? 'Switch back' : 'Use this instead'}
          </button>
        </>
      )}
    </p>
  );
  return (
    <li className="ib-pc-step ib-pd-row" data-plan-decision={decision.key} data-plan-step-open={String(isOpen)} data-plan-decision-changed={changed ? '' : undefined}>
      <span className="ib-pc-n annotation-exclude" aria-hidden="true" />
      <div className="ib-pc-body" onClick={isOpen ? undefined : (event) => openOnClick(event, onToggle)}>
        <div className="ib-pd-line" dir="auto">
          <span className="ib-pd-topic">{decision.title}: </span>
          <span className="ib-pd-pick">{used.label}</span>
          {changed && (
            <>
              {' '}
              <span className="ib-pd-changed annotation-exclude" data-plan-decision-changed-mark="">
                · changed
              </span>
            </>
          )}
        </div>
        {isOpen && (
          <div className="ib-pc-detail ib-pd-detail" data-plan-decision-open="">
            {/* Switched: the agent's pick first, so the Why and Cost under it read as the agent's reasons. */}
            {changed && choice(pick, true)}
            {decision.why && (
              <p>
                <span className="ib-pd-k">Why:</span> {decision.why}
              </p>
            )}
            {decision.cost && (
              <p>
                <span className="ib-pd-k">Cost:</span> {decision.cost}
              </p>
            )}
            {turnedDown.map((option) => choice(option, false))}
          </div>
        )}
      </div>
      <button
        type="button"
        className="ib-pc-tog annotation-exclude"
        aria-expanded={isOpen}
        aria-label={`${decision.title}${changed ? ', changed' : ''}${comments > 0 ? `, ${comments} ${comments === 1 ? 'comment' : 'comments'}` : ''}`}
        onClick={onToggle}
        data-plan-decision-toggle={decision.key}
      >
        {!isOpen && comments > 0 && (
          <span className="ib-pc-cmark" data-plan-decision-comments={comments}>
            <Icon name="comment" size={13} />
          </span>
        )}
        <Icon name={isOpen ? 'chevD' : 'chevR'} size={14} />
      </button>
    </li>
  );
}

/** A click on a folded row opens it, unless it ended a selection of its words (a comment starts that way) or hit a control. */
function openOnClick(event: React.MouseEvent, open: () => void) {
  const selection = typeof window !== 'undefined' ? window.getSelection() : null;
  if (selection && !selection.isCollapsed) return;
  if ((event.target as HTMLElement).closest?.('a, button, input, textarea')) return;
  open();
}
