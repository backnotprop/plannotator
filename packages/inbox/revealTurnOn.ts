/**
 * A reveal's "Turn it on" (the owner, 2026-11-04: reveals are opt-in), apart from App so a test drives it with a save
 * that fails. The dialog closes and the switch shows on at once; the save is Settings' own, so the page follows and
 * agents from their next session. Not saved: the switch goes back to off first (the offer only opens while the feature
 * is off, so off is the value before the click; the settings re-read may fail the same way), then a toast says so.
 * The dialog never comes back; Settings is the way on from here.
 */
import type { InboxToastModel } from './components/Toast';

export type RevealFeature = 'board' | 'code_review' | 'scheduled_threads' | 'thread_pane';

/** The part of the settings a reveal reads and writes: a top-level switch, or Work and decisions' experimental one. */
type FeatureSettings = { [K in Exclude<RevealFeature, 'thread_pane'>]?: { on: boolean } } & { experimental?: { thread_pane?: { on: boolean; env?: unknown } } };

export interface RevealTurnOnDeps<S extends FeatureSettings> {
  /** The switch's save (`POST /api/inbox/settings`), answering the switch as saved. */
  save: () => Promise<{ on: boolean }>;
  setSettings: (update: (current: S | null) => S | null) => void;
  showToast: (toast: Omit<InboxToastModel, 'id'>, ms: number) => void;
  dismissToast: () => void;
  /** Read the settings again (a failure leaves them as they are). */
  refreshSettings: () => unknown;
  /** Settings → Capabilities. */
  openSettings: () => void;
}

/** The toast's lead when the save fails. */
const REVEAL_FEATURE_NAMES: Record<RevealFeature, string> = {
  board: 'The Board isn’t on',
  code_review: 'Code review isn’t on',
  scheduled_threads: 'Routines aren’t on',
  thread_pane: 'Work and decisions isn’t on',
};

/** How long the "isn't on" toast stays. */
export const REVEAL_TURN_ON_FAILED_MS = 8000;

export function turnOnFromReveal<S extends FeatureSettings>(feature: RevealFeature, close: () => void, deps: RevealTurnOnDeps<S>): Promise<void> {
  close();
  // Work and decisions' switch is an experimental one (`experimental.thread_pane`, keeping its `env`); the others are top-level.
  const put = (value: { on: boolean }) =>
    deps.setSettings((current) => {
      if (!current) return current;
      if (feature !== 'thread_pane') return { ...current, [feature]: value };
      const experimental = current.experimental;
      return { ...current, experimental: { ...experimental, thread_pane: { ...experimental?.thread_pane, on: value.on } } } as S;
    });
  put({ on: true });
  return deps.save().then(
    (saved) => put(saved),
    () => {
      put({ on: false });
      void deps.refreshSettings();
      deps.showToast(
        {
          icon: 'warn',
          lead: REVEAL_FEATURE_NAMES[feature],
          detail: 'The setting wasn’t saved. You can turn it on in Settings.',
          action: {
            label: 'Open Settings',
            onPress: () => {
              deps.dismissToast();
              deps.openSettings();
            },
          },
        },
        REVEAL_TURN_ON_FAILED_MS,
      );
    },
  );
}
