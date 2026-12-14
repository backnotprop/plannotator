import { useCallback, useEffect, useMemo, useState, type CSSProperties } from 'react';
import type { InboxCodexAccount, InboxOpenCodeUsage } from '@plannotator/core/inbox-types';
import { inboxApi } from '../api';
import { readOpenCodeUsage } from '../codexAccount';
import { HostMark, Icon } from '../icons';
import { useAccounts, type AccountsView } from '../useAccounts';
import { ageText, overviewGroups, resetText, type OverviewCell, type OverviewGroup, type OverviewRow, type Timed } from '../accountsOverview';
import { SidebarTrigger } from '../shell/sidebar';

/** The clock the rows' ages and "Refresh needed" are read against moves on by itself this often; nothing is read again. */
const CLOCK_MS = 30_000;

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
  const sub = [row.note, row.extra, row.stale && row.readAt !== null ? `read ${ageText(row.readAt, now.getTime())}` : null].filter(Boolean).join(' · ');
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

/**
 * The Accounts page (#accounts): every account of Claude Code, Codex and OpenCode the Inbox can read, here and on
 * each linked machine, with what is used of each limit and when it resets (accountsOverview.ts). Read when the page
 * opens and on Refresh; the reads keep their own short reuse on the server.
 */
export function AccountsPage({ phone }: { phone: boolean }) {
  const { view, machines, read, reading } = useAccounts();
  const [claude, setClaude] = useState<Timed<AccountsView> | null>(null);
  const [machinesAt, setMachinesAt] = useState(() => Date.now());
  const [codex, setCodex] = useState<Timed<InboxCodexAccount> | null>(null);
  const [opencode, setOpenCode] = useState<Timed<InboxOpenCodeUsage> | null>(null);
  const [others, setOthers] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  // When each answer came: a row's age counts from it.
  useEffect(() => {
    if (view) setClaude({ read: view, at: Date.now() });
  }, [view]);
  useEffect(() => setMachinesAt(Date.now()), [machines]);

  const readOthers = useCallback(() => {
    let live = true;
    // Two reads, Codex's and OpenCode's.
    setOthers((n) => n + 2);
    const done = () => live && setOthers((n) => n - 1);
    inboxApi
      .codexAccount()
      .then((answer) => live && setCodex({ read: answer.account, at: Date.now() }))
      .catch(() => {})
      .finally(done);
    readOpenCodeUsage()
      .then((answer) => live && setOpenCode({ read: answer.usage, at: Date.now() }))
      .catch(() => {})
      .finally(done);
    return () => {
      live = false;
    };
  }, []);

  // Opening the page reads every tool again.
  useEffect(() => {
    void read({ fresh: true });
    return readOthers();
  }, [read, readOthers]);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), CLOCK_MS);
    return () => clearInterval(timer);
  }, []);

  const groups = useMemo(() => overviewGroups({ claude, machines, machinesAt, codex, opencode, now }), [claude, machines, machinesAt, codex, opencode, now]);
  const busy = reading || others > 0;
  const readAts = groups.flatMap((group) => group.rows.map((row) => row.readAt)).filter((at): at is number => at !== null);
  const newest = readAts.length > 0 ? Math.max(...readAts) : null;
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
          onClick={() => {
            void read({ fresh: true });
            readOthers();
          }}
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
