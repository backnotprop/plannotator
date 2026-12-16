/**
 * Simple list's one-time dialogs (simpleIntro.ts): one dialog, three times. "You're on Simple list" for a new Inbox,
 * "Try Simple list?" for someone on Smart groups, and "A lot of threads?" at more than 100 open threads on Smart groups.
 * Simple list and Smart groups side by side, each the person's own list, live and shrunk, in the theme they use
 * (`PreviewList`, the real rows): the picked one bright, the other dimmed; the main button does what is picked.
 *
 * Under Simple list's picture, its three filters (the funnel's names and icons, `LIST_VIEWS`; a phone's short names) with live counts: pointing
 * at one (a tap on a phone) shows the person's own list filtered that way in the picture. Not a choice: the main button
 * only switches the view. At rest the picture goes through them once, slowly, then stands still (never under reduced
 * motion). One main button and one quiet one. Escape and a click outside change nothing. No keyboard shortcut.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Icon } from '../icons';
import { readListLook } from '../listLook';
import { chosenListView, EXPERIMENTAL_MARK, setListStart, type ListView } from '../listView';
import { LIST_VIEWS, type ListViewKey } from '../listViewSwitch';
import { useLineReveal, REVEAL_TIMES, type LineRevealInput } from '../reveal';
import { prefersReducedMotion } from '../settle';
import { introShown, noteIntroShown, openThreadCount, previewRows, simpleIntroFor, type ListStart, type PreviewKind, type PreviewRows, type SimpleIntroId } from '../simpleIntro';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import type { ListFilterSource } from './ListFilter';
import { pageHeading } from './CodeReviewOffer';
import { PreviewList } from './ListLookIntro';
import { Modal } from './Updates';
import '../simpleIntro.css';

type Kind = 'first' | 'smart' | 'deep';
const KIND_OF: Record<SimpleIntroId, Kind> = { simple_intro: 'first', smart_suggest: 'smart', deep_inbox: 'deep' };

export const SIMPLE_INTRO_WORDS = {
  first: {
    title: 'You’re on Simple list',
    line: 'Every thread in one list, newest first, like email. There’s also Smart groups, an experimental way to put what needs you on top. It can get a little chaotic.',
    main: { list: 'Keep Simple list', grouped: 'Use Smart groups' },
  },
  smart: {
    title: 'Try Simple list?',
    line: 'Smart groups is experimental and can get a little chaotic. Simple list shows every thread newest first, like email.',
    main: { list: 'Use Simple list', grouped: 'Keep Smart groups' },
  },
  deep: {
    title: 'A lot of threads?',
    line: 'With this many, Smart groups can get a little chaotic. Simple list shows every thread newest first, like email.',
    main: { list: 'Use Simple list', grouped: 'Keep Smart groups' },
  },
  quiet: 'Not now',
  simple: 'Simple list',
  smartName: 'Smart groups',
  simpleLine: 'Every thread, newest first.',
  smartLine: 'What needs you on top.',
  now: 'Now',
  filters: 'Simple list’s filters',
} as const;
const W = SIMPLE_INTRO_WORDS;

/** The tour at rest: first filter after this, each shown this long, then the whole list again. */
const TOUR_START_MS = 1_600;
const TOUR_STEP_MS = 1_800;

/** The person's list, live: the real rows in their look and theme, shrunk to fit the picture. */
function Live({ rows, names, shown }: { rows: PreviewRows; names: ReadonlyMap<string, string>; shown: string }) {
  const look = useMemo(() => readListLook(), []);
  // A filter shown: its name over the rows, as the list's own bar names the view that is on.
  const view = LIST_VIEWS.find((v) => v.key === shown);
  return (
    <span className={`ib-sx-pic${view ? ' ib-sx-barred' : ''}`} aria-hidden="true" data-preview={shown}>
      {view && (
        <span className="ib-sx-pbar" key={`bar-${shown}`}>
          <Icon name={view.icon} size={12} />
          {view.label}
          <span className="ib-sx-n">{rows.count}</span>
        </span>
      )}
      <span className="ib-sx-frame" key={shown} inert>
        <PreviewList groups={rows.groups} flat={rows.flat} projectNames={names} look={look} phone={false} head={false} />
      </span>
    </span>
  );
}

