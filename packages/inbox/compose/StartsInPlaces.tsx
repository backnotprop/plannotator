import { useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import type { InboxDraftStartPlace, InboxStartInPlace, InboxStartPlace, InboxStartPlaceItem } from '@plannotator/core/inbox-types';
import { holdsImeEscape, isImeCompositionKey } from '@plannotator/ui/utils/commentSubmitKey';
import { Icon } from '../icons';
import { filterStartPlaces, samePlace, START_PLACE_REX_NEW, START_PLACE_T3_CAP, START_PLACE_WORDS, startPlaceWhose, type StartPlacesRead } from './startPlaces';

/** The runtime's default place for the project (startIn.ts `startInPlace`). */
type DefaultPlace = { cap: string; name: string; sub: string };

/** One place row: its name, its second words muted, the tick when it is the one. */
function PlaceRow({ name, sub, on, row, hl, id, plain, onPick, data }: { name: string; sub?: string; on: boolean; row?: number; hl?: boolean; id?: string; plain?: boolean; onPick: () => void; data: Record<string, string> }) {
  return (
    <button type="button" id={id} role={plain ? 'menuitem' : 'menuitemradio'} aria-checked={plain ? undefined : on} className={`ib-cp-opt ib-cp-lchopt ib-cp-sinopt${hl ? ' ib-hl' : ''}`} data-row={row} onClick={onPick} {...data}>
      <span className="ib-cp-op ib-cp-lchname">
        <span>{name}</span>
        {sub && <> <span className="ib-cp-lchprov">{sub}</span></>}
      </span>
      <span className="ib-cp-check" aria-hidden="true">
        {on && <Icon name="check" size={15} />}
      </span>
    </button>
  );
}

/**
 * The right column's first level (variant B): the default place, ticked with no pick; the pick, ticked, when there is
 * one; and "Choose …", which opens the runtime's list. `canChoose` false (an older linked Inbox, a folder that is no
 * project yet): the default row alone, as step 1.
 */
export function PlaceFirstLevel({ id, place, picked, canChoose, onDefault, onKeep, onChoose }: { id: InboxStartInPlace; place: DefaultPlace; picked: InboxDraftStartPlace | null; canChoose: boolean; onDefault: () => void; onKeep: () => void; onChoose: () => void }) {
  return (
    <>
      {/* Nothing else to pick (step 1): one plain row, shown as chosen; pressing it closes the menu. */}
      <PlaceRow name={place.name} sub={place.sub} on={!picked} plain={!canChoose && !picked} onPick={onDefault} data={{ 'data-compose-starts-in-default': '' }} />
      {picked && <PlaceRow name={picked.name} on onPick={onKeep} data={{ 'data-compose-starts-in-picked': '' }} />}
      {canChoose && (
        <button type="button" role="menuitem" aria-haspopup="menu" className="ib-cp-opt ib-cp-lchopt ib-cp-sinopt ib-cp-sinchoose" data-compose-starts-in-choose={id} onClick={onChoose}>
          <span className="ib-cp-op">{START_PLACE_WORDS[id].choose}</span>
          <Icon name="chevR" size={14} />
        </button>
      )}
    </>
  );
}

/** A row of the second level: the default place, Rex's new session, or a listed place. */
type Row = { kind: 'default' } | { kind: 'new' } | { kind: 'item'; item: InboxStartPlaceItem };

/**
 * The second level, in the same column: a "Find a …" field and the runtime's places, read when this opened (a spinner
 * line meanwhile; one quiet line when they could not be read, the default still there to pick). Focus is in the
 * field; arrows move, Enter picks, Escape clears the field, then goes back to the first level. A phone highlights no
 * row until a key is used: a filled first row beside another's tick would read as the one picked.
 */
export function PlaceList({ id, place, read, picked, phone, onPick, onBack }: { id: InboxStartInPlace; place: DefaultPlace; read: StartPlacesRead; picked: InboxDraftStartPlace | null; phone?: boolean; onPick: (pick: { place: InboxStartPlace; name: string } | null) => void; onBack: () => void }) {
  const uid = useId();
  const words = START_PLACE_WORDS[id];
  const [query, setQuery] = useState('');
  const [at, setHl] = useState(0);
  const [keyed, setKeyed] = useState(!phone);
  const hl = keyed ? at : -1;
  const field = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => field.current?.focus(), []);
  const listed = read === 'reading' ? [] : read.places;
  const own = listed.find((item) => item.default);
  const shown = filterStartPlaces(
    listed.filter((item) => !item.default),
    query,
  );
  const typed = query.trim() !== '';
  const rows: Row[] = [...(!typed && id === 'rex' ? [{ kind: 'new' as const }] : []), ...(!typed ? [{ kind: 'default' as const }] : []), ...shown.map((item) => ({ kind: 'item' as const, item }))];
  useEffect(() => {
    list.current?.querySelector<HTMLElement>(`[data-row="${hl}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [hl, query]);
  const pickRow = (row: Row | undefined) => {
    if (!row) return;
    if (row.kind === 'default') onPick(null);
    else if (row.kind === 'new') onPick({ place: { rex_new_session: true }, name: START_PLACE_REX_NEW });
    else onPick({ place: row.item.place, name: row.item.name });
  };
  const onKey = (event: ReactKeyboardEvent<HTMLInputElement>) => {
    if (holdsImeEscape(event) || isImeCompositionKey(event)) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      event.stopPropagation();
      setKeyed(true);
      // The first arrow on a phone shows the first (or, up, the last) row rather than moving past it.
      if (rows.length > 0) setHl((now) => (!keyed ? (event.key === 'ArrowDown' ? 0 : rows.length - 1) : (now + (event.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length));
    } else if (event.key === 'Enter' && !event.metaKey && !event.ctrlKey) {
      event.preventDefault();
      event.stopPropagation();
      if (keyed) pickRow(rows[hl]);
      else setKeyed(true);
    } else if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      if (query) {
        setQuery('');
        setHl(0);
      } else onBack();
    } else setKeyed(true);
  };
  const on = (row: Row) => (row.kind === 'default' ? !picked : row.kind === 'new' ? samePlace(picked?.place, { rex_new_session: true }) : samePlace(picked?.place, row.item.place));
  const rowOf = (row: Row, i: number) => {
    const common = { on: on(row), row: i, hl: hl === i, id: `${uid}-${i}`, onPick: () => pickRow(row) };
    if (row.kind === 'new') return <PlaceRow key="new" name={START_PLACE_REX_NEW} {...common} data={{ 'data-compose-starts-in-new': '' }} />;
    if (row.kind === 'default') return <PlaceRow key="default" name={own?.name || place.name} sub={place.sub} {...common} data={{ 'data-compose-starts-in-default': '' }} />;
    return <PlaceRow key={`${row.item.name}-${i}`} name={row.item.name || '—'} sub={startPlaceWhose(row.item)} {...common} data={{ 'data-compose-starts-in-place-row': '' }} />;
  };
  const filter = (
    <div className="ib-cp-filter ib-cp-lchfilter">
      <Icon name="search" size={14} />
      <input
        ref={field}
        type="text"
        role="combobox"
        aria-expanded="true"
        aria-autocomplete="list"
        aria-controls={`${uid}-rows`}
        aria-activedescendant={rows.length > 0 && hl >= 0 ? `${uid}-${hl}` : undefined}
        aria-label={words.find}
        placeholder={words.find}
        autoComplete="off"
        spellCheck={false}
        value={query}
        data-compose-starts-in-find=""
        onChange={(event) => {
          setQuery(event.target.value);
          setHl(0);
        }}
        onKeyDown={onKey}
      />
    </div>
  );
  // T3 Code: the project folder first, then its own heading over the field and the branches.
  const split = id === 't3' && !typed ? 1 : 0;
  const notice = read === 'reading' ? words.reading : read.unavailable ? words.unread : shown.length === 0 ? (typed ? words.none : words.empty) : null;
  return (
    <div ref={list} className="ib-cp-sinplaces" data-compose-starts-in-list={id} data-reading={read === 'reading' ? '' : undefined}>
      {id !== 't3' && filter}
      <div id={`${uid}-rows`} className="ib-cp-lchrows" role="group" aria-label={place.cap}>
        {rows.slice(0, split).map((row, i) => rowOf(row, i))}
        {id === 't3' && (
          <>
            <div className="ib-cp-cap ib-cp-sincap2">{START_PLACE_T3_CAP}</div>
            {filter}
          </>
        )}
        {rows.slice(split).map((row, i) => rowOf(row, i + split))}
        {notice && (
          <div className="ib-cp-opt ib-cp-fnotice" role="menuitem" aria-disabled="true" data-compose-starts-in-notice={read === 'reading' ? 'reading' : read.unavailable ? 'unread' : 'none'}>
            {read === 'reading' ? <span className="ib-spin" aria-hidden="true" /> : <Icon name="info" size={15} />}
            <span className="ib-cp-op">{notice}</span>
          </div>
        )}
      </div>
    </div>
  );
}
