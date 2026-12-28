import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { InboxDraftStartPlace, InboxStartPlace } from '@plannotator/core/inbox-types';
import { ClaudeIcon, OrcaIcon, T3Icon } from '@plannotator/ui/components/icons/AgentIcons';
import { AppIcon } from '@plannotator/ui/components/icons/AppIcon';
import { BoatPlaceMark } from '@plannotator/ui/components/inbox-thread/placeMarks';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { Icon } from '../icons';
import { inboxOwnStartName, isInboxStartInOwn } from '@plannotator/core/inbox-types';
import { LetterMark } from '../letterMarks';
import { startInButtonName, startInName, startInNothing, startInRuntime, type StartInRow } from './startIn';
import { CLAUDE_CLOUD, type ClaudeCloudPairing, type ComposeStartIn } from './claudeCloud';
import type { StartPlacesRead } from './startPlaces';
import { PlaceFirstLevel, PlaceList, PlaceRow } from './StartsInPlaces';

/** What the menu's right column needs of the runtime's own places (useStartsIn.tsx). */
export interface StartsInPlaces {
  picked: InboxDraftStartPlace | null;
  canChoose: boolean;
  /** The list, once "Choose …" opened it (null: the first level). */
  read: StartPlacesRead | null;
  choose: () => void;
  back: () => void;
  pick: (pick: { place: InboxStartPlace; name: string } | null) => void;
}

/**
 * A runtime's own logo (Orca's, Rex's, T3 Code's, boat's); a start command from config.json has a letter tile of its name; the
 * background has none: its name alone, its slot empty.
 */
export function StartInLogo({ id }: { id: ComposeStartIn }) {
  if (isInboxStartInOwn(id)) return <LetterMark name={inboxOwnStartName(id)} seed={inboxOwnStartName(id)} size={16} solid className="ib-cp-sinlogo" />;
  if (id === 't3') return <T3Icon className="ib-cp-sinlogo" />;
  if (id === 'orca') return <OrcaIcon className="ib-cp-sinlogo" />;
  if (id === 'rex') return <AppIcon id="rex" className="ib-cp-sinlogo" />;
  if (id === CLAUDE_CLOUD) return <ClaudeIcon className="ib-cp-sinlogo" />;
  // boat's own mark, as on an agent that runs there.
  if (id === 'boat') return <span className="ib-cp-sinlogo ib-cp-sinboat"><BoatPlaceMark /></span>;
  return null;
}

/** Beside Send: "Starts in <runtime>" ("Starts in the background", quiet), and the place picked in it, opening the menu. */
export function StartsInButton({ id, place, open, className, onToggle }: { id: ComposeStartIn; place?: string | null; open: boolean; className: string; onToggle: () => void }) {
  return (
    <button type="button" className={`${className} ib-cp-sinbtn`} aria-haspopup="menu" aria-expanded={open} aria-label={startInButtonName(id, place)} data-compose-starts-in={id} onClick={onToggle}>
      {id === 'inbox' ? (
        <span className="ib-cp-sinq">Starts in the background</span>
      ) : (
        <>
          {/* The spaces keep the words whole when read or copied; a flex row draws none of them. */}
          <span className="ib-cp-sinq">Starts in</span> <StartInLogo id={id} />
          <span className="ib-cp-sinn">
            {startInName(id)}
            {place && <> · {place}</>}
          </span>
        </>
      )}
      <Icon name="chevD" size={13} />
    </button>
  );
}

/** A running session's place, said where the button would be, only when the Inbox knows it (Rex's place line). */
export function RunsInWords({ line }: { line: string }) {
  return (
    <span className="ib-cp-runsin" data-compose-runs-in="">
      <bdi>Runs in {line}</bdi>
    </span>
  );
}

/**
 * The menu: "Runs in" (the runtimes that can start this agent on that computer) and, beside it, the chosen runtime's
 * place. Its keys follow the model menu's: the checked row has focus as it opens, Escape closes it and gives focus back
 * to its button; arrows move between the rows. A Cmd/Ctrl+Enter in it never sends.
 */
