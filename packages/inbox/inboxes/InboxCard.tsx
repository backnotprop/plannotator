/**
 * The Inboxes: each with its mark, name and what waits in it, then New Inbox and Edit Inboxes…, both in place. One body
 * for the header's card, the list title's and a phone's sheet.
 */
import { useLayoutEffect, useRef, useState, useEffect, type KeyboardEvent, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { focusAfterSwap } from '@plannotator/ui/components/inbox-thread/SnoozeMenu';
import { isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { Icon } from '../icons';
import { LetterMark, projectLetters } from '../letterMarks';
import { INBOX_COLOURS, INBOX_FIRST_ID, INBOX_FIRST_NAME, INBOX_NAME_MAX, type InboxColour, type InboxDef } from '../../shared/inbox/inbox-set';
import { changeInbox, createInbox } from '../data/actions/inboxes';
import { givenName } from './current';
import { keepFocus } from './focus';
import { failedInbox, goInbox, saidDeleted, useInboxCounts, useInboxes } from './useInboxes';

/** An Inbox's mark: the letter mark a project has in the rows, in the Inbox's colour. */
export function InboxMark({ name, colour, size = 24 }: { name: string; colour: InboxColour; size?: 16 | 24 }) {
  return <LetterMark name={name} seed="" hue={INBOX_COLOURS.indexOf(colour)} size={size} letters={projectLetters(name)} className="ib-ibx-mark" />;
}
function Colours({ value, onPick }: { value: InboxColour; onPick: (colour: InboxColour) => void }) {
  return (
    <div className="ib-ibx-hues" role="radiogroup" aria-label="Color">
      {INBOX_COLOURS.map((colour, hue) => (
        <button key={colour} type="button" role="radio" aria-checked={colour === value} aria-label={colour[0]!.toUpperCase() + colour.slice(1)} className="ib-ibx-hue ib-lm" data-hue={hue} onClick={() => onPick(colour)}>
          {colour === value && <Icon name="check" size={12} />}
        </button>
      ))}
    </div>
  );
}

function NameField({ inbox, onName, onEnter, autoFocus, label }: { inbox: Pick<InboxDef, 'name' | 'colour'>; onName: (name: string) => void; onEnter: () => void; autoFocus?: boolean; label: string }) {
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => (autoFocus ? focusAfterSwap(() => field.current) : undefined), [autoFocus]);
  return (
    <label className="ib-ibx-field">
      <InboxMark name={inbox.name} colour={inbox.colour} />
      <input
        ref={field}
        value={inbox.name}
        placeholder="Name"
        aria-label={label}
        maxLength={INBOX_NAME_MAX}
        data-ibx-nav=""
        onChange={(event) => onName(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || isImeCompositionKey(event)) return;
          event.preventDefault();
          onEnter();
        }}
      />
    </label>
  );
}

function NewInbox({ onMade }: { onMade: () => void }) {
  const used = useInboxes()?.list.map((inbox) => inbox.colour) ?? [];
  const [name, setName] = useState('');
  const [colour, setColour] = useState<InboxColour>(() => INBOX_COLOURS.find((one) => !used.includes(one)) ?? INBOX_COLOURS[used.length % INBOX_COLOURS.length]!);
  const making = useRef(false);
  const make = () => {
    if (!name.trim() || making.current) return;
    making.current = true;
    createInbox(name.trim(), colour)
      .then(() => {
        onMade();
        keepFocus(undefined, false);
      }, failedInbox)
      .finally(() => (making.current = false));
  };
  return (
    <div className="ib-ibx-new" data-ibx-new="">
      <NameField inbox={{ name, colour }} onName={setName} onEnter={make} autoFocus label="New Inbox name" />
      <div className="ib-ibx-foot">
        <Colours value={colour} onPick={setColour} />
        <button type="button" className="ib-btn ib-pri ib-sm" disabled={!name.trim()} onClick={make}>
          Create
        </button>
      </div>
    </div>
  );
}

