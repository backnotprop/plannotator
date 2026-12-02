/**
 * Settings → About → Privacy: the anonymous usage totals' switch and "See
 * what's sent" (packages/server/inbox-usage.ts). The report shown is
 * yesterday's, exactly the bytes a check sends, read from the Inbox, never
 * made up here. A failed read shows the switch as on and the link without a
 * report; nothing here can break Settings.
 */
import { useEffect, useState } from 'react';
import { readUsage, saveUsage, type UsageState } from '../usageApi';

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

export function AboutUsage() {
  const [state, setState] = useState<UsageState | null>(null);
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
  const toggle = () => {
    if (saving) return;
    setSaving(true);
    saveUsage(!on)
      .then(setState)
      .catch(() => {})
      .finally(() => setSaving(false));
  };
  const reload = () => {
    readUsage()
      .then(setState)
      .catch(() => {});
  };

  return (
    <div className="ib-card" data-settings-usage="">
      <div className="ib-prow">
        <span className="ib-txt">
          <span className="ib-l" id="ib-usage-on">
            Send anonymous usage totals
          </span>
          <span className="ib-desc">
            {envOff ? `Off because ${envOff === 'CI' ? 'a CI variable' : envOff} is set.` : 'Once a day: which features are on and roughly how much each was used. No names, no content, no ID.'}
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
              {state?.report ? (
                <>
                  <span>Yesterday&apos;s report (UTC), exactly as it is sent</span>
                  <pre className="ib-usage-report">{usageReportText(state.report)}</pre>
                </>
              ) : (
                <span>Nothing to send for yesterday.</span>
              )}
              {state?.off && <span>Usage totals are off, so this is not sent.</span>}
            </span>
          )}
        </span>
      </div>
    </div>
  );
}
