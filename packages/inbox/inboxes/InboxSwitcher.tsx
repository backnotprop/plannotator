/**
 * Multiple Inboxes, take B ("What waits"; .ops boards B-1…B-14): the sprite and the current Inbox's name are the
 * sidebar's header block, one line, no taller than before. It opens the card: each Inbox with its mark, name, what
 * waits in it and the title of its top waiting thread; New Inbox (a name, a colour, Create: you land in the new,
 * empty Inbox); Edit Inboxes… (rename, recolour, delete: its threads go back to the first Inbox, none is deleted).
 * Also here: the empty Inbox's words and the thread ⋯ menu's Move to Inbox….
 */
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from 'react';
import { Popover } from '@base-ui/react/popover';
import { Menu } from '@base-ui/react/menu';
import { focusAfterSwap } from '@plannotator/ui/components/inbox-thread/SnoozeMenu';
import { INBOX_COLOURS, INBOX_FIRST_ID, inboxColourHex, type InboxColour, type InboxDef, type InboxWithWaits } from '@plannotator/core/inbox-inboxes';
import { post } from '../api';
import { inboxUrl, isContested, machineOf } from '../inboxUrl';
import { Icon } from '../icons';
import { TaterMark } from '../components/TaterMark';
import { Tip } from '../components/Tip';
import { useIsMobile } from '@plannotator/ui/hooks/useIsMobile';
import { inboxesSnapshot, subscribeInboxes, switchInbox } from './current';
import { inboxesCardOpened, useNewInboxOpener, useNewInboxTip } from './newInbox';
import { NewInboxTipCard } from './NewInboxTipCard';

export { useInboxWindow } from './useInboxWindow';
export { useInboxShownReads } from './useShownReads';
export { InboxPhoneTitle } from './InboxPhone';
export { useNewInboxTipHost } from './newInbox';
export { inboxesOnIn } from './current';

export function useInboxes() {
  return useSyncExternalStore(subscribeInboxes, inboxesSnapshot, inboxesSnapshot);
}

/** An Inbox's mark: its first letter on its colour. */
export function InboxMark({ inbox, small }: { inbox: Pick<InboxDef, 'name' | 'colour'>; small?: boolean }) {
  return (
    <span className="ib-ibx-mark" data-small={small ? '' : undefined} style={{ background: inboxColourHex(inbox.colour) }} aria-hidden="true">
      {Array.from(inbox.name.trim())[0]?.toUpperCase() ?? ''}
    </span>
  );
}

const create = (name: string, colour: InboxColour) => post<{ inbox: InboxDef }>(inboxUrl('/inboxes'), { name, colour });
const change = (id: string, body: Record<string, unknown>) => post<unknown>(inboxUrl(`/inboxes/${id}`), body);
export const moveThreadToInbox = (threadId: string, inbox: string) => post<unknown>(inboxUrl(`/threads/${encodeURIComponent(threadId)}/inbox`), { inbox });

/** Up and Down move between the card's rows and fields. */
function onCardKeys(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[data-ibx-nav]')];
  const at = items.indexOf(document.activeElement as HTMLElement);
  if (at < 0 && items.length === 0) return;
  event.preventDefault();
  const next = event.key === 'ArrowDown' ? (at + 1) % items.length : (at - 1 + items.length) % items.length;
  items[next]?.focus();
}

function Swatches({ value, onPick }: { value: InboxColour; onPick: (colour: InboxColour) => void }) {
  return (
    <div className="ib-ibx-sw" role="radiogroup" aria-label="Colour">
      {INBOX_COLOURS.map((colour) => (
        <button
          key={colour}
          type="button"
          role="radio"
          aria-checked={colour === value}
          aria-label={colour}
          className="ib-ibx-swatch"
          style={{ background: inboxColourHex(colour) }}
          onClick={() => onPick(colour)}
          data-ibx-colour={colour}
        />
      ))}
    </div>
  );
}

function waitsLine(inbox: InboxWithWaits): { waiting: string | null; rest: string } {
  const waiting = inbox.waiting > 0 ? `${inbox.waiting} waiting on you` : null;
  const fresh = inbox.new > 0 ? `${inbox.new} new` : null;
  return { waiting, rest: fresh ?? (waiting ? '' : 'Nothing new') };
}

