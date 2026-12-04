/**
 * Settings → Reviews' last group, Pull requests: "Repos you forked: only mine" (config.json `inboxUpstreamOnlyMine`,
 * packages/server/inbox-pull-upstream.ts), drawn with the page's own section markup and switch. A press shows at once
 * and holds until a settings read after its save landed; a save that fails puts back what they say. The server tells
 * every window to read its lists again (`event: pulls-hidden`).
 */
import { useEffect, useSyncExternalStore } from 'react';
import { apiPost } from '../api';
import { inboxUrl } from '../inboxUrl';
import { INBOX_REVIEW_SETTINGS_CONTROLS } from './InboxReviewControls';

/** The settings this page was given: a new object on every settings read. */
type Saved = { on: boolean };

/**
 * The value pressed here, the settings it was pressed over (the last read before its save landed), and whether the
 * save landed. Once it has, any later settings read wins, also one that says the old value (another window's flip).
 */
let pressed: { on: boolean; over: Saved; landed: boolean } | null = null;
const listeners = new Set<() => void>();
const tell = () => {
  for (const listener of listeners) listener();
};
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};
const read = () => pressed;

async function choose(on: boolean, over: Saved): Promise<void> {
  const press = { on, over, landed: false };
  pressed = press;
  tell();
  try {
    await apiPost(inboxUrl('/settings'), { upstream_only_mine: { on } });
    if (pressed !== press) return;
    pressed = { ...press, landed: true };
  } catch {
    if (pressed !== press) return;
    pressed = null;
  }
  tell();
}

/** Tests only: no press held. */
export function resetUpstreamOnlyMineForTests(): void {
  pressed = null;
  tell();
}

export function UpstreamOnlyMine({ saved }: { saved: Saved }) {
  const press = useSyncExternalStore(subscribe, read, read);
  const held = !!press && (!press.landed || press.over === saved);
  useEffect(() => {
    if (!press || pressed !== press) return;
    // A read while the save is on its way may not hold it yet: the press is measured from that read instead.
    if (!press.landed && press.over !== saved) pressed = { ...press, over: saved };
    else if (press.landed && press.over !== saved) {
      pressed = null;
      tell();
    }
  }, [press, saved]);
  const on = held ? press.on : saved.on;
  const { Switch } = INBOX_REVIEW_SETTINGS_CONTROLS;
  // The page's own section markup (InboxReviewControls' `Section`), whose ids are code review's sections only.
  return (
    <section className="ib-sgroup" aria-labelledby="ib-rs-pull-requests" data-rs-section="pull-requests">
      <h2 id="ib-rs-pull-requests">Pull requests</h2>
      <div className="ib-card">
        <Switch
          checked={on}
          onChange={(next) => void choose(next, saved)}
          label="Repos you forked: only mine"
          description="Pull requests you opened or review, in a repository you forked. Your forks and other repositories show everything."
        />
      </div>
    </section>
  );
}