interface DialogProps {
  kind: Kind;
  phone: boolean;
  sections: readonly InboxListSection[];
  names: ReadonlyMap<string, string>;
  /** The main button: the view picked. */
  onMain: (choice: ListView) => void;
  onClose: () => void;
}

export function SimpleIntroDialog(props: DialogProps) {
  const { kind, phone, sections, names } = props;
  const now = useMemo(() => Date.now(), []);
  const rowsOf = useMemo(() => {
    const cache = new Map<PreviewKind, PreviewRows>();
    return (k: PreviewKind) => cache.get(k) ?? cache.set(k, previewRows(sections, k, now)).get(k)!;
  }, [sections, now]);
  const [pick, setPick] = useState<'list' | 'grouped'>('list');
  // The filter shown in Simple list's picture (null: the whole list).
  const [peek, setPeek] = useState<ListViewKey | null>(null);
  const touched = useRef(false);
  const rowsAtOpen = useRef(rowsOf);
  // Once, as it opens: a refresh of the list while it is open does not start it again.
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const tour = LIST_VIEWS.filter((v) => rowsAtOpen.current(v.key).count > 0).map((v) => v.key);
    const timers = [...tour, null].map((key, i) => setTimeout(() => !touched.current && setPeek(key), TOUR_START_MS + i * TOUR_STEP_MS));
    return () => timers.forEach(clearTimeout);
  }, []);
  const show = (key: ListViewKey | null) => {
    touched.current = true;
    setPeek(key);
  };
  const words = W[kind];
  const id = `ib-sx-${kind}`;
  const order = kind === 'first' ? (['list', 'grouped'] as const) : (['grouped', 'list'] as const);
  const listColumn = order.indexOf('list') + 1;
  const hover = (key: ListViewKey | null) => (event: PointerEvent) => event.pointerType === 'mouse' && show(key);
  // The two views are one tab stop, the arrow keys moving the pick between them, as a radio group's do.
  const row = useRef<HTMLDivElement>(null);
  const arrow = (event: KeyboardEvent) => {
    const step = event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    event.preventDefault();
    const next = order[(order.indexOf(pick) + step + order.length) % order.length]!;
    setPick(next);
    row.current?.querySelector<HTMLElement>(`[data-simple-intro-view="${next}"]`)?.focus();
  };
  return (
    <Modal labelledBy={`${id}-title`} describedBy={`${id}-line`} testId={kind === 'deep' ? 'deep-inbox' : 'simple-intro'} onClose={props.onClose} ownKeys initialFocus={`#${id}-title`} fallbackFocus={pageHeading} className={`ib-sx ib-sx-k-${kind}${phone ? ' ib-sx-phone' : ''}`}>
      <div className="ib-sx-head">
        <h2 id={`${id}-title`} tabIndex={-1}>{words.title}</h2>
        <p id={`${id}-line`}>{words.line}</p>
      </div>
      <div className="ib-sx-pics">
        <div className="ib-sx-row" role="radiogroup" aria-labelledby={`${id}-title`} ref={row} onKeyDown={arrow}>
          {order.map((view) => (
            <button key={view} type="button" role="radio" aria-checked={pick === view} tabIndex={pick === view ? 0 : -1} className="ib-sx-pick" data-on={pick === view ? '' : undefined} onClick={() => setPick(view)} data-simple-intro-view={view}>
              {view === 'list' ? <Live rows={rowsOf(peek ?? 'simple')} names={names} shown={peek ?? 'all'} /> : <Live rows={rowsOf('smart')} names={names} shown="smart" />}
              <span className="ib-sx-oname">
                <span className="ib-sx-dot" aria-hidden="true" />
                {view === 'list' ? W.simple : W.smartName}
                {view === 'grouped' && <span className="ib-chip ib-sx-chip">{EXPERIMENTAL_MARK}</span>}
                {((kind === 'first' && view === 'list') || (kind !== 'first' && view === 'grouped')) && <span className="ib-sx-n">{W.now}</span>}
              </span>
              <span className="ib-sx-oline">{view === 'list' ? W.simpleLine : W.smartLine}</span>
            </button>
          ))}
        </div>
        <div className="ib-sx-filters" role="group" aria-label={W.filters} data-col={listColumn} onPointerLeave={hover(null)} data-simple-intro-filters="">
          {LIST_VIEWS.map((v) => (
            <button key={v.key} type="button" className="ib-sx-f" aria-pressed={peek === v.key} data-on={peek === v.key ? '' : undefined} onPointerEnter={hover(v.key)} onFocus={() => show(v.key)} onBlur={() => show(null)} onClick={() => show(v.key)} data-simple-intro-filter={v.key}>
              <Icon name={v.icon} size={13} />
              <span>{phone ? v.short : v.label}</span>
              <span className="ib-sx-n">{rowsOf(v.key).count}</span>
            </button>
          ))}
        </div>
      </div>
      <div className="ib-sx-foot">
        <button type="button" className="ib-btn" onClick={props.onClose} data-simple-intro="quiet">{W.quiet}</button>
        <button type="button" className="ib-btn ib-pri" onClick={() => props.onMain(pick)} data-simple-intro="main">{words.main[pick]}</button>
      </div>
    </Modal>
  );
}

