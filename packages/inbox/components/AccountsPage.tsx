import { useEffect, type CSSProperties } from 'react';
import { HostMark, Icon } from '../icons';
import { useOverview } from '../useOverview';
import { ageText, overviewNearLimit, resetText, type OverviewCell, type OverviewGroup, type OverviewRow } from '../accountsOverview';
import { SidebarTrigger } from '../shell/sidebar';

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

function AccountRow({ row, group, now }: { row: OverviewRow; group: OverviewGroup; now: Date }) {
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
    </div>
  );
}

export function AccountsPage({ phone }: { phone: boolean }) {
  const { groups, busy, newest, now, refresh, readIfNone } = useOverview();
  // Opening the page reads nothing more: the reads keep their timing, and Refresh is here.
  useEffect(() => readIfNone(), [readIfNone]);
  const clock = new Date(now);

  return (
    <section className="ib-dpage ib-ov" aria-label="Accounts" data-accounts-page="" data-phone={phone ? '' : undefined}>
      <div className="ib-dh">
        <SidebarTrigger />
        <h1 tabIndex={-1}>Accounts</h1>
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
      </div>
      {groups.length === 0 && !busy && <p className="ib-ov-empty">No Claude Code, Codex or OpenCode account found on this computer.</p>}
      {groups.map((group) => (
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
              <AccountRow key={row.key} row={row} group={group} now={clock} />
            ))}
          </div>
        </section>
      ))}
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
      aria-label={near ? `Accounts: ${near.pct} percent used` : undefined}
      data-accounts-nav=""
      onClick={onOpen}
    >
      <Icon name="user" />
      Accounts
      {near && (
        <span className="ib-usage-fig" data-accounts-figure="">
          <HostMark host={near.tool} />
          {near.pct}%
        </span>
      )}
    </button>
  );
}
