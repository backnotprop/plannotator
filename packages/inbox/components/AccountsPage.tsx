import { useEffect, useId, useState } from 'react';
import { HostMark, Icon } from '../icons';
import type { InboxListRow } from '@plannotator/core/inbox-types';
import { useUsageSetup } from '../useUsageSetup';
import { UsageSetup } from './UsageSetup';
import { useOverview } from '../useOverview';
import { ageText, overviewNearLimit, resetText, type OverviewMeter } from '../accountsOverview';
import { usageAccounts, type UsageAccount, type UsageLimit } from '../usageAvailability';
import { SidebarTrigger } from '../shell/sidebar';
import { addedAccounts, type AccountTool } from '../data/addedAccounts';
import { useAccounts } from '../useAccounts';
import { AccountAdd, toolOfHeldSignIn } from './AccountAdd';
import { useWaitingAgents } from '../planRecovery';
import { ClaudeResetLink, LimitReset } from './LimitReset';

function Track({ meter }: { meter: OverviewMeter }) {
  return (
    <span aria-hidden="true" className="ib-u-track">
      <i style={{ transform: `scaleX(${meter.pct / 100})` }} />
    </span>
  );
}

function Meter({ limit, now, stale }: { limit: UsageLimit; now: Date; stale: boolean }) {
  const { meter, label, note, spend, scope } = limit;
  const time = meter && !meter.expired && resetText(meter.resetsAt, now);
  return (
    <div className="ib-u-meter" data-hot={(meter?.high && !stale && !meter.expired) || undefined}>
      <div className="ib-u-nums">
        <span>{[scope, label].filter(Boolean).join(' · ')}</span>
        {meter && !meter.expired && <strong>{meter.pct}% used</strong>}
      </div>
      {meter && !meter.expired && <Track meter={meter} />}
      <div className="ib-u-back">{meter?.expired ? 'Refresh needed' : [spend, note, time && `Resets ${time}`].filter(Boolean).join(' · ')}</div>
    </div>
  );
}

/** Remove on an added account's row (experimental.accounts): signs that folder out, then deletes it. Main has none. */
function RemoveAccount({ tool, removable, name, onRemoved }: { tool: AccountTool; removable: { id: string; machine: string | null }; name: string; onRemoved: () => void }) {
  const [state, setState] = useState<'idle' | 'removing' | 'failed'>('idle');
  const remove = async () => {
    setState('removing');
    const answer = await addedAccounts.remove(tool, removable.id, removable.machine).catch(() => null);
    if (answer?.state === 'removed' || answer?.state === 'not_found') onRemoved();
    else setState('failed');
  };
  return (
    <div className="ib-ov-act" data-ov-remove={state}>
      {state === 'failed' && <span className="ib-ov-rmfail">Couldn’t sign out; kept.</span>}
      <button type="button" className="ib-ov-txt ib-ov-rm" aria-label={`Remove ${name}`} disabled={state === 'removing'} onClick={() => void remove()}>
        {state === 'removing' ? 'Removing…' : 'Remove'}
      </button>
    </div>
  );
}