function Row({ inbox, current, onPick }: { inbox: InboxWithWaits; current: boolean; onPick: () => void }) {
  const { waiting, rest } = waitsLine(inbox);
  return (
    <button type="button" className="ib-mi ib-ibx-row" data-ibx-nav="" data-ibx-row={inbox.id} data-current={current ? '' : undefined} aria-current={current ? 'true' : undefined} onClick={onPick}>
      <InboxMark inbox={inbox} />
      <span className="ib-ibx-text">
        <span className="ib-t" dir="auto">
          {inbox.name}
        </span>
        <span className="ib-d">
          {waiting && (
            <span className="ib-ibx-wait">
              <Icon name="questionBubble" size={13} />
              {waiting}
            </span>
          )}
          {waiting && rest && ' · '}
          {rest}
        </span>
        {inbox.top && inbox.waiting > 0 && (
          <span className="ib-d ib-ibx-top" dir="auto">
            {inbox.top}
          </span>
        )}
      </span>
      {current && <Icon name="check" size={15} className="ib-ibx-check" />}
    </button>
  );
}

function NewInbox({ onMade }: { onMade: (inbox: InboxDef) => void }) {
  const [name, setName] = useState('');
  const [colour, setColour] = useState<InboxColour>(INBOX_COLOURS[0]);
  const field = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => focusAfterSwap(() => field.current), []);
  const submit = () => {
    if (!name.trim()) return;
    void create(name, colour).then((answer) => onMade(answer.inbox)).catch(() => {});
  };
  return (
    <div className="ib-ibx-new" data-ibx-new="">
      <label className="ib-ibx-field">
        <InboxMark inbox={{ name: name || ' ', colour }} small />
        <input
          ref={field}
          value={name}
          aria-label="New Inbox"
          maxLength={60}
          data-ibx-nav=""
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              submit();
            }
          }}
        />
      </label>
      <div className="ib-ibx-newfoot">
        <Swatches value={colour} onPick={setColour} />
        <button type="button" className="ib-ibx-create" disabled={!name.trim()} onClick={submit} data-ibx-create="">
          Create
        </button>
      </div>
    </div>
  );
}

/**
 * Delete, asked twice as the product's other deletes are (Settings' "Delete? Click again", Devices' Remove): a slip
 * would move an Inbox's threads to the first one.
 */
function DeleteInbox({ inbox }: { inbox: InboxWithWaits }) {
  const [state, setState] = useState<'idle' | 'confirm' | 'busy'>('idle');
  useEffect(() => {
    if (state !== 'confirm') return;
    const timer = setTimeout(() => setState('idle'), 4000);
    return () => clearTimeout(timer);
  }, [state]);
  return (
    <button
      type="button"
      className="ib-ibx-del"
      data-confirm={state === 'confirm' ? '' : undefined}
      disabled={state === 'busy'}
      aria-label={state === 'confirm' ? `Delete ${inbox.name}: click again to delete` : `Delete ${inbox.name}`}
      onClick={() => {
        if (state === 'idle') return setState('confirm');
        if (state !== 'confirm') return;
        setState('busy');
        void change(inbox.id, { deleted: true })
          .catch(() => {})
          .finally(() => setState('idle'));
      }}
      data-ibx-delete=""
    >
      {state === 'confirm' ? 'Delete? Click again' : <Icon name="x" size={14} />}
    </button>
  );
}

function EditRow({ inbox }: { inbox: InboxWithWaits }) {
  const [name, setName] = useState(inbox.name);
  const save = () => {
    if (name.trim() && name.trim() !== inbox.name) void change(inbox.id, { name }).catch(() => setName(inbox.name));
  };
  return (
    <div className="ib-ibx-edit" data-ibx-edit={inbox.id}>
      <label className="ib-ibx-field">
        <InboxMark inbox={{ name: name || inbox.name, colour: inbox.colour }} small />
        <input value={name} aria-label={inbox.name} maxLength={60} data-ibx-nav="" onChange={(event) => setName(event.target.value)} onBlur={save} onKeyDown={(event) => event.key === 'Enter' && save()} />
        {inbox.id !== INBOX_FIRST_ID && <DeleteInbox inbox={inbox} />}
      </label>
      <Swatches value={inbox.colour} onPick={(colour) => void change(inbox.id, { colour }).catch(() => {})} />
    </div>
  );
}

export type InboxCardMode = 'list' | 'new' | 'edit';

