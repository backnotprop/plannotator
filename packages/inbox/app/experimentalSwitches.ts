/**
 * App: the experimental switches every piece of the window reads from a store rather than from the settings it is
 * handed (Swarm, swarm/swarmOn.ts; Work and decisions, threadPane/threadPaneOn.ts), adopted from each settings read.
 * Work and decisions' one-time offer (threadPane/useWorkDecisionsIntro.tsx) comes to App through this module too.
 */
import type { SettingsModel } from '../api';
import { useSwarmOn } from '../swarm/swarmOn';
import { useThreadPaneOn } from '../threadPane/threadPaneOn';

export { useWorkDecisionsIntro } from '../threadPane/useWorkDecisionsIntro';

export function useExperimentalSwitches(settings: Pick<SettingsModel, 'experimental'> | null): void {
  useSwarmOn(settings);
  useThreadPaneOn(settings);
}
