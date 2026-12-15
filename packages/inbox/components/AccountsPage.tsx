import { useEffect, useState, type CSSProperties } from 'react';
import { IconBarChart } from '@pierre/icons';
import { HostMark, Icon } from '../icons';
import { useOverview } from '../useOverview';
import { ageText, overviewNearLimit, resetText, type OverviewCell, type OverviewGroup, type OverviewRow } from '../accountsOverview';
import { SidebarTrigger } from '../shell/sidebar';
import { addedAccounts, type AccountTool } from '../data/addedAccounts';
import { useAccounts } from '../useAccounts';
import { AccountAdd, toolOfHeldSignIn } from './AccountAdd';

function Meter({ cell, column, now }: { cell: OverviewCell; column: string; now: Date }) {
  if ('none' in cell) {
    return (
      <div className="ib-ov-m" data-none="">
        <span className="ib-ov-k">{column}</span>
        <span className="ib-ov-none">{cell.none}</span>
      </div>
    );
  }
  const resets = resetText(cell.resetsAt, now);
  return (
    <div className="ib-ov-m" data-high={cell.high && !cell.expired ? '' : undefined} data-expired={cell.expired ? '' : undefined} aria-label={cell.expired ? `${column}: reset since this reading` : `${column}: ${cell.pct} percent used${resets ? `, resets ${resets}` : ''}`}>
      <span className="ib-ov-k" aria-hidden="true">
        {column}
      </span>
      <i className="ib-ov-tr" aria-hidden="true" style={{ '--ib-ov-w': `${cell.expired ? 0 : cell.pct}%` } as CSSProperties} />
      <span className="ib-ov-pct" aria-hidden="true">
        {cell.expired ? '–' : `${cell.pct}%`}
      </span>
      <span className="ib-ov-rs" aria-hidden="true">
        {cell.expired ? 'Refresh needed' : resets ? `resets ${resets}` : null}
      </span>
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

function AccountRow({ row, group, now, onRemoved }: { row: OverviewRow; group: OverviewGroup; now: Date; onRemoved: (() => void) | null }) {
  const agents = row.agents > 0 ? `${row.agents} ${row.agents === 1 ? 'agent' : 'agents'}` : null;
  const sub = [row.note, agents, row.extra, row.stale && row.readAt !== null ? `read ${ageText(row.readAt, now.getTime())}` : null].filter(Boolean).join(' · ');
  return (
    <div className="ib-ov-row" role="listitem" data-ov-row={row.key} data-stale={row.stale ? '' : undefined}>
      <div className="ib-ov-who">
        <span className="ib-ov-nm">
          {row.name}
          {row.plan && <span className="ib-ov-plan">{row.plan}</span>}
        </span>
        {sub && <span className="ib-ov-sub">{sub}</span>}
      </div>
      {row.problem ? (
        <div className="ib-ov-problem" data-ov-problem="">
          {row.problem.text}
          {row.problem.command && (
            <>
              {' · '}Run <code>{row.problem.command}</code> in Terminal.
            </>
          )}
        </div>
      ) : (
        row.cells.map((cell, i) => <Meter key={group.columns[i]} cell={cell} column={group.columns[i]!} now={now} />)
      )}
      {onRemoved && row.removable && <RemoveAccount tool={group.tool === 'codex' ? 'codex' : 'claude'} removable={row.removable} name={row.name} onRemoved={onRemoved} />}
    </div>
  );
}

export function AccountsPage({ phone, adding = false }: { phone: boolean; adding?: boolean }) {
  const { groups, busy, newest, now, refresh, switched, readIfNone } = useOverview();
  const { machines, view } = useAccounts();
  /** The agent the open Add row is for; null while it is closed. */
  const [addTool, setAddTool] = useState<AccountTool | null>(toolOfHeldSignIn);
  const readAgain = () => refresh(true);
  const addUnder = addTool === 'codex' ? 'codex' : 'claude-code';
  const add = adding && addTool ? <AccountAdd key="add" tool={addTool} onTool={groups.some((group) => group.tool === 'codex') ? setAddTool : null} rows={groups.find((group) => group.tool === addUnder)?.rows ?? []} machines={machines.map(({ id, name }) => ({ id, name }))} onAdded={readAgain} onClose={() => setAddTool(null)} /> : null;
  // Opening the page reads nothing more: the reads keep their timing, and Refresh is here.
  useEffect(() => readIfNone(), [readIfNone]);
  // Several accounts turned on or off since the last read: what it answered no longer stands.
  const claudeRead = view ? view.state !== 'off' : null;
  useEffect(() => {
    if (claudeRead !== null && claudeRead !== adding) switched();
  }, [claudeRead, adding, switched]);
  const clock = new Date(now);

  return (
    <section className="ib-dpage ib-ov" aria-label="Usage" data-accounts-page="" data-phone={phone ? '' : undefined}>
      <div className="ib-dh">
        <SidebarTrigger />
        <h1 tabIndex={-1}>Usage</h1>
      </div>
      <div className="ib-ov-bar">
        <span className="ib-ov-read" data-ov-read="" aria-live="polite">
          {busy ? 'Reading…' : newest !== null ? `Read ${ageText(newest, now)}` : null}
        </span>
        <button
          type="button"
          className="ib-ov-refresh"
          disabled={busy}
          onClick={() => refresh(true)}
          data-ov-refresh=""
        >
          <Icon name="refresh" size={15} />
          Refresh
        </button>
        {/* Where accounts are added and switched: never a dead end (Settings → Accounts points back here). */}
        <span className="ib-ov-where">
          {adding ? (
            <>
              <a href="#settings/accounts" data-ov-settings-link="">
                Account settings
              </a>
              <button type="button" className="ib-btn ib-sm" data-ov-add-open="" disabled={addTool !== null} onClick={() => setAddTool('claude')}>
                Add account
              </button>
            </>
          ) : (
            <a href="#settings/accounts" data-ov-settings-link="">
              Account settings
            </a>
          )}
        </span>
      </div>
      {groups.length === 0 && !busy && <p className="ib-ov-empty">{adding ? 'No Claude Code, Codex or OpenCode account found on this computer.' : 'No Codex or OpenCode account found on this computer.'}</p>}
      {/* One keyed list with the groups, under the agent's it is for: a read landing mid-sign-in moves the row, never resets it. */}
      {[
        ...(add && !groups.some((group) => group.tool === addUnder) ? [add] : []),
        ...groups.flatMap((group) => [
        <section key={group.tool} className="ib-ov-tool" aria-label={group.name} data-ov-tool={group.tool}>
          <div className="ib-ov-th">
            <span className="ib-ov-tn">
              <HostMark host={group.tool} />
              {group.name}
            </span>
            {group.columns.map((column) => (
              <span key={column} className="ib-ov-cl">
                {column}
              </span>
            ))}
          </div>
          {group.line && <p className="ib-ov-line">{group.line}</p>}
          <div role="list">
            {group.rows.map((row) => (
              <AccountRow key={row.key} row={row} group={group} now={clock} onRemoved={adding ? readAgain : null} />
            ))}
          </div>
        </section>,
        ...(group.tool === addUnder && add ? [add] : []),
        ]),
      ]}
    </section>
  );
}

export function AccountsRow({ on, onOpen }: { on: boolean; onOpen: () => void }) {
  const near = overviewNearLimit(useOverview().groups);
  return (
    <button
      type="button"
      className={`ib-nav${on ? ' ib-on' : ''}`}
      aria-current={on ? 'page' : undefined}
      aria-label={near ? `Usage: ${near.pct} percent used` : undefined}
      data-accounts-nav=""
      onClick={onOpen}
    >
      <IconBarChart size={16} className="ib-pic" aria-hidden />
      Usage
      {near && (
        <span className="ib-usage-fig" data-accounts-figure="">
          <HostMark host={near.tool} />
          {near.pct}%
        </span>
      )}
    </button>
  );
}
