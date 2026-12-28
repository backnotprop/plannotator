import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { InboxDraft, InboxDraftStartPlace, InboxStartInPlace, InboxStartPlaces } from '@plannotator/core/inbox-types';
import { isInboxStartInOwn } from '@plannotator/core/inbox-types';
import { get } from '../api';
import { inboxUrl } from '../inboxUrl';
import { CLAUDE_CLOUD, cloudFor, cloudPairing, startInBlockFor, type ClaudeCloudPairing, type ComposeStartIn, type StartInBlock } from './claudeCloud';
import { ClaudeCloudSetup } from './ClaudeCloudSetup';
import { startInDefault, startInOffered, startInPlace, startInRows, startInRuntime, startInUsable } from './startIn';
import { startInKeptKey, startPlaceFor, startPlaceName, type StartPlacesRead } from './startPlaces';
import { RunsInWords, StartsInButton, StartsInMenu } from './StartsIn';

/** `GET /api/inbox/launch/places` on the computer To's project is on; any failure reads as could not be read. */
async function readStartPlaces(id: InboxStartInPlace, projectId: string, machine: string | null, signal: AbortSignal): Promise<InboxStartPlaces> {
  try {
    return await get<InboxStartPlaces>(inboxUrl('/launch/places', new URLSearchParams({ start_in: id, project: projectId }).toString(), machine), signal);
  } catch {
    return { start_in: id, places: [], unavailable: true };
  }
}

/**
 * New message's "Starts in" (startIn.ts, startPlaces.ts). `start`: the new session To names (its agent, the computer's
 * launch block's `start_in`, that computer's name when it is a linked one, the project and that computer's home, the
 * computer's id, and whether the project can list places: a project's folder, not a scratch or new one), null for a
 * running session or none. `draft`: the draft's own picks. A pick holds while the agent and computer in To can use
 * it; once they can't, it is dropped and the computer's setting stands again, with nothing asked. `running`: To names
 * a running session; the pick is dropped then too (a new session picked after it starts at the setting). A place
 * picked in the runtime holds for that runtime and project only. Claude cloud chosen where nothing is paired opens its
 * setup sheet; it is picked once that is done.
 */
