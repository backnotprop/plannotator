import { useEffect, useRef, useState } from 'react';
import { Switch } from '../components/SoundRow';
import { behindApi } from './behindApi';
import { BEHIND_WORDS } from './behindWords';

/** The settings read's `behind_nudge` (inbox-behind-auto.ts `wire`): on or off, or null from an Inbox without the switch. */
export function behindAutoOfSettings(settings: unknown): boolean | null {
  const value = settings && typeof settings === 'object' ? (settings as { behind_nudge?: { on?: unknown } }).behind_nudge : undefined;
  return typeof value?.on === 'boolean' ? value.on : null;
}

/**
 * Settings → Capabilities → "Nudge on its own" (Fallen behind's switch, its second home: once it is on and nothing
 * needs the person the pill is not drawn, so the dialog cannot be reached; here the person always sees it and can turn
 * it off). The same setting as the dialog's switch (config.json `inboxBehindNudge`, one set across linked computers) and
 * the dialog's words. It reads the setting again as it shows, since the dialog or a linked computer may have flipped it
 * after this window read its settings. A save that fails is wordless, as the dialog's is: the switch shows what is saved.
 */
export function BehindSettingsRow({ saved }: { saved: boolean }) {
  const [on, setOn] = useState(saved);
  const busy = useRef(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    void behindApi.readAuto().then((truth) => {
      if (live.current && !busy.current && truth !== null) setOn(truth);
    });
    return () => {
      live.current = false;
    };
  }, []);
  const flip = async () => {
    if (busy.current) return;
    busy.current = true;
    const next = !on;
    setOn(next);
    try {
      await behindApi.setAuto(next);
    } catch {
      const truth = await behindApi.readAuto();
      if (live.current) setOn(truth ?? !next);
    }
    busy.current = false;
  };
  return (
    <div className="ib-prow" data-settings-behind-nudge={on ? 'on' : 'off'}>
      <span className="ib-txt">
        <span className="ib-l" id="ib-behind-nudge-label">
          {BEHIND_WORDS.autoLabel}
        </span>
        <span className="ib-desc">{BEHIND_WORDS.autoLine}</span>
      </span>
      <span className="ib-ctl">
        <Switch on={on} labelledBy="ib-behind-nudge-label" onClick={() => void flip()} />
      </span>
    </div>
  );
}
