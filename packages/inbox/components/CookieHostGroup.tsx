import { Switch } from './SoundRow';
import type { InboxCookieHost } from '../api';
import { cookieHostDescription } from '@plannotator/ui/hooks/useCookieHostSetting';

/**
 * "Open Plannotator at plannotator.localhost" (#2184), the switch plan review,
 * code review and annotate show in their Settings too: config.json
 * `urlHost: "plannotator.localhost"`. Locked (with the reason) while
 * PLANNOTATOR_URL_HOST is set or config.json holds another `urlHost`, which it
 * never replaces. From the owner's
 * phone (`remote`) it is still the computer's browser that the switch changes, so the heading says so.
 */
export function CookieHostGroup({ cookieHost, remote, onToggle }: { cookieHost: InboxCookieHost; remote: boolean; onToggle: (next: boolean) => void }) {
  const locked = cookieHost.env !== null || cookieHost.url_host !== null;
  const state = cookieHost.env !== null ? 'locked-env' : cookieHost.url_host !== null ? 'locked-url-host' : cookieHost.on ? 'on' : 'off';
  return (
    <section className="ib-sgroup" data-settings-cookie-host={state} aria-labelledby="ib-g-browser">
      <h2 id="ib-g-browser">{remote ? 'The computer’s browser' : 'This browser'}</h2>
      <div className="ib-card">
        <div className="ib-prow">
          <span className="ib-txt">
            <span className="ib-l" id="ib-cookie-host-label">
              Open Plannotator at plannotator.localhost
            </span>
            <span className="ib-desc">{cookieHostDescription({ on: cookieHost.on, env: cookieHost.env ?? undefined, urlHost: cookieHost.url_host ?? undefined }, { inbox: true })}</span>
          </span>
          <span className="ib-ctl">
            <Switch on={cookieHost.on} labelledBy="ib-cookie-host-label" disabled={locked} onClick={() => onToggle(!cookieHost.on)} />
          </span>
        </div>
      </div>
    </section>
  );
}