export function useStartsIn(
  start: { agent: string; block: StartInBlock | undefined; machineName: string | null; project: { id: string; name: string; root: string }; home: string | null; machine?: string | null; listable?: boolean } | null,
  draft: (Pick<InboxDraft, 'start_place'> & Partial<Pick<InboxDraft, 'project'>> & { start_in?: ComposeStartIn; pairing?: string }) | null | undefined,
  phone: boolean,
  running = false,
) {
  const [picked, setPicked] = useState<ComposeStartIn | null>(draft?.start_in ?? null);
  const [pairingPick, setPairingPick] = useState<string | null>(draft?.pairing ?? null);
  /** Setup just done, on the computer it was done for, and the sheet while it is open. */
  const [made, setMade] = useState<{ machine: string | null; pairing: ClaudeCloudPairing } | null>(null);
  const [setup, setSetup] = useState<{ machine: string | null; machineName: string | null; again: boolean } | null>(null);
  const [place, setPlace] = useState<InboxDraftStartPlace | null>(draft?.start_place ?? null);
  const [open, setOpen] = useState(false);
  /** The runtime's list, once "Choose …" opened it: null at the first level. */
  const [read, setRead] = useState<StartPlacesRead | null>(null);
  const asking = useRef<AbortController | null>(null);
  // A start command runs for a project: a scratch, new or cloned folder's To offers none (`listable` false).
  const ownless = start?.listable === false;
  const machine = start?.machine ?? null;
  const madeHere = made && made.machine === machine ? made.pairing : null;
  const block = useMemo(
    () => startInBlockFor(ownless && start?.block?.own ? { ...start.block, own: undefined } : start?.block, { listable: !ownless, phone, made: madeHere }),
    [start?.block, ownless, phone, madeHere],
  );
  const offered = !!start && startInOffered(block, start.agent);
  const usable = !!start && !!picked && startInUsable(block, start.agent, picked);
  // The agent or computer changed to one that can't use the pick (its block read), or To is a running session now:
  // the setting stands again.
  useEffect(() => {
    if (picked && ((!start && running) || (block && !startInUsable(block, start!.agent, picked)))) setPicked(null);
  }, [start?.agent, block, picked, running, !start]);
  const chosen: ComposeStartIn = start && usable ? picked! : start ? startInDefault(block, start.agent) : 'inbox';
  // A place is that runtime's, in that project on that computer: To moved anywhere else, by any path (a running
  // session between included), or another runtime chosen, it is dropped. A draft's place holds only for the draft's
  // own project (its id is that computer's own): To naming another first drops it.
  const where = start ? `${start.machine ?? ''}\u0000${start.project.id}` : null;
  const placedFor = useRef<string | null>(null);
  const draftProject = useRef<string | null>(draft?.start_place ? (draft.project?.id ?? '') : null);
  useEffect(() => {
    if (!place) placedFor.current = draftProject.current = null;
    else if (placedFor.current !== null) {
      if (placedFor.current !== where) setPlace(null);
    } else if (where !== null || draftProject.current === null) {
      if (draftProject.current !== null && start?.project.id !== draftProject.current) setPlace(null);
      else placedFor.current = where;
      draftProject.current = null;
    }
  }, [where, place]);
  useEffect(() => {
    if (place && start?.block && !startPlaceFor(place, chosen)) setPlace(null);
  }, [place, chosen, !!start?.block]);
  const cloud = start && chosen === CLAUDE_CLOUD ? cloudFor(block, start.agent) : null;
  const pairing = cloudPairing(cloud, pairingPick);
  const runtime = startInRuntime(chosen);
  // A computer whose Inbox lists no places (an older one) takes no place either: the button shows its default then.
  const takesPlace = !!start && start.listable !== false && start.block?.lists === true;
  const placed = offered && takesPlace && startPlaceFor(place, chosen) ? place : null;
  const canChoose = takesPlace && !!runtime;
  const stopReading = () => {
    asking.current?.abort();
    asking.current = null;
    setRead(null);
  };
  const close = useCallback(() => {
    asking.current?.abort();
    asking.current = null;
    setRead(null);
    setOpen(false);
  }, []);
  useEffect(() => () => asking.current?.abort(), []);
  const openSetup = (machineName: string | null, again = false) => {
    close();
    setSetup({ machine, machineName, again });
  };
  /** "Choose …": the runtime's places, asked of that computer now (never before). */
  const choose = () => {
    if (!start || !runtime) return;
    asking.current?.abort();
    const ask = new AbortController();
    asking.current = ask;
    setRead('reading');
    void readStartPlaces(runtime, start.project.id, start.machine ?? null, ask.signal).then((answer) => {
      if (!ask.signal.aborted) setRead(answer);
    });
  };
  return {
    /**
     * Whether Trust and start can apply: never to the person's own start command (config.json `inboxStarts`), which
     * starts no agent of this computer's in a folder here, so trusts none, nor to boat (its agent works in its machine's copy).
     */
    trusts: !(offered && (isInboxStartInOwn(chosen) || chosen === 'boat')),
    open: offered && open,
    close,
    /** The computer's own model and effort choice applies: never to Claude cloud, which takes none. */
    takesModel: chosen !== CLAUDE_CLOUD,
    /** The draft's "Starts in", as one key (a changed one makes the draft dirty). */
    kept: startInKeptKey(picked, placed, picked === CLAUDE_CLOUD ? pairingPick : null),
    /** What the draft keeps: the runtime picked, and the place picked in it (with its runtime). */
    draft: { ...(picked || placed ? { start_in: placed ? chosen : picked! } : {}), ...(placed ? { start_place: placed } : {}), ...(picked === CLAUDE_CLOUD && pairingPick ? { pairing: pairingPick } : {}) } as Pick<InboxDraft, 'start_in' | 'start_place'>,
    /** `to.launch.start_in` and `to.launch.place`: only a pick; none, and the computer's setting decides as before. */
    send: offered && (usable || placed) ? { start_in: chosen, ...(placed ? { place: placed.place } : {}), ...(pairing ? { pairing: pairing.session } : {}) } : {},
    button: (className: string) => (offered ? <StartsInButton id={chosen} place={placed?.name ?? null} open={open} className={className} onToggle={() => (open ? close() : setOpen(true))} /> : null),
    menu: () =>
      setup ? (
        <ClaudeCloudSetup
          {...setup}
          onClose={() => setSetup(null)}
          onDone={(done) => {
            setMade({ machine: setup.machine, pairing: done });
            setPairingPick(done.session);
            setPicked(CLAUDE_CLOUD);
            setSetup(null);
          }}
        />
      ) : offered && open && start && block ? (
        <StartsInMenu
          rows={startInRows(block, start.agent, start.machineName)}
          chosen={chosen}
          place={startInPlace(chosen, start.project, start.home)}
          places={{
            picked: placed,
            canChoose,
            read,
            choose,
            back: stopReading,
            pick: (pick) => setPlace(pick && runtime ? { place: pick.place, name: startPlaceName(pick.place, pick.name) } : null),
          }}
          cloud={cloud && pairing ? { pairings: cloud.pairings, pairing, onPick: setPairingPick, onSetUpAgain: () => openSetup(start.machineName, true) } : null}
          machineName={start.machineName}
          phone={phone}
          onPick={(id) => {
            stopReading();
            if (id === CLAUDE_CLOUD && !cloudFor(block, start.agent)?.pairings.length) return openSetup(start.machineName);
            setPicked(id);
            // Another runtime: the place picked in this one goes.
            if (place && !startPlaceFor(place, id)) setPlace(null);
          }}
          onClose={close}
        />
      ) : null,
    /**
     * A Send refused: a place that runtime no longer has goes back to the default (the server's sentence stays shown).
     * One it couldn't list in time (`place_unread`) stays picked: the next Send asks again.
     */
    refused: (code: string | undefined) => {
      if (code === 'place_unavailable') setPlace(null);
    },
    /** A running session in To: where it runs, only when the Inbox knows (Rex's place line); nothing otherwise. */
    runsIn: (line: string | null | undefined) => (!start && line ? <RunsInWords line={line} /> : null),
  };
}
