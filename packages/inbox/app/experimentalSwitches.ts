/**
 * App: the experimental switches every piece of the window reads from a store rather than from the settings it is
 * handed (Swarm, swarm/swarmOn.ts; Work and decisions, threadPane/threadPaneOn.ts), adopted from each settings read.
 * Work and decisions' one-time offer (threadPane/useWorkDecisionsIntro.tsx) comes to App through this module too.
 */
import type { SettingsModel } from '../api';
import { useSwarmOn } from '../swarm/swarmOn';
import { useThreadPaneOn } from '../threadPane/threadPaneOn';
import { useSuperOn, useSuperOnFromSettings } from '../super/superOn';
import { useQuietOpen } from '../super/quietList';
import { useAssistantSwitchFromSettings } from '../assistant/assistantStore';
import { useViewsOnFromSettings } from '../views/viewsOn';

export { useWorkDecisionsIntro } from '../threadPane/useWorkDecisionsIntro';
/** Super threads' dialog (super/SuperDialog.tsx): App mounts it once; it draws nothing while the switch is off. */
export { SuperDialogHost } from '../super/SuperDialogHost';
/** Whether the Inbox page is a first run: rows in super threads' hidden project count (App.tsx's imports are at its size ceiling). */
export { isFirstRun } from './firstRun';

/** A super thread's quiet entry open in the pane (super/QuietPane.tsx): App draws it where a thread would be. */
export { QuietPane } from '../super/QuietPane';

/** `quietOpen`: a quiet entry is open (only while Super threads are on): the list narrows and the pane shows it. */
export function useExperimentalSwitches(settings: Pick<SettingsModel, 'experimental' | 'via'> | null): { quietOpen: boolean } {
  useSwarmOn(settings);
  useThreadPaneOn(settings);
  useSuperOnFromSettings(settings);
  useAssistantSwitchFromSettings(settings);
  useViewsOnFromSettings(settings);
  const open = useQuietOpen();
  return { quietOpen: useSuperOn() && open !== null };
}
