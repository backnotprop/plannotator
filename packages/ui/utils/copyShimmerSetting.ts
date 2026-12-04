import { configStore } from '../config/configStore';
import { setCopyShimmerPreference } from './copyShimmer';

/**
 * Make the copy shimmer follow the person's "Copy shimmer" switch (the config
 * store's `copyShimmer`, a cookie): now, and on every change, so the switch
 * takes effect without a reload. Plannotator's own apps call it once, after
 * `configurePlannotatorUI({ copyShimmer: true })`; a host that does not call
 * it keeps the host's choice alone. Returns the unsubscribe.
 */
export function followCopyShimmerSetting(): () => void {
  const apply = () => setCopyShimmerPreference(configStore.get('copyShimmer'));
  apply();
  return configStore.subscribe(apply);
}