type RevealAt = Pick<LineRevealInput, 'blocked' | 'rows' | 'toast' | 'thread' | 'clear' | 'place' | 'heldBack'>;

/**
 * The three, registered with the line (reveal.ts `useLineReveal`): armed from `reveal.next` or `reveal.ahead`, back on
 * the list from a thread or the page idle with no thread open, 60 s into the page, the list loaded and not the
 * first-run screen; who each is for is `simpleIntroFor`. One per sitting: once one opens, the others wait for a reload.
 */
export function useSimpleIntros(input: { start: ListStart | undefined; latch: { next: string | null; ahead: readonly string[] } | null; at: RevealAt; idle: boolean; firstRun: boolean; phone: boolean; view: ListView; setView: (view: ListView) => void; sections: readonly InboxListSection[]; filter: ListFilterSource }) {
  const { latch, at, firstRun, view, setView, filter, start } = input;
  useEffect(() => {
    if (start) setListStart(start);
  }, [start]);
  const open = useMemo(() => openThreadCount(input.sections), [input.sections]);
  const listOnly = { ...at, clear: at.clear && at.thread === null, idle: input.idle, idleCounts: (thread: string | null) => thread === null, leaveCounts: (_v: unknown, _n: number, _r: unknown, next: string | null) => next === null };
  const wanted = (id: SimpleIntroId) => simpleIntroFor(id, view, chosenListView(), start, open);
  const due = (id: SimpleIntroId) => (latch?.next === id || (latch?.ahead.includes(id) ?? false)) && wanted(id);
  const ready = (pageAge: number) => latch !== null && !firstRun && pageAge >= REVEAL_TIMES.pageAgeMs;
  const reveal = (id: SimpleIntroId, blocked: boolean) => ({ id, due: due(id), ...listOnly, blocked: at.blocked || blocked, mayClaim: (age: number) => ready(age) && !introShown() && wanted(id), holds: () => wanted(id) });
  const busy = (stage: string) => stage === 'open' || stage === 'claimed';
  const first = useLineReveal(reveal('simple_intro', false));
  // The deep one before the plain suggestion when both are for this browser; never two in one sitting.
  const deep = useLineReveal(reveal('deep_inbox', busy(first.stage)));
  const smart = useLineReveal(reveal('smart_suggest', busy(first.stage) || busy(deep.stage) || due('deep_inbox')));
  const shown = [first, deep, smart].find((r) => r.stage === 'open');
  useEffect(() => {
    if (shown) noteIntroShown();
  }, [shown]);
  const onMain = (choice: ListView) => {
    if (choice !== view) setView(choice);
    shown?.close();
  };
  const id = shown === first ? 'simple_intro' : shown === deep ? 'deep_inbox' : 'smart_suggest';
  const dialog = shown ? <SimpleIntroDialog kind={KIND_OF[id]} phone={input.phone} sections={input.sections} names={filter.names} onMain={onMain} onClose={shown.close} /> : null;
  return { busy: [first, deep, smart].some((r) => busy(r.stage)), dialog };
}