export function StartsInMenu({
  rows,
  chosen,
  place,
  places,
  cloud,
  machineName,
  phone,
  onPick,
  onClose,
}: {
  rows: StartInRow[];
  chosen: ComposeStartIn;
  place: { cap: string; name: string; sub: string } | null;
  /** The runtime's own places (StartsInPlaces.tsx): the pick, whether its list is offered, and the list once opened (`read`). */
  places: StartsInPlaces;
  /** Claude cloud is chosen: its pairings, and the one this message starts through. */
  cloud: { pairings: readonly ClaudeCloudPairing[]; pairing: ClaudeCloudPairing; onPick: (session: string) => void; onSetUpAgain: () => void } | null;
  machineName: string | null;
  phone: boolean;
  onPick: (id: ComposeStartIn) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  // No room under the dialog (a short window): it opens over the foot instead.
  const [up, setUp] = useState(false);
  useLayoutEffect(() => {
    const box = ref.current?.getBoundingClientRect();
    if (!phone && box && box.bottom > window.innerHeight - 8) setUp(true);
  }, [phone]);
  const back = () => {
    const button = ref.current?.ownerDocument.querySelector<HTMLButtonElement>('.ib-cp-sinbtn');
    onClose();
    button?.focus();
  };
  useEffect(() => {
    ref.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    const onDown = (event: PointerEvent) => {
      const target = event.target as Element | null;
      if (target && !ref.current?.contains(target) && !target.closest('.ib-cp-sinbtn')) onClose();
    };
    document.addEventListener('pointerdown', onDown, true);
    return () => document.removeEventListener('pointerdown', onDown, true);
  }, [onClose]);
  const onKey = (event: ReactKeyboardEvent) => {
    if (isImeCompositionKey(event)) return;
    if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
      // The dialog sends on Cmd/Ctrl+Enter unless a key was taken: here it is, and nothing happens.
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      // The list of places goes back to the first level; there, Escape closes the menu.
      if (places.read) places.back();
      else back();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    if ((event.target as HTMLElement | null)?.tagName === 'INPUT') return;
    event.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  // Back from the list of places: focus on its "Choose …" row, where it was opened from.
  const listOpen = !!places.read;
  const wasOpen = useRef(listOpen);
  useEffect(() => {
    if (wasOpen.current && !listOpen) ref.current?.querySelector<HTMLButtonElement>('[data-compose-starts-in-choose]')?.focus();
    wasOpen.current = listOpen;
  }, [listOpen]);
  const runtime = startInRuntime(chosen);
  // A phone shows one level at a time: the list of places is its own sheet, with Back to the first.
  const phoneList = phone && listOpen;
  return (
    // A menu owns only menu items: with the list of places open (a field and a listbox), the whole is a group, and the
    // Runs in column beside it is its own menu.
    <div className="ib-cp-picker ib-cp-lch ib-cp-sin" ref={ref} role={listOpen ? 'group' : 'menu'} aria-label="Starts in" data-compose-starts-in-menu="" data-phone={phone ? '' : undefined} data-up={up ? '' : undefined} data-level={listOpen ? 'places' : undefined} onKeyDown={onKey}>
      {phone && (
        <div className="ib-cp-pickhead">
          <button type="button" className="ib-cp-back" onClick={phoneList ? places.back : back}>
            <Icon name="chevL" size={16} />
            Back
          </button>
          <span>{phoneList ? (place?.cap ?? 'Starts in') : 'Starts in'}</span>
        </div>
      )}
      <div className="ib-cp-lchcols">
        {!phoneList && (
        <div className="ib-cp-list ib-cp-lchcol ib-cp-sincol" role={listOpen ? 'menu' : 'group'} aria-label="Runs in" data-compose-starts-in-runs="">
          <div className="ib-cp-cap">Runs in</div>
          {rows.map((row) => (
            <button
              key={row.id}
              type="button"
              role="menuitemradio"
              aria-checked={row.id === chosen}
              aria-disabled={row.off || undefined}
              className="ib-cp-opt ib-cp-lchopt ib-cp-sinopt"
              data-compose-starts-in-value={row.id}
              onClick={() => !row.off && onPick(row.id)}
            >
              <span className="ib-cp-sinmark" aria-hidden="true">
                <StartInLogo id={row.id} />
              </span>
              <span className="ib-cp-op ib-cp-lchname">
                <span>{row.name}</span>
                {row.note && <> <span className="ib-cp-lchprov">{row.note}</span></>}
              </span>
              <span className="ib-cp-check" aria-hidden="true">
                {row.id === chosen && <Icon name="check" size={15} />}
              </span>
            </button>
          ))}
        </div>
        )}
        <div className="ib-cp-list ib-cp-lchcol ib-cp-sincol" role="group" aria-label={place?.cap ?? 'Place'} data-compose-starts-in-place="">
          {!phoneList && <div className="ib-cp-cap">{place?.cap ?? 'Place'}</div>}
          {place && runtime ? (
            places.read ? (
              <PlaceList id={runtime} place={place} read={places.read} picked={places.picked} phone={phone} onPick={(pick) => (places.pick(pick), back())} onBack={places.back} />
            ) : (
              // The default place (ticked with no pick), the pick, and "Choose …" for the runtime's own list.
              <PlaceFirstLevel id={runtime} place={place} picked={places.picked} canChoose={places.canChoose} onDefault={() => (places.pick(null), back())} onKeep={back} onChoose={places.choose} />
            )
          ) : (
            <>
              {cloud && cloud.pairings.length > 1 && cloud.pairings.map((p) => <PlaceRow key={p.session} name={p.name} on={p === cloud.pairing} onPick={() => (cloud.onPick(p.session), back())} data={{ 'data-claude-cloud-pairing': p.session }} />)}
              <div className="ib-cp-opt ib-cp-fnotice" role="menuitem" aria-disabled="true">
                <Icon name="info" size={15} />
                <span className="ib-cp-op">{startInNothing(chosen, machineName)}</span>
              </div>
              {cloud && !cloud.pairing.connected && !phone && (
                <button type="button" role="menuitem" className="ib-cp-opt ib-cp-lchopt ib-cp-sinopt" onClick={cloud.onSetUpAgain} data-claude-cloud-again="">
                  <span className="ib-cp-op">
                    <span className="ib-cp-lchprov">No session has reached you yet.</span> Set it up again
                  </span>
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
