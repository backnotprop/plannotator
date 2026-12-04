import { configStore, useConfigValue } from '@plannotator/ui/config';
import { Switch } from '../components/SoundRow';

/**
 * Settings → General → Appearance: the copy shimmer's switch (ui's `utils/copyShimmer`, on by default). The config
 * store's `copyShimmer` cookie, the one plan review's Settings → Display and code review's General set, so one choice
 * holds on every surface in this browser; configureUI.ts makes the shimmer follow it at once.
 */
export function CopyShimmerRow() {
  const on = useConfigValue('copyShimmer');
  return (
    <div className="ib-prow" data-settings-copy-shimmer={on ? 'on' : 'off'}>
      <span className="ib-txt">
        <span className="ib-l" id="ib-copy-shimmer-label">
          Copy shimmer
        </span>
        <span className="ib-desc">A band of light crosses the highlight when you copy.</span>
      </span>
      <span className="ib-ctl">
        <Switch on={on} labelledBy="ib-copy-shimmer-label" onClick={() => configStore.set('copyShimmer', !on)} />
      </span>
    </div>
  );
}
