import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { InboxStartIn } from '@plannotator/core/inbox-types';
import { OrcaIcon, T3Icon } from '@plannotator/ui/components/icons/AgentIcons';
import { AppIcon } from '@plannotator/ui/components/icons/AppIcon';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { Icon } from '../icons';
import { START_IN_NAMES, START_IN_NOTHING, startInButtonName, type StartInRow } from './startIn';

/** A runtime's own logo (Orca's, Rex's, T3 Code's); the background has none: its name alone, its slot empty. */
function StartInLogo({ id }: { id: InboxStartIn }) {
  if (id === 't3') return <T3Icon className="ib-cp-sinlogo" />;
  if (id === 'orca') return <OrcaIcon className="ib-cp-sinlogo" />;
  if (id === 'rex') return <AppIcon id="rex" className="ib-cp-sinlogo" />;
  return null;
}

/** Beside Send: "Starts in <runtime>" ("Starts in the background", quiet), opening the menu. */
export function StartsInButton({ id, open, className, onToggle }: { id: InboxStartIn; open: boolean; className: string; onToggle: () => void }) {
  return (
    <button type="button" className={`${className} ib-cp-sinbtn`} aria-haspopup="menu" aria-expanded={open} aria-label={startInButtonName(id)} data-compose-starts-in={id} onClick={onToggle}>
      {id === 'inbox' ? (
        <span className="ib-cp-sinq">Starts in the background</span>
      ) : (
        <>
          {/* The spaces keep the words whole when read or copied; a flex row draws none of them. */}
          <span className="ib-cp-sinq">Starts in</span> <StartInLogo id={id} />
          <span className="ib-cp-sinn">{START_IN_NAMES[id]}</span>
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
  phone,
  onPick,
  onClose,
}: {
  rows: StartInRow[];
  chosen: InboxStartIn;
  place: { cap: string; name: string; sub: string } | null;
  phone: boolean;
  onPick: (id: InboxStartIn) => void;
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
      back();
      return;
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    event.preventDefault();
    const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('button[role^="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    items[(at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  return (
    <div className="ib-cp-picker ib-cp-lch ib-cp-sin" ref={ref} role="menu" aria-label="Starts in" data-compose-starts-in-menu="" data-phone={phone ? '' : undefined} data-up={up ? '' : undefined} onKeyDown={onKey}>
      {phone && (
        <div className="ib-cp-pickhead">
          <button type="button" className="ib-cp-back" onClick={back}>
            <Icon name="chevL" size={16} />
            Back
          </button>
          <span>Starts in</span>
        </div>
      )}
      <div className="ib-cp-lchcols">
        <div className="ib-cp-list ib-cp-lchcol ib-cp-sincol" role="group" aria-label="Runs in" data-compose-starts-in-runs="">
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
        <div className="ib-cp-list ib-cp-lchcol ib-cp-sincol" role="group" aria-label={place?.cap ?? 'Place'} data-compose-starts-in-place="">
          <div className="ib-cp-cap">{place?.cap ?? 'Place'}</div>
          {place ? (
            // The one place it starts in today: shown as chosen (nothing else to pick); pressing it closes the menu.
            <button type="button" role="menuitem" className="ib-cp-opt ib-cp-lchopt ib-cp-sinopt" onClick={back}>
              <span className="ib-cp-op ib-cp-lchname">
                <span>{place.name}</span> <span className="ib-cp-lchprov">{place.sub}</span>
              </span>
              <span className="ib-cp-check" aria-hidden="true">
                <Icon name="check" size={15} />
              </span>
            </button>
          ) : (
            <div className="ib-cp-opt ib-cp-fnotice" role="menuitem" aria-disabled="true">
              <Icon name="info" size={15} />
              <span className="ib-cp-op">{START_IN_NOTHING}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
