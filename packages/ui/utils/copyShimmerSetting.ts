import { configStore } from '../config/configStore';
import { SETTINGS } from '../config/settings';
import { setCopyShimmerPreference } from './copyShimmer';

/**
 * Make the copy shimmer follow the person's "Copy shimmer" switch (the config
 * store's `copyShimmer`, a cookie): now, and on every change, so the switch
 * takes effect without a reload. Plannotator's own apps call it once, after
 * `configurePlannotatorUI({ copyShimmer: true })`; a host that does not call
 * it keeps the host's choice alone. Returns the unsubscribe.
 *
 * It runs at import, so it reads the switch without resolving the store
 * (`peek`, else the cookie): resolving seeds every default's cookie before
 * ThemeProvider installs the app's own, and the Inbox's "match this computer"
 * started dark on a light computer.
 */
export function followCopyShimmerSetting(): () => void {
  const apply = () =>
    setCopyShimmerPreference(configStore.peek('copyShimmer') ?? SETTINGS.copyShimmer.fromCookie() ?? SETTINGS.copyShimmer.defaultValue);
  apply();
  return configStore.subscribe(apply);
}