function AccountRow({ account, solo, now, onRemoved }: { account: UsageAccount; solo: boolean; now: Date; onRemoved: (() => void) | null }) {
  const { row, group, primary, limits } = account;
  const { problem, removable } = row;
  const claudeWaiting = useWaitingAgents('claude', row.claudeMain?.machine ?? null);
  const waiting = row.claudeMain ? claudeWaiting : 0;
  const [expanded, setExpanded] = useState(false);
  const details = useId();
  const open = solo || expanded;
  const canExpand = !solo && (limits.length > 0 || !!(onRemoved && removable));
  const meter = primary?.meter;
  const reset = meter && resetText(meter.resetsAt, now);
  const pi = group.tool === 'pi';
  const meta = [
    (group.tool === 'claude-code' || group.tool === 'codex') && (row.name !== 'Main' || row.removable) && row.name,
    row.plan,
    group.tool === 'antigravity' && (primary?.scope ?? (row.name !== 'Main' && row.name)),
    pi && row.name !== 'Codex' && row.name !== 'OpenCode Go' && row.name,
    row.note?.replace(/^on /, ''),
    row.agents > 0 && `${row.agents} ${row.agents === 1 ? 'agent' : 'agents'}`,
  ]
    .filter(Boolean)
    .join(' · ');
  const label = primary?.spend ?? [group.tool !== 'antigravity' && primary?.scope, primary?.label].filter(Boolean).join(' · ');
  const summary = (
    <>
      <span className="ib-u-id">
        <HostMark host={group.tool} />
        <span>
          <strong>{group.name}</strong>
          {meta && <span>{meta}</span>}
        </span>
      </span>
      {row.stale && row.readAt !== null ? (
        <span className="ib-u-note">Read {ageText(row.readAt, now.getTime())}</span>
      ) : problem ? (
        <span className="ib-u-note" data-ov-problem="">
          {pi && (row.name === 'Codex' || row.name === 'OpenCode Go') ? `${row.name} · Account unknown` : problem.text}
          {problem.command && (
            <>
              {' '}
              · Run <code>{problem.command}</code>
            </>
          )}
        </span>
      ) : !open && meter ? (
        <span className="ib-u-glance" data-high={meter.high || undefined}>
          <span>
            <Track meter={meter} />
            <strong className="ib-ov-pct">{meter.pct}% used</strong>
          </span>
          <span>
            {label}
            {reset && ` · ${primary?.spend ? '' : 'Resets '}${reset}`}
          </span>
        </span>
      ) : !open && limits.length > 0 ? (
        <span className="ib-u-note">{limits.some((l) => l.meter?.expired) ? 'Refresh needed' : limits.find((l) => l.note)?.note}</span>
      ) : null}
      {canExpand && <Icon name={open ? 'chevD' : 'chevR'} size={14} />}
    </>
  );
  return (
    <div data-ov-tool={group.tool}>
      <div className="ib-u-row" data-ov-row={row.key} data-stale={row.stale || undefined} data-hot={(!row.stale && meter?.high && !open) || undefined}>
        {canExpand ? (
          <button type="button" className="ib-u-summary" aria-expanded={open} aria-controls={details} onClick={() => setExpanded(!open)}>
            {summary}
          </button>
        ) : (
          <div className="ib-u-summary">{summary}</div>
        )}
        <div id={details} hidden={!open} className="ib-u-reveal">
          <div className="ib-u-more">
            {limits.map((limit, i) => (
              <Meter key={i} limit={limit} now={now} stale={row.stale} />
            ))}
            {onRemoved && removable && <RemoveAccount tool={group.tool === 'codex' ? 'codex' : 'claude'} removable={removable} name={row.name} onRemoved={onRemoved} />}
          </div>
        </div>
        {(row.claudeReset || waiting > 0) && <ClaudeResetLink waiting={waiting} />}
        {row.codex && <LimitReset account={row.codex.account} machine={row.codex.machine?.id ?? null} computer={row.codex.machine?.name ?? null} />}
      </div>
    </div>
  );
}

