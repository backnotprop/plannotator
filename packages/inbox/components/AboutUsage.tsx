/**
 * Settings → About → Privacy: the anonymous usage totals' switch
 * (packages/server/inbox-usage.ts), one row whose line ends with the privacy
 * policy link. Off by an environment variable, the line says which one and
 * the switch is locked; off by an organization's managed settings, it says
 * so. A failed read shows the switch as on; nothing here can break Settings.
 */
import { useEffect, useState } from 'react';
import { MANAGED_SETTING_WORDS } from '@plannotator/core/managed-settings';
import { readUsage, saveUsage, type UsageState } from '../usageApi';

export function AboutUsage() {
  const [state, setState] = useState<UsageState | null>(null);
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

  return (
    <div className="ib-card" data-settings-usage="">
      <div className="ib-prow">
        <span className="ib-txt">
          <span className="ib-l" id="ib-usage-on">
            Send anonymous usage totals
          </span>
          <span className="ib-desc">
            {envOff === 'managed' ? MANAGED_SETTING_WORDS.locked : envOff ? `Off because ${envOff === 'CI' ? 'a CI variable' : envOff} is set.` : 'Once a day: which features are on and roughly how much each was used. No names, no content, no ID.'}{' '}
            <a href="https://plannotator.ai/privacy" target="_blank" rel="noopener noreferrer">
              Privacy policy
            </a>
          </span>
        </span>
        <span className="ib-ctl">
          <button type="button" role="switch" className="ib-sw" aria-checked={on && !envOff} aria-labelledby="ib-usage-on" disabled={!state || envOff !== null || saving} onClick={toggle} />
        </span>
      </div>
    </div>
  );
}
