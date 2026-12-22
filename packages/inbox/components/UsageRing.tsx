import type { InboxListRow } from '@plannotator/core/inbox-types';
import { HostMark } from '../icons';
import { useOverview } from '../useOverview';
import { useUsageSetup } from '../useUsageSetup';
import { ageText, overviewFullest, resetText } from '../accountsOverview';
import { usageAccounts, type UsageAccount } from '../usageAvailability';
import { USAGE_TRACK, usageFill } from '../usageGlyph';
import { Tip } from './Tip';

/** The Usage icon (approved 2026-12-17): a ring that fills, with a dot in its middle so it never reads as a spinner. */
export function UsageGlyph({ pct }: { pct: number | null }) {
  const fill = usageFill(pct);
  return (
    <svg className="ib-ic ib-ug" viewBox="0 0 24 24" aria-hidden="true" focusable="false" data-usage-glyph="">
      <path className="ib-ug-track" d={USAGE_TRACK} pathLength={100} />
      {!!fill && <path className="ib-ug-fill" d={USAGE_TRACK} pathLength={100} strokeDasharray={`${fill} 100`} />}
      {fill !== null && <circle className="ib-ug-dot" cx={12} cy={12} r={2.25} />}
    </svg>
  );
}

function Limits({ account, now }: { account: UsageAccount; now: Date }) {
  const { row, limits } = account;
  const lines = limits.filter((limit) => limit.meter && !limit.meter.expired);
  if (lines.length === 0) {
    const text = row.problem?.text ?? (limits.some((l) => l.meter?.expired) ? 'Refresh needed' : limits.find((l) => l.note)?.note);
    return text ? <span className="ib-up-note">{text}</span> : null;
  }
  return (
    <>
      {lines.map(({ meter, label, scope }, i) => (
        <span key={i} className="ib-up-limit" data-hot={(meter!.high && !row.stale) || undefined}>
          <span className="ib-up-label">{[scope, label].filter(Boolean).join(' · ')}</span>
          <span className="ib-up-track" aria-hidden="true">
            <i style={{ transform: `scaleX(${meter!.pct / 100})` }} />
          </span>
          <span className="ib-up-pct">{meter!.pct}%</span>
          <span className="ib-up-reset">{resetText(meter!.resetsAt, now)}</span>
        </span>
      ))}
    </>
  );
}

/** The panel the icon opens on hover or focus: every account, each limit a thin bar, its percent and when it resets. */
function UsagePanel({ accounts, setup, busy, newest, now }: { accounts: UsageAccount[]; setup: boolean; busy: boolean; newest: number | null; now: number }) {
  const clock = new Date(now);
  const read = accounts.length > 0 && newest !== null && !busy ? `Read ${ageText(newest, now)}` : null;
  return (
    <span className="ib-up" data-usage-panel="">
      <span className="ib-up-head">
        <strong>Usage</strong>
        {accounts.length > 0 && <span>Resets</span>}
      </span>
      {accounts.length === 0 && <span className="ib-up-note">{setup ? 'Not set up yet. Click to set it up.' : busy ? 'Reading…' : 'Nothing read yet.'}</span>}
      {accounts.map((account) => {
        const { group, row } = account;
        const who = row.name !== 'Main' && row.name !== group.name ? row.name : null;
        const side = row.note ?? row.plan;
        return (
          <span key={row.key} className="ib-up-acct" data-stale={row.stale || undefined} data-usage-account={row.key}>
            <span className="ib-up-who">
              <HostMark host={group.tool} />
              <strong>{group.name}</strong>
              {who && <span className="ib-up-name"> · {who}</span>}
              {row.stale && row.readAt !== null ? <span className="ib-up-side">Read {ageText(row.readAt, now)}</span> : side && <span className="ib-up-side">{side}</span>}
            </span>
            <Limits account={account} now={clock} />
          </span>
        );
      })}
      {read && <span className="ib-up-foot">{read}</span>}
    </span>
  );
}

/**
 * Usage in the sidebar's foot bar: an icon that fills with the fullest limit read in the last 15 minutes, warning
 * colour from 90%, dashed while nothing is known. Pointing at it (or focus) opens the panel; a click, or a tap on a
 * phone, opens the Usage page. Reads nothing of its own: the numbers are the Usage page's (useOverview).
 */
export function UsageRing({ on, onOpen, threads }: { on: boolean; onOpen: () => void; threads?: readonly InboxListRow[] }) {
  const { groups: readings, busy, newest, now } = useOverview();
  const { groups, first, later } = useUsageSetup(readings, threads);
  const top = overviewFullest(groups);
  const setup = first && !later && !top;
  const name = groups.find((group) => group.tool === top?.tool)?.name;
  return (
    <Tip content={<UsagePanel accounts={usageAccounts(groups)} setup={setup} busy={busy} newest={newest} now={now} />} align="start" wide={false}>
      <button
        type="button"
        className={`ib-usage-tg${on ? ' ib-on' : ''}`}
        aria-label={top ? `Usage, ${name}, ${top.pct} percent used` : setup ? 'Usage, set up' : 'Usage'}
        aria-current={on ? 'page' : undefined}
        data-accounts-nav=""
        data-usage-pct={top?.pct}
        data-high={top?.high ? '' : undefined}
        data-setup={setup ? '' : undefined}
        onClick={onOpen}
      >
        <UsageGlyph pct={top ? top.pct : null} />
      </button>
    </Tip>
  );
}