export function AccountsPage({ phone, adding = false, threads, enable, error }: {
  phone: boolean;
  adding?: boolean;
  threads?: readonly InboxListRow[];
  enable?: () => Promise<void>;
  error?: string | null;
}) {
  const { groups: readings, busy, newest, now, refresh, switched, readIfNone } = useOverview();
  const setup = useUsageSetup(readings, threads, !!enable);
  const { groups } = setup;
  const { machines, view } = useAccounts();
  /** The agent the open Add row is for; null while it is closed. */
  const [addTool, setAddTool] = useState<AccountTool | null>(toolOfHeldSignIn);
  const readAgain = () => refresh(true);
  const add =
    adding && addTool ? (
      <AccountAdd
        key="add"
        tool={addTool}
        onTool={groups.some((group) => group.tool === 'codex') ? setAddTool : null}
        rows={groups.find((group) => group.tool === (addTool === 'codex' ? 'codex' : 'claude-code'))?.rows ?? []}
        machines={machines.map(({ id, name }) => ({ id, name }))}
        onAdded={readAgain}
        onClose={() => setAddTool(null)}
      />
    ) : null;
  // Opening the page reads nothing more: the reads keep their timing, and Refresh is here.
  useEffect(() => readIfNone(), [readIfNone]);
  // Several accounts turned on or off since the last read: what it answered no longer stands.
  const claudeRead = view ? view.state !== 'off' : null;
  useEffect(() => {
    if (claudeRead !== null && claudeRead !== adding) switched();
  }, [claudeRead, adding, switched]);
  const clock = new Date(now);

  const rows = usageAccounts(groups);
  const read = busy ? 'Refreshing…' : newest !== null ? `Read ${ageText(newest, now)}` : 'Refresh';
  return (
    <section className="ib-dpage ib-u-shell" aria-label="Usage" data-accounts-page="" data-phone={phone ? '' : undefined}>
      <div className="ib-u-wrap">
        <div className="ib-dh ib-u-header">
          <SidebarTrigger />
          <h1 tabIndex={-1}>Usage</h1>
          <button type="button" className="ib-u-tool" title={read} aria-label="Refresh" disabled={busy} onClick={readAgain} data-ov-refresh="">
            <Icon name="refresh" size={15} />
            <span>{busy ? 'Refreshing…' : 'Refresh'}</span>
          </button>
          <div className="ib-u-tools">
            {/* Only while that page lists accounts: without them it is the Linear key and the Plannotator account. */}
            {(adding || machines.some((machine) => machine.read?.state === 'accounts')) && (
              <a className="ib-u-tool" href="#settings/accounts" aria-label="Account settings" title="Account settings" data-ov-settings-link="">
                <Icon name="settings" size={16} />
                <span>Account settings</span>
              </a>
            )}
            {adding && (
              <button type="button" className="ib-u-tool ib-u-add" data-ov-add-open="" disabled={addTool !== null} onClick={() => setAddTool('claude')}>
                <Icon name="plus" size={16} />
                Add account
              </button>
            )}
          </div>
        </div>
        {add}
        {groups.length === 0 && !setup.steps.length && !busy && (
          <p className="ib-ov-empty">
            {adding ? 'No Claude Code, Codex, Antigravity or OpenCode account found on this computer.' : 'No Codex, Antigravity or OpenCode account found on this computer.'}
          </p>
        )}
        {groups.map(
          (group) =>
            group.line && (
              <p key={group.tool} data-ov-tool={group.tool} className="ib-ov-line">
                {group.line}
              </p>
            ),
        )}
        {/* Keep the account keyed across section changes. A reset must keep its own receipt. */}
        <div className="ib-u-list">
          {rows.flatMap((account, i) => [
            rows.length > 1 && account.section !== rows[i - 1]?.section && <h2 key={account.section}>{account.section}</h2>,
            <AccountRow key={account.row.removable ? `${account.row.key}:${account.row.removable.id}` : account.row.key} account={account} solo={rows.length === 1} now={clock} onRemoved={adding ? readAgain : null} />,
          ])}
        </div>
        <UsageSetup setup={setup} enable={enable && (async () => { await enable(); switched(); })} error={error} />
      </div>
    </section>
  );
}

export function AccountsRow({ on, onOpen, threads, canEnable }: { on: boolean; onOpen: () => void; threads?: readonly InboxListRow[]; canEnable?: boolean }) {
  const { groups } = useOverview();
  const near = overviewNearLimit(groups);
  const { first, later } = useUsageSetup(groups, threads, canEnable);
  return (
    <button
      type="button"
      className={`ib-nav${on ? ' ib-on' : ''}`}
      aria-current={on ? 'page' : undefined}
      aria-label={near ? `Usage, ${groups.find((group) => group.tool === near.tool)?.name}, ${near.pct} percent used` : undefined}
      data-accounts-nav=""
      onClick={onOpen}
    >
      <Icon name="gauge" />
      Usage
      {first && !later && !near && <span className="ib-u-fig ib-uo-nav">Set up</span>}
      {near && (
        <span className="ib-u-fig" data-accounts-figure="">
          <HostMark host={near.tool} />
          <strong>{near.pct}%</strong> used
        </span>
      )}
    </button>
  );
}
