/**
 * Settings → About → Privacy: the anonymous usage totals' switch and "See
 * what's sent" (packages/server/inbox-usage.ts). Opening About reads only the
 * switch; the reports are asked for when "See what's sent" is pressed: the
 * ones waiting to be sent (built by the sender's own code; none when off) and
 * the last one sent per group, read from the Inbox, never made up here. A
 * failed read shows the switch as on and the link without a report; nothing
 * here can break Settings.
 */
import { useEffect, useState } from 'react';
import { MANAGED_SETTING_WORDS } from '@plannotator/core/managed-settings';
import { readUsage, readUsageShown, saveUsage, type UsageShown, type UsageShownReport, type UsageState } from '../usageApi';

/** The report, one group or section per line, so a person can read it. */
export function usageReportText(report: Record<string, unknown>): string {
  const lines = ['{'];
  const entries = Object.entries(report);
  entries.forEach(([key, value], i) => {
    const end = i === entries.length - 1 ? '' : ',';
    if (value && typeof value === 'object') {
      lines.push(`  ${JSON.stringify(key)}: {`);
      const inner = Object.entries(value as Record<string, unknown>);
      inner.forEach(([k, v], j) => lines.push(`    ${JSON.stringify(k)}: ${JSON.stringify(v).replace(/,"/g, ', "').replace(/":/g, '": ')}${j === inner.length - 1 ? '' : ','}`));
      lines.push(`  }${end}`);
    } else lines.push(`  ${JSON.stringify(key)}: ${JSON.stringify(value)}${end}`);
  });
  lines.push('}');
  return lines.join('\n');
}

/** A heading and its reports, one block each; nothing when there are none. */
function UsageReports({ heading, reports, kind }: { heading: string; reports: UsageShownReport[]; kind: 'next' | 'last' }) {
  if (!reports.length) return null;
  return (
    <>
      <span>{heading}</span>
      {reports.map((r) => (
        <pre key={`${r.day}-${Object.keys(r.report).join()}`} className="ib-usage-report" data-usage-kind={kind}>
          {usageReportText(r.report)}
        </pre>
      ))}
    </>
  );
}

export function AboutUsage() {
  const [state, setState] = useState<UsageState | null>(null);
  const [shown, setShown] = useState<UsageShown | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let live = true;
    readUsage()
      .then((s) => live && setState(s))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);

  const on = state?.on ?? true;
  const envOff = state?.off && state.off !== 'setting' && state.off !== 'dev' ? state.off : null;
  const reload = () => {
    readUsageShown()
      .then((s) => {
        setShown(s);
        setState({ on: s.on, off: s.off });
      })
      .catch(() => {});
  };
  const toggle = () => {
    if (saving) return;
    setSaving(true);
    saveUsage(!on)
      .then((s) => {
        setState(s);
        // The view follows: off, nothing is waiting any more.
        if (open) reload();
      })
      .catch(() => {})
      .finally(() => setSaving(false));
  };
  const off = state?.off ?? null;
  const next = off ? [] : (shown?.next ?? []);
  const last = shown?.last ?? [];

  return (
    <div className="ib-card" data-settings-usage="">
      <div className="ib-prow">
        <span className="ib-txt">
          <span className="ib-l" id="ib-usage-on">
            Send anonymous usage totals
          </span>
          <span className="ib-desc">
            {envOff === 'managed' ? MANAGED_SETTING_WORDS.locked : envOff ? `Off because ${envOff === 'CI' ? 'a CI variable' : envOff} is set.` : 'Once a day: which features are on and roughly how much each was used. No names, no content, no ID.'}
          </span>
        </span>
        <span className="ib-ctl">
          <button type="button" role="switch" className="ib-sw" aria-checked={on && !envOff} aria-labelledby="ib-usage-on" disabled={!state || envOff !== null || saving} onClick={toggle} />
        </span>
      </div>
      <div className="ib-prow">
        <span className="ib-txt">
          <button
            type="button"
            className="ib-lnk"
            aria-expanded={open}
            onClick={() => {
              if (!open) reload();
              setOpen(!open);
            }}
          >
            {open ? 'Hide' : "See what's sent"}
          </button>
          {open && (
            <span className="ib-desc" data-usage-report="">
              {off && <span>Usage totals are off, so nothing is sent.</span>}
              <UsageReports heading="Waiting to be sent, as it would be sent now" reports={next} kind="next" />
              <UsageReports heading="Last sent" reports={last} kind="last" />
              {!off && shown && !next.length && !last.length && <span>Nothing sent or waiting yet.</span>}
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