/** One Inbox while editing. Its colours and Delete show while it has focus. `only`: there is no other, so an empty name is the one it came with. */
function EditInbox({ inbox, open, onOpen, autoFocus, onDelete, only }: { inbox: InboxDef; open: boolean; onOpen?: () => void; autoFocus: boolean; onDelete?: () => void; only?: { onDone: () => void } }) {
  const kept = only ? (givenName(inbox) ?? '') : inbox.name;
  // Null until typed in: leaving the card never writes an old name over one given meanwhile elsewhere.
  const [typed, setTyped] = useState<string | null>(null);
  const name = typed ?? kept;
  const save = () => {
    if (typed === null) return;
    const next = typed.trim() || (only ? INBOX_FIRST_NAME : '');
    if (!next || next === inbox.name) return setTyped(null);
    changeInbox(inbox.id, { name: next }).catch((cause: unknown) => (setTyped(null), failedInbox(cause)));
  };
  return (
    <div className="ib-ibx-new" onFocus={onOpen} onBlur={save}>
      <NameField inbox={{ name, colour: inbox.colour }} onName={setTyped} onEnter={() => (save(), only?.onDone())} autoFocus={autoFocus} label={`Name of ${inbox.name}`} />
      {open && (
        <div className="ib-ibx-foot">
          <Colours value={inbox.colour} onPick={(colour) => void changeInbox(inbox.id, { colour }).catch(failedInbox)} />
          {inbox.id !== INBOX_FIRST_ID && (
            <button type="button" className="ib-btn ib-ghost ib-sm" onClick={() => {
              onDelete?.();
              void changeInbox(inbox.id, { deleted: true }).then(() => saidDeleted(inbox), failedInbox);
            }}>
              Delete
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function Waits({ waiting, fresh }: { waiting: number; fresh: number }) {
  if (!waiting && !fresh) return null;
  return (
    <span className="ib-ibx-waits">
      {waiting > 0 && <span data-waiting="">{waiting} waiting on you</span>}
      {waiting > 0 && fresh > 0 && ' · '}
      {fresh > 0 && `${fresh} new`}
    </span>
  );
}

/** The last value it had while open. */
export function useWhileOpen<T>(value: T, open: boolean): T {
  const kept = useRef(value);
  if (open) kept.current = value;
  return kept.current;
}

export type CardMode = 'list' | 'new' | 'edit' | 'only';

/** `sheet`: a phone's, `open` or on its way out with what it held. It closes on Delete, whose Undo it would cover. */
export function InboxCardBody({ mode, setMode, onDone, sheet }: { mode: CardMode; setMode: (mode: CardMode) => void; onDone: () => void; sheet?: { open: boolean } }) {
  const live = useInboxes();
  const inboxes = useWhileOpen(live, sheet?.open ?? true);
  const counts = useInboxCounts();
  const [editing, setEditing] = useState<string | null>(null);
  if (!inboxes) return null;
  const { list, current } = inboxes;
  if (mode === 'only') return <EditInbox inbox={current} open autoFocus only={{ onDone }} />;
  // One Inbox: there is nothing to choose between, so the card is the new one's name and colour.
  if (list.length < 2) return <NewInbox onMade={onDone} />;
  if (mode === 'edit') {
    return (
      <>
        {list.map((inbox, at) => (
          <EditInbox key={inbox.id} inbox={inbox} open={editing === inbox.id} onOpen={() => setEditing(inbox.id)} autoFocus={!sheet && at === 0} onDelete={sheet && onDone} />
        ))}
        <div className="ib-pm-sep" role="separator" />
        <button type="button" className="ib-pmi" data-ibx-nav="" onClick={() => (setMode('list'), keepFocus())}>
          <Icon name="check" size={15} />
          Done
        </button>
      </>
    );
  }
  return (
    <>
      {list.map((inbox) => (
        <button
          key={inbox.id}
          type="button"
          className="ib-pmi ib-ibx-row"
          data-ibx-nav=""
          data-ibx={inbox.id}
          aria-current={inbox.id === current.id ? 'true' : undefined}
          onClick={() => {
            onDone();
            goInbox(inbox.id);
          }}
        >
          <InboxMark name={inbox.name} colour={inbox.colour} />
          <span className="ib-ibx-text">
            <span className="ib-ibx-name" dir="auto">
              {inbox.name}
            </span>
            <Waits {...(counts.get(inbox.id) ?? { waiting: 0, fresh: 0 })} />
          </span>
          {inbox.id === current.id && <Icon name="check" size={15} className="ib-pmi-check" />}
        </button>
      ))}
      <div className="ib-pm-sep" role="separator" />
      {mode === 'new' ? (
        <NewInbox onMade={onDone} />
      ) : (
        <button type="button" className="ib-pmi" data-ibx-nav="" data-ibx-new-open="" onClick={() => setMode('new')}>
          <Icon name="plus" size={15} />
          New Inbox
        </button>
      )}
      <button type="button" className="ib-pmi" data-ibx-nav="" data-ibx-edit-open="" onClick={() => (setMode('edit'), keepFocus())}>
        <Icon name="pen" size={15} />
        Edit Inboxes…
      </button>
    </>
  );
}

// "New Inbox" in the ? menu opens the card that is on screen, at its name field.
const openers = new Set<() => boolean>();
export const requestNewInbox = (): boolean => [...openers].reverse().some((open) => open());
export function useNewInboxOpener(open: () => boolean): void {
  const newest = useRef(open);
  newest.current = open;
  useEffect(() => {
    const ask = () => newest.current();
    openers.add(ask);
    return () => void openers.delete(ask);
  }, []);
}

function onCardKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-ibx-nav]')];
  if (items.length === 0) return;
  event.preventDefault();
  const at = items.indexOf(document.activeElement as HTMLElement);
  items[event.key === 'ArrowDown' ? (at + 1) % items.length : at <= 0 ? items.length - 1 : at - 1]?.focus();
}

/** A button and the card under it. `under`: the card hangs from that ancestor's left edge, not the button's. `only`: the card is the one Inbox's name. */
export function InboxCardButton({ className, label, under, only = false, children }: { className: string; label: string; under?: string; only?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<CardMode>(only ? 'only' : 'list');
  const button = useRef<HTMLButtonElement>(null);
  /** Moving by keyboard now: only then does the button show its ring when focus comes back to it. Typing a name is not moving. */
  const moving = useRef(false);
  const [root, setRoot] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => setRoot(button.current?.closest<HTMLElement>('.pn-inbox') ?? null), []);
  const change = (next: boolean, event?: Event) => {
    setOpen(next);
    if (!next) return;
    setMode(only ? 'only' : 'list');
    moving.current = event instanceof MouseEvent && event.detail === 0;
  };
  const ringed = () => button.current?.removeAttribute('data-unringed');
  useNewInboxOpener(() => {
    const box = button.current?.getBoundingClientRect();
    if (only || !box?.width || box.right <= 0) return false;
    moving.current = false;
    setMode('new');
    setOpen(true);
    return true;
  });
  return (
    <Popover.Root open={open} onOpenChange={(next, details) => change(next, details.event)} modal={false}>
      <Popover.Trigger ref={button} className={className} aria-label={label} data-ibx-open="" onBlur={ringed} onKeyDown={ringed}>
        {children}
      </Popover.Trigger>
      <Popover.Portal container={root ?? undefined}>
        <Popover.Positioner className="ib-pm-pos" anchor={() => (under ? button.current?.closest(under) : null) ?? button.current} side="bottom" align="start" sideOffset={6} collisionPadding={8}>
          <Popover.Popup className="ib-pm ib-ibx-card" aria-label={only ? 'Rename Inbox' : 'Inboxes'} data-ibx-card=""
            onKeyDown={(event) => {
              if (['ArrowDown', 'ArrowUp', 'Tab'].includes(event.key)) moving.current = true;
              else if (event.key.length === 1 && event.target instanceof HTMLInputElement) moving.current = false;
              onCardKeys(event);
            }}
            onPointerDown={() => (moving.current = false)}
            finalFocus={() => {
              button.current?.toggleAttribute('data-unringed', !moving.current);
              return button.current ?? true;
            }}
          >
            <InboxCardBody mode={mode} setMode={setMode} onDone={() => setOpen(false)} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
