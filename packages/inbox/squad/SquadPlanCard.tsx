import { useState, type ReactNode } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import type { InboxSquadPlan, InboxThreadSquad } from '@plannotator/core/inbox-squad-types';
import { HostMark, Icon } from '../icons';
import { inboxAgentsFlat, useInboxAgents } from '../agentsList';
import { linkedMachineFacts, machineOf, selfMachineName } from '../inboxUrl';
import { whenTime } from '../format';
import { SquadGlyph } from './SquadBadge';
import { GhostGlyph } from './GhostGlyph';
import { useSharedThreadSquad } from './squadThreadShare';
import { SQUAD_PLAN_FOLD_AFTER, SQUAD_PLAN_FOLD_SHOWN, squadPlanCountWords, squadPlanRows, squadPlanStatusWords, type SquadPlanRow } from './squadPlanModel';
import { squadMemberComputer } from './squadModel';

/**
 * The body of the agent reply `squad propose` wrote (`InboxMessage.squad_plan`): the squad's plan card while Squad is
 * on and the thread's read has the plan for this message; else the message's own words (`fallback`), as any message.
 */
export function SquadPlanSlot({ message, fallback }: { message: InboxMessageWire; fallback: ReactNode }) {
  const shared = useSharedThreadSquad(message.thread_id);
  const plan = shared?.squad.plan ?? null;
  if (!shared || !plan || plan.message_id !== message.id) return <>{fallback}</>;
  const writer = message.author.kind === 'agent' ? (message.author.name ?? null) : null;
  return <SquadPlanCard threadId={message.thread_id} plan={plan} squad={shared.squad} writer={writer} onGhost={shared.openGhost} />;
}

/**
 * The plan card (approval "inbox-squad-thread-ui": head H1, "the squad band"; body the "Now / after" take, P2, here
 * without its groups): the agent's first reply to the squad message. The band: the Squad mark, "Squad plan", one calm
 * line that work has started (and who is still joining), the count of parts; never the team's marks, so 20 agents read
 * as well as 2. Then the plan in a line, and each part: what it does, and who does it (its mark, its name, where it
 * runs; an agent still being brought in "joining", its mark's tile dashed; a sub-agent under the agent it works for).
 * A long team folds after SQUAD_PLAN_FOLD_AFTER rows. It starts right away: no Go, and in this piece no change controls
 * (Change plan comes later). It follows every read of the thread (an agent joining, a line changed, another agent's
 * part added) in place: one card, never a second.
 */
export function SquadPlanCard({ threadId, plan, squad, writer, onGhost }: { threadId: string; plan: InboxSquadPlan; squad: InboxThreadSquad; writer: string | null; onGhost?: () => void }) {
  const agents = inboxAgentsFlat(useInboxAgents());
  const [all, setAll] = useState(false);
  const rows = squadPlanRows(plan, squad.members);
  const folds = rows.length > SQUAD_PLAN_FOLD_AFTER;
  const shown = folds && !all ? rows.slice(0, SQUAD_PLAN_FOLD_SHOWN) : rows;
  const threadMachine = machineOf(threadId);
  /** Where a part's agent runs: its project and its computer, once a member answers to its name. */
  const whereOf = (row: SquadPlanRow): string | null => {
    if (!row.member) return null;
    const project = agents.find((a) => a.session === row.member!.session)?.project?.name ?? null;
    const computer = squadMemberComputer(row.member, () => (threadMachine ? (linkedMachineFacts(threadMachine)?.name ?? null) : selfMachineName()));
    return [project, computer].filter(Boolean).join(' · ') || null;
  };
  return (
    <section className="ib-squad-plan" aria-label="Squad plan" data-squad-plan="" data-off={squad.on ? undefined : ''}>
      <div className="ib-sp-band">
        <span className="ib-sp-mark" aria-hidden="true">
          <SquadGlyph size={16} />
        </span>
        <span className="ib-sp-title">Squad plan</span>
        <span className="ib-sp-status" data-squad-plan-status="">
          {squadPlanStatusWords(plan, rows, squad, whenTime)}
        </span>
        <span className="ib-sp-count" data-squad-plan-count="">
          {squadPlanCountWords(plan)}
        </span>
      </div>
      {plan.summary && (
        <p className="ib-sp-sum" dir="auto" data-squad-plan-summary="">
          {plan.summary}
        </p>
      )}
      {shown.length > 0 && (
        <ul className="ib-sp-parts">
          {shown.map((row) => {
            const where = whereOf(row);
            return (
              <li key={row.part.who.toLowerCase()} className="ib-sp-part" data-depth={row.depth} data-joined={row.joined ? '' : undefined} data-squad-plan-part={row.part.who}>
                <span className="ib-sp-does" dir="auto" data-squad-plan-does="">
                  {row.part.does}
                </span>
                <span className="ib-sp-who">
                  <span className="ib-sp-mk" data-waiting={row.joined ? undefined : ''}>
                    <HostMark host={row.host} agent={row.member?.session ?? null} />
                  </span>
                  <bdi className="ib-sp-nm">{row.part.who}</bdi>
                  {where && <span className="ib-sp-wh">{where}</span>}
                  {!row.joined && (
                    <span className="ib-sp-state" data-squad-plan-joining="">
                      {row.sub ? 'sub-agent' : 'joining'}
                    </span>
                  )}
                </span>
                {writer && row.part.by !== writer && (
                  <span className="ib-sp-by" data-squad-plan-by="">
                    Added by <bdi>{row.part.by}</bdi>
                  </span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {folds && (
        <button type="button" className="ib-sp-more" aria-expanded={all} onClick={() => setAll((was) => !was)} data-squad-plan-more="">
          <span>{all ? 'Show fewer' : `Show ${rows.length - SQUAD_PLAN_FOLD_SHOWN} more`}</span>
          <Icon name={all ? 'chevU' : 'chevD'} size={13} />
        </button>
      )}
      {onGhost && (
        <div className="ib-sp-foot">
          <button type="button" className="ib-sp-ghost" onClick={onGhost} data-squad-plan-ghost="">
            <GhostGlyph size={16} />
            <span>Ghost thread</span>
          </button>
        </div>
      )}
    </section>
  );
}
