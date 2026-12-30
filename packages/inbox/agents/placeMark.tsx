import { createContext, useContext, useSyncExternalStore, type ReactNode } from 'react';
import { BoatPlaceMark, ConductorPlaceMark } from '@plannotator/ui/components/inbox-thread/placeMarks';
import { PlaceBadge } from '@plannotator/ui/components/inbox-thread/PlaceBadge';
import { inboxAgentsNow, onInboxAgentsSet } from '../agentsList';
import { agentPlaces, placeLabel, type AgentPlace, type AgentPlaces } from './places';
export * from './places';

export const ListPlaces = createContext<AgentPlaces | null>(null);
const currentPlaces = () => agentPlaces(inboxAgentsNow());
const quiet = () => () => {};

/** A list shares one quiet subscription. Elsewhere only a change to this icon redraws it. */
export function ListPlacesScope({ children }: { children: ReactNode }) {
  return <ListPlaces.Provider value={useAgentPlaces()}>{children}</ListPlaces.Provider>;
}

export function useAgentPlaces() {
  return useSyncExternalStore(onInboxAgentsSet, currentPlaces, currentPlaces);
}

export function useAgentPlace(id: string | null | undefined) {
  const list = useContext(ListPlaces);
  const read = () => id ? (list ?? currentPlaces()).get(id) : undefined;
  return useSyncExternalStore(list || !id ? quiet : onInboxAgentsSet, read, read);
}

export function AgentPlaceBadge({ place, children }: { place?: AgentPlace | null; children?: ReactNode }) {
  if (!place) return children ?? null;
  const Mark = place === 'boat' ? BoatPlaceMark : ConductorPlaceMark;
  return <PlaceBadge place={<Mark />} label={placeLabel(place)}>{children}</PlaceBadge>;
}