/** What the card holds (the desktop popover and the phone's sheet alike): the Inboxes, New Inbox, Edit Inboxes…. */
export function InboxCardBody({ mode, setMode, onPick }: { mode: InboxCardMode; setMode: (mode: InboxCardMode) => void; onPick: (id: string) => void }) {
  const { current, wire } = useInboxes();
  const list = wire?.list ?? [];
  return (
    <>
      {mode === 'edit'
        ? list.map((inbox) => <EditRow key={`${inbox.id}:${inbox.name}:${inbox.colour}`} inbox={inbox} />)
        : list.map((inbox) => <Row key={inbox.id} inbox={inbox} current={inbox.id === current} onPick={() => onPick(inbox.id)} />)}
      {mode === 'new' ? (
        <NewInbox onMade={(made) => onPick(made.id)} />
      ) : (
        mode === 'list' && (
          <button type="button" className="ib-mi ib-ibx-act" data-ibx-nav="" onClick={() => setMode('new')} data-ibx-new-open="">
            <Icon name="plus" size={15} />
            New Inbox
          </button>
        )
      )}
      <div className="ib-ibx-sep" role="separator" />
      <button type="button" className="ib-mi ib-ibx-act" data-ibx-nav="" aria-pressed={mode === 'edit'} onClick={() => setMode(mode === 'edit' ? 'list' : 'edit')} data-ibx-edit-open="">
        <Icon name="pen" size={15} />
        Edit Inboxes…
      </button>
    </>
  );
}

/**
 * The card's popover, opened by its trigger (the sidebar's header block, the header's +, or the list title's
 * chevron), or at New Inbox by `requestNewInbox()` (the "?" menu's New Inbox) when it is the card on screen (`where`).
 * `startMode` 'new': it opens at New Inbox, its name field focused. `anchorTo`: the card hangs under that ancestor (the
 * whole header row) instead of the trigger. Opening it takes the New Inbox tip away.
 */
function InboxCard({ className, label, attrs, children, where, startMode = 'list', anchorTo, tip }: { className: string; label: string; attrs: Record<string, string>; children: ReactNode; where: 'side' | 'desk'; startMode?: InboxCardMode; anchorTo?: string; tip?: string }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<InboxCardMode>(startMode);
  const anchor = useRef<HTMLButtonElement>(null);
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [hangFrom, setHangFrom] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setContainer(anchor.current?.closest<HTMLElement>('.pn-inbox') ?? null);
    setHangFrom(anchorTo ? (anchor.current?.closest<HTMLElement>(anchorTo) ?? null) : null);
  }, [anchorTo]);
  useNewInboxOpener(
    where,
    () => {
      setMode('new');
      setOpen(true);
      inboxesCardOpened();
    },
    () => anchor.current,
  );
  const pick = (id: string) => {
    setOpen(false);
    setMode(startMode);
    switchInbox(id);
  };
  const trigger = (
    <Popover.Trigger ref={anchor} className={className} aria-label={label} {...attrs}>
      {children}
    </Popover.Trigger>
  );
  return (
    <Popover.Root
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) inboxesCardOpened();
        else setMode(startMode);
      }}
      modal={false}
    >
      {tip ? <Tip content={tip}>{trigger}</Tip> : trigger}
      <Popover.Portal container={container ?? undefined}>
        <Popover.Positioner className="ib-ibx-pos" anchor={hangFrom ?? anchor} side="bottom" align="start" sideOffset={6} collisionPadding={12}>
          <Popover.Popup className="ib-menu ib-ibx-card" aria-label="Inboxes" data-ibx-card="" onKeyDown={onCardKeys}>
            <InboxCardBody mode={mode} setMode={setMode} onPick={pick} />
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

const shownName = (current: string, list: readonly InboxWithWaits[]) => list.find((inbox) => inbox.id === current);

/**
 * One Inbox (the owner's picks, 2026-11-30): the Plannotator Inbox wordmark as it always was, and a quiet + at the
 * row's end that shows only on hover of the row and while focus is in it (inboxes.css; always in the DOM and in the
 * tab order, so the keyboard reaches it). It opens the card at New Inbox. The one-time tip hangs under the row.
 * Before the Inboxes are known (the first list read, or an older Inbox: the feature's gate), the wordmark alone.
 */
function OneInboxHeader({ known }: { known: boolean }) {
  const row = useRef<HTMLDivElement>(null);
  const phone = useIsMobile();
  const tip = useNewInboxTip(row, known && !phone);
  return (
    <div ref={row} className="ib-brand" data-sidebar-item="logo" data-ibx-word="" data-ibx-tip={tip === 'open' ? '' : undefined}>
      <TaterMark />
      <b>Plannotator</b>
      <span>Inbox</span>
      {known && (
        <InboxCard className="ib-ibx-plus" label="New Inbox" tip="New Inbox" where="side" startMode="new" anchorTo="[data-sidebar-item='logo']" attrs={{ 'data-ibx-plus': '' }}>
          <Icon name="plus" size={16} />
        </InboxCard>
      )}
      {tip !== 'none' && <NewInboxTipCard header={row} leaving={tip === 'leaving'} />}
    </div>
  );
}

