/**
 * Where a new session starts (approval "new-message-launcher-v3": "Places (Orca, T3 Code, Rex): real logo only,
 * tooltip Starts in <place>"). When "Start new agents in" sends this agent to a place on that computer (the launch
 * block's `starts_in`), that place's logo shows, with "Starts in <place>" as its tooltip and its accessible name: after
 * the project on New message's To line (FolderChip.tsx), and at the end of the who panel's new-session row. Orca, T3
 * Code and Rex have nothing to choose, so the mark is no button. No place, or one this window has no logo for: nothing
 * at all (never an empty box).
 *
 * A phone has no hover: a press on the logo shows the same words beside it for a moment.
 */
import { useEffect, useState, type ReactNode } from 'react';
import type { InboxLaunchPlace } from '@plannotator/core/inbox-launch-choice';
import { OrcaIcon, T3Icon } from '@plannotator/ui/components/icons/AgentIcons';
import { AppIcon } from '@plannotator/ui/components/icons/AppIcon';
import { Tip } from '../components/Tip';

const PLACES: Record<InboxLaunchPlace, { name: string; logo: () => ReactNode }> = {
  orca: { name: 'Orca', logo: () => <OrcaIcon className="ib-cp-plogo" /> },
  t3: { name: 'T3 Code', logo: () => <T3Icon className="ib-cp-plogo" /> },
  rex: { name: 'Rex', logo: () => <AppIcon id="rex" className="ib-cp-plogo" /> },
};

/** A place this window draws (its name and logo); null for none, or a place a newer Inbox names that this one doesn't know. */
export const knownPlace = (place: string | null | undefined) => (place && Object.hasOwn(PLACES, place) ? PLACES[place as InboxLaunchPlace] : null);

/** How long a press on a phone keeps the words up. */
const PRESS_SAYS_MS = 2400;

export function PlaceMark({ place, phone }: { place: string | null | undefined; phone: boolean }) {
  const [pressed, setPressed] = useState(false);
  useEffect(() => {
    if (!pressed) return;
    const timer = setTimeout(() => setPressed(false), PRESS_SAYS_MS);
    return () => clearTimeout(timer);
  }, [pressed]);
  const known = knownPlace(place);
  if (!known) return null;
  const said = `Starts in ${known.name}`;
  const mark = (
    <span className="ib-cp-place" role="img" aria-label={said} data-compose-place={place!} onClick={phone ? () => setPressed(true) : undefined}>
      {known.logo()}
      {/* A phone's press: the tooltip's words, inside the dialog (a tooltip of the window's would be under it). */}
      {phone && pressed && (
        <span className="ib-cp-placetip" role="tooltip" data-compose-place-tip="">
          {said}
        </span>
      )}
    </span>
  );
  return phone ? mark : <Tip content={said} side="bottom">{mark}</Tip>;
}
