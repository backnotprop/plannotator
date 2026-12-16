/**
 * Settings → Appearance (`#settings/appearance`), its own page since 2026-12-04, when General had grown too long: how
 * the Inbox looks. Light, dark or match this computer (Plannotator's one theme preference, so plan review, code
 * review and annotate follow it too), the text size, the font, the sidebar's layout, threads side by side, the agent
 * status marks, the annotation minimap, the copy shimmer, the palette for each half, and the favicon. The rows are the ones General
 * held, in the same order and the same row look; only their page changed. How the Inbox behaves (notifications,
 * keyboard, this browser's address) stays in General.
 */
import { INBOX_TEXT_SIZES } from '@plannotator/core/inbox-types';
import { FAVICON_STYLE_CHOICES, faviconDataUrl } from '@plannotator/core/favicon';
import type { SettingsModel } from '../api';
import { Icon } from '../icons';
import { Switch } from './SoundRow';
import { AgentStatusRow } from '../agents/AgentStatusSwitch';
import { ContentsDotsRow } from '../parts/ContentsDotsRow';
import { CopyShimmerRow } from '../parts/CopyShimmerRow';
import { useInboxTheme } from '../theme';
import { openSidebarCustomizer } from '../sidebarLayout';
import { PaletteRow } from './Palettes';
import { chooseTextSize, useInboxTextSize } from '../textSize';
import { FontSetting } from './FontSetting';
import { chooseFavicon, useInboxFavicon } from '../faviconChoice';
import { useSplitViewSwitch } from '../data/actions/settings';
import { splitViewSetting } from '../panes/beside';
import { usePhone } from '../phone';

const THEME_CHOICES = [
  { id: 'light', label: 'Light', icon: 'sun' },
  { id: 'dark', label: 'Dark', icon: 'moon' },
  { id: 'system', label: 'Match system', icon: 'system' },
] as const;

/**
 * Thread panes (config.json `inboxSplitView`, off by default; docs/agent-guides/inbox-window.md "Free layout"): several
 * threads side by side beside the list. Saved here, every window turns them on or off at once (useSplitViewSwitch).
 */
function SplitViewRow({ saved }: { saved: boolean }) {
  const { on, failed, toggle } = useSplitViewSwitch(saved);
  return (
    <div className="ib-prow" data-settings-split-view={on ? 'on' : 'off'}>
      <span className="ib-txt">
        <span className="ib-l" id="ib-split-view-label">
          Threads side by side
        </span>
        <span className="ib-desc" aria-live="polite">
          {failed
            ? 'Not saved. Try again.'
            : 'Open several threads at once: right-click a thread and choose Open to the side, or drag it next to the open one.'}
        </span>
      </span>
      <span className="ib-ctl">
        <Switch on={on} labelledBy="ib-split-view-label" onClick={toggle} />
      </span>
    </div>
  );
}

/** Settings → Appearance's page: one card of rows, under the page's own "Appearance" heading. */
export function AppearanceSection({ settings }: { settings: SettingsModel }) {
  const { mode, choose } = useInboxTheme();
  const textSize = useInboxTextSize();
  // Null from an Inbox that predates the setting: no row.
  const favicon = useInboxFavicon();
  // Null from a settings model without it: no row. Never on a phone, which always shows one thread.
  const splitView = splitViewSetting(settings);
  const phone = usePhone();
  return (
    <section className="ib-sgroup ib-sgroup-first" data-settings-theme={mode} aria-label="Appearance">
      <div className="ib-card">
        <div className="ib-prow">
          <span className="ib-txt">
            <span className="ib-l" id="ib-theme-label">
              Theme
            </span>
            <span className="ib-desc">Also plan review, code review and annotate.</span>
          </span>
          <span className="ib-ctl">
            <span className="ib-seg" role="radiogroup" aria-labelledby="ib-theme-label">
              {THEME_CHOICES.map((choice) => (
                <label key={choice.id} className="ib-seg-o" data-on={mode === choice.id ? '' : undefined}>
                  <input type="radio" name="ib-theme" value={choice.id} checked={mode === choice.id} onChange={() => choose(choice.id)} />
                  <Icon name={choice.icon} size={14} />
                  {choice.label}
                </label>
              ))}
            </span>
          </span>
        </div>
        <div className="ib-prow" data-settings-text-size={textSize}>
          <span className="ib-txt">
            <span className="ib-l" id="ib-text-size-label">
              Text size
            </span>
            <span className="ib-desc">{textSize === 14 ? 'The default. Applies to the whole Inbox.' : 'Applies to the whole Inbox; 14 is the default.'}</span>
          </span>
          <span className="ib-ctl">
            <span className="ib-seg" role="radiogroup" aria-labelledby="ib-text-size-label">
              {INBOX_TEXT_SIZES.map((size) => (
                <label key={size} className="ib-seg-o" data-on={textSize === size ? '' : undefined}>
                  <input type="radio" name="ib-text-size" value={size} checked={textSize === size} aria-label={`${size} px`} onChange={() => void chooseTextSize(size)} />
                  {size}
                </label>
              ))}
            </span>
          </span>
        </div>
        <FontSetting />
        {/* The sidebar's layout (approval "inbox-sidebar-customize"): the keyboard's way to the Customize panel, and the phone's. */}
        <div className="ib-prow" data-settings-sidebar="">
          <span className="ib-txt">
            <span className="ib-l" id="ib-sidebar-label">
              Sidebar
            </span>
            <span className="ib-desc">What shows, and where. Also from a right-click on the sidebar.</span>
          </span>
          <span className="ib-ctl">
            <button
              type="button"
              className="ib-btn"
              aria-describedby="ib-sidebar-label"
              aria-haspopup="dialog"
              onClick={(event) => openSidebarCustomizer(event.currentTarget)}
              data-settings-customize-sidebar=""
            >
              Customize…
            </button>
          </span>
        </div>
        {splitView && !phone && <SplitViewRow saved={splitView.on} />}
        {/* Agent status (agents/agentStatus.ts, owner 2026-11-18): every agent's mark; the ⋮ menu has the same switch. */}
        <AgentStatusRow />
        {/* Annotation minimap (data/contentsDots.ts, owner 2026-11-21): the contents rail's comments as dots; the rail itself stays. A phone has no rail. */}
        {!phone && <ContentsDotsRow />}
        <CopyShimmerRow />
        <PaletteRow />
        {favicon && (
          <div className="ib-prow" data-settings-favicon={favicon}>
            <span className="ib-txt">
              <span className="ib-l" id="ib-favicon-label">
                Favicon
              </span>
              <span className="ib-desc">The icon on this tab and on the installed app. Also plan review, code review and annotate.</span>
            </span>
            <span className="ib-ctl">
              <span className="ib-seg" role="radiogroup" aria-labelledby="ib-favicon-label">
                {FAVICON_STYLE_CHOICES.map((choice) => (
                  <label key={choice.id} className="ib-seg-o" data-on={favicon === choice.id ? '' : undefined}>
                    <input type="radio" name="ib-favicon" value={choice.id} checked={favicon === choice.id} onChange={() => void chooseFavicon(choice.id)} />
                    <img src={faviconDataUrl(choice.id)} alt="" width={16} height={16} className="ib-favicon-o" />
                    {choice.label}
                  </label>
                ))}
              </span>
            </span>
          </div>
        )}
      </div>
    </section>
  );
}