/**
 * The sidebar's header block and its card. With one Inbox: the wordmark and the + (OneInboxHeader). With more: the
 * sprite and the current Inbox's name with the switch arrow, which open the card (New Inbox is in it); no +.
 */
export function InboxSwitcher() {
  const { current, wire, on } = useInboxes();
  // Off (config.json `inboxMultipleInboxes`): the sidebar's wordmark exactly as before the feature.
  if (!on) {
    return (
      <div className="ib-brand" data-sidebar-item="logo">
        <TaterMark />
        <b>Plannotator</b>
        <span>Inbox</span>
      </div>
    );
  }
  const list = wire?.list ?? [];
  const shown = shownName(current, list);
  const name = shown?.name ?? 'Inbox';
  if (list.length <= 1) return <OneInboxHeader known={wire !== null} />;
  return (
    <InboxCard className="ib-brand ib-ibx-head" label={`Inboxes: ${name}`} where="side" attrs={{ 'data-sidebar-item': 'logo', 'data-ibx-head': '' }}>
      <span className="ib-ibx-sprite">
        <TaterMark />
        {list.length > 1 && shown && <InboxMark inbox={shown} small />}
      </span>
      <b dir="auto">{name}</b>
      <Icon name="unfold" size={14} className="ib-ibx-chev" />
    </InboxCard>
  );
}

/**
 * The list title's chevron with the sidebar closed (the owner, 2026-11-30): where the refresh icon was, to the right
 * of the name; it opens the same card. The name itself still reads the list again.
 */
export function InboxChevron() {
  const { current, wire } = useInboxes();
  const name = shownName(current, wire?.list ?? [])?.name ?? 'Inbox';
  return (
    <InboxCard className="ib-iconbtn ib-ibx-dchev" label={`Inboxes: ${name}`} where="desk" attrs={{ 'data-ibx-chevron': '' }}>
      <Icon name="chevD" size={16} />
    </InboxCard>
  );
}

/** An empty Inbox (one of several): its name, with the sprite above it. Nothing with one Inbox, as before. */
export function InboxEmpty() {
  const { current, wire } = useInboxes();
  const shown = wire && wire.list.length > 1 ? wire.list.find((inbox) => inbox.id === current) : undefined;
  if (!shown) return null;
  return (
    <div className="ib-empty-list ib-ibx-empty" data-inbox-empty="">
      <TaterMark />
      <b dir="auto">Nothing in {shown.name} yet</b>
    </div>
  );
}

/**
 * The thread ⋯ menu's "Move to Inbox…" (only with more than one Inbox); it swaps in the Inboxes, as Add tag does. A
 * linked computer's thread has none: its Inboxes are that computer's (the move route is this computer's only).
 */
export function MoveToInboxItem({ threadId, onOpen }: { threadId: string; onOpen: () => void }) {
  const { wire } = useInboxes();
  if (!wire || wire.list.length < 2 || machineOf(threadId) || isContested(threadId)) return null;
  return (
    <Menu.Item className="ib-pmi" label="Move to Inbox…" closeOnClick={false} onClick={onOpen} data-move-inbox-item="">
      <Icon name="moveOut" size={15} />
      Move to Inbox…
      <span className="ib-zsub">
        <Icon name="chevR" size={13} />
      </span>
    </Menu.Item>
  );
}

export function MoveToInboxList({ threadId, onBack }: { threadId: string; onBack: () => void }) {
  const { current, wire } = useInboxes();
  return (
    <>
      <Menu.Item className="ib-pmi ib-zb" label="Move to Inbox…" closeOnClick={false} onClick={onBack} data-move-inbox-back="">
        <Icon name="chevL" size={14} />
        Move to Inbox…
      </Menu.Item>
      {(wire?.list ?? []).map((inbox) => (
        <Menu.Item
          key={inbox.id}
          className="ib-pmi"
          label={inbox.name}
          onClick={() => inbox.id !== current && void moveThreadToInbox(threadId, inbox.id).catch(() => {})}
          data-move-inbox={inbox.id}
        >
          <InboxMark inbox={inbox} small />
          <span dir="auto">{inbox.name}</span>
          {inbox.id === current && <Icon name="check" size={15} className="ib-ibx-check" />}
        </Menu.Item>
      ))}
    </>
  );
}
