/**
 * Simple list's one-time dialogs (simpleIntro.ts): "You're on Simple list" for a new Inbox, "Try Simple list?" for
 * someone on Smart groups, and "A lot of threads?" at more than 100 open threads on Smart groups. Each shows the
 * person's own list, live and shrunk, in the theme they use (`PreviewList`, the real rows), never a drawing.
 *
 * BRANCH ONLY: three designs for the owner's pick (`introLook`); the two not picked go.
 *  - A "The outcome": one picture, what the main button gives; the deep one's views a short list beside it.
 *  - B "Pick by picture": the choices are the pictures themselves; the main button does what is picked.
 *  - C "A note by the list": a small card in the corner, no backdrop; the deep one's views go straight on.
 * One main button and one quiet one. Escape and a click outside change nothing. No keyboard shortcut.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Icon } from '../icons';
import { readListLook } from '../listLook';
import { chosenListView, EXPERIMENTAL_MARK, setListStart, type ListView } from '../listView';
import { LIST_VIEWS, switchListView, useViewsOn, type ListViewKey } from '../listViewSwitch';
import { useLineReveal, REVEAL_TIMES, type LineRevealInput } from '../reveal';
import { introLook, introShown, noteIntroShown, openThreadCount, previewRows, simpleIntroFor, type IntroLook, type ListStart, type PreviewKind, type PreviewRows, type SimpleIntroId } from '../simpleIntro';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import type { ListFilterSource } from './ListFilter';
import { PreviewList } from './ListLookIntro';
import { Modal } from './Updates';
import '../simpleIntro.css';

type Kind = 'first' | 'smart' | 'deep';
const KIND_OF: Record<SimpleIntroId, Kind> = { simple_intro: 'first', smart_suggest: 'smart', deep_inbox: 'deep' };

export const SIMPLE_INTRO_WORDS = {
  first: {
    title: 'You’re on Simple list',
    line: 'Every thread in one list, newest first, like email.',
    other: 'There’s also Smart groups, an experimental way to put what needs you on top. It can get a little chaotic.',
    main: 'Keep Simple list',
    quiet: 'Try Smart groups',
  },
  smart: {
    title: 'Try Simple list?',
    line: 'Smart groups is experimental and can get a little chaotic. Simple list shows every thread newest first, like email.',
    main: 'Try Simple list',
    quiet: 'Not now',
  },
  deep: {
    title: 'A lot of threads?',
    line: 'If it’s getting overwhelming, try Simple list with one of these.',
    main: 'Use',
    quiet: 'Not now',
  },
  simple: 'Simple list',
  smartName: 'Smart groups',
  simpleLine: 'Every thread, newest first.',
  smartLine: 'What needs you on top.',
  now: 'Now',
  views: { recent: 'Threads you acted in, newest first.', notSeen: 'Only what you haven’t looked at yet.', sent: 'Threads you wrote in, by your last message.' } as Record<ListViewKey, string>,
  threads: (n: number) => (n === 1 ? '1 thread' : `${n} threads`),
} as const;
const W = SIMPLE_INTRO_WORDS;

/** The person's list, live: the real rows in their look and theme, shrunk to fit the picture. */
function Live({ rows, names, phone, tall }: { rows: PreviewRows; names: ReadonlyMap<string, string>; phone: boolean; tall?: boolean }) {
  const look = useMemo(() => readListLook(), []);
  return (
    <span className={`ib-sx-pic${tall ? ' ib-sx-tall' : ''}`} aria-hidden="true">
      <span className="ib-sx-frame" inert>
        <PreviewList groups={rows.groups} flat={rows.flat} projectNames={names} look={look} phone={phone} head={false} />
      </span>
    </span>
  );
}

interface DialogProps {
  kind: Kind;
  look: IntroLook;
  phone: boolean;
  sections: readonly InboxListSection[];
  names: ReadonlyMap<string, string>;
  /** The main button: `view` is the deep one's pick (null: Simple list alone). */
  onMain: (choice: 'list' | 'grouped', view: ListViewKey | null) => void;
  onClose: () => void;
}

/** The three designs of one dialog (`look`). */
export function SimpleIntroDialog(props: DialogProps) {
  const { kind, look, phone, sections, names } = props;
  const now = useMemo(() => Date.now(), []);
  const rowsOf = useMemo(() => {
    const cache = new Map<PreviewKind, PreviewRows>();
    return (k: PreviewKind) => cache.get(k) ?? cache.set(k, previewRows(sections, k, now)).get(k)!;
  }, [sections, now]);
  // The deep one starts on the view that holds the most of the person's threads, so the picture is never empty.
  const [pick, setPick] = useState<ListViewKey>(() => LIST_VIEWS.reduce((best, v) => (rowsOf(v.key).count > rowsOf(best).count ? v.key : best), LIST_VIEWS[0]!.key));
  // Version B: the picture picked (the view the main button turns on).
  const [pickView, setPickView] = useState<'list' | 'grouped'>('list');
  const words = W[kind];
  const id = `ib-sx-${kind}`;
  const main = () => props.onMain(kind === 'first' ? (look === 'b' ? pickView : 'list') : look === 'b' && kind === 'smart' ? pickView : 'list', kind === 'deep' ? pick : null);
  const quiet = () => (kind === 'first' && look !== 'b' ? props.onMain('grouped', null) : props.onClose());
  const mainLabel =
    kind === 'deep' ? `${W.deep.main} ${LIST_VIEWS.find((v) => v.key === pick)!.label}` : look === 'b' ? (pickView === 'list' ? (kind === 'first' ? W.first.main : W.smart.main) : kind === 'first' ? 'Use Smart groups' : 'Keep Smart groups') : words.main;
  const quietLabel = kind === 'first' && look === 'b' ? 'Not now' : words.quiet;
  const head = (
    <div className="ib-sx-head">
      <h2 id={`${id}-title`} tabIndex={-1}>{words.title}</h2>
      <p id={`${id}-line`}>
        {words.line}
        {kind === 'first' && <> {W.first.other}</>}
      </p>
    </div>
  );
  const foot = (
    <div className="ib-sx-foot">
      <button type="button" className="ib-btn" onClick={quiet} data-simple-intro="quiet">{quietLabel}</button>
      <button type="button" className="ib-btn ib-pri" onClick={main} data-simple-intro="main">{mainLabel}</button>
    </div>
  );
  const options = (
    <div className="ib-sx-opts" role="radiogroup" aria-labelledby={`${id}-title`}>
      {LIST_VIEWS.map((v) => (
        <button key={v.key} type="button" role="radio" aria-checked={pick === v.key} className="ib-sx-opt" data-on={pick === v.key ? '' : undefined} onClick={() => setPick(v.key)} data-deep-inbox-view={v.key}>
          <span className="ib-sx-dot" aria-hidden="true" />
          <span className="ib-sx-oname">{v.label} <span className="ib-sx-n">{W.threads(rowsOf(v.key).count)}</span></span>
          <span className="ib-sx-oline">{W.views[v.key]}</span>
        </button>
      ))}
    </div>
  );

  if (look === 'c') {
    return (
      <NoteCard id={id} kind={kind} phone={phone} onClose={props.onClose}>
        <Live rows={rowsOf(kind === 'deep' ? pick : 'simple')} names={names} phone={false} />
        {head}
        {kind === 'deep' && (
          <div className="ib-sx-straight" role="group" aria-labelledby={`${id}-title`}>
            {LIST_VIEWS.map((v) => (
              <button key={v.key} type="button" className="ib-sx-go" onClick={() => props.onMain('list', v.key)} onPointerEnter={() => setPick(v.key)} onFocus={() => setPick(v.key)} data-deep-inbox-view={v.key}>
                <Icon name={v.icon} size={15} />
                <span className="ib-sx-oname">{v.label}</span>
                <span className="ib-sx-n">{rowsOf(v.key).count}</span>
              </button>
            ))}
          </div>
        )}
        <div className="ib-sx-foot">
          <button type="button" className="ib-btn" onClick={kind === 'first' ? () => props.onMain('grouped', null) : props.onClose} data-simple-intro="quiet">{words.quiet}</button>
          <button type="button" className="ib-btn ib-pri" onClick={() => props.onMain('list', null)} data-simple-intro="main">{kind === 'deep' ? 'Use Simple list' : words.main}</button>
        </div>
      </NoteCard>
    );
  }

  const body =
    look === 'a' ? (
      kind === 'deep' ? (
        <div className="ib-sx-split">
          {options}
          <Live rows={rowsOf(pick)} names={names} phone={false} tall />
        </div>
      ) : (
        <figure className="ib-sx-one">
          <Live rows={rowsOf('simple')} names={names} phone={false} tall />
          <figcaption>
            {W.simple} <span className="ib-sx-n">{W.threads(rowsOf('simple').count)}, newest first</span>
          </figcaption>
        </figure>
      )
    ) : kind === 'deep' ? (
      <div className="ib-sx-pics ib-sx-three" role="radiogroup" aria-labelledby={`${id}-title`}>
        {LIST_VIEWS.map((v) => (
          <button key={v.key} type="button" role="radio" aria-checked={pick === v.key} className="ib-sx-pick" data-on={pick === v.key ? '' : undefined} onClick={() => setPick(v.key)} data-deep-inbox-view={v.key}>
            <Live rows={rowsOf(v.key)} names={names} phone={false} />
            <span className="ib-sx-oname"><span className="ib-sx-dot" aria-hidden="true" />{v.label} <span className="ib-sx-n">{rowsOf(v.key).count}</span></span>
            <span className="ib-sx-oline">{W.views[v.key]}</span>
          </button>
        ))}
      </div>
    ) : (
      <div className="ib-sx-pics" role="radiogroup" aria-labelledby={`${id}-title`}>
        {(kind === 'first' ? (['list', 'grouped'] as const) : (['grouped', 'list'] as const)).map((view) => (
          <button key={view} type="button" role="radio" aria-checked={pickView === view} className="ib-sx-pick" data-on={pickView === view ? '' : undefined} onClick={() => setPickView(view)} data-simple-intro-view={view}>
            <Live rows={rowsOf(view === 'list' ? 'simple' : 'smart')} names={names} phone={false} />
            <span className="ib-sx-oname">
              <span className="ib-sx-dot" aria-hidden="true" />
              {view === 'list' ? W.simple : W.smartName}
              {view === 'grouped' && <span className="ib-chip ib-sx-chip">{EXPERIMENTAL_MARK}</span>}
              {((kind === 'first' && view === 'list') || (kind === 'smart' && view === 'grouped')) && <span className="ib-sx-n">{W.now}</span>}
            </span>
            <span className="ib-sx-oline">{view === 'list' ? W.simpleLine : W.smartLine}</span>
          </button>
        ))}
      </div>
    );
  return (
    <Modal labelledBy={`${id}-title`} describedBy={`${id}-line`} testId={kind === 'deep' ? 'deep-inbox' : 'simple-intro'} onClose={props.onClose} ownKeys initialFocus={`#${id}-title`} className={`ib-sx ib-sx-${look} ib-sx-k-${kind}${phone ? ' ib-sx-phone' : ''}`}>
      {head}
      {body}
      {foot}
    </Modal>
  );
}

/** Version C's card: in the corner by the list, no backdrop; Escape closes it. */
function NoteCard({ id, kind, phone, onClose, children }: { id: string; kind: Kind; phone: boolean; onClose: () => void; children: ReactNode }) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    document.getElementById(`${id}-title`)?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [id, onClose]);
  return (
    <div role="dialog" aria-labelledby={`${id}-title`} aria-describedby={`${id}-line`} className={`ib-sx ib-sx-c ib-sx-k-${kind}${phone ? ' ib-sx-phone' : ''}`} data-dialog={kind === 'deep' ? 'deep-inbox' : 'simple-intro'}>
      {children}
    </div>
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
  const on = useViewsOn(filter);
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
  const onMain = (choice: 'list' | 'grouped', key: ListViewKey | null) => {
    if (choice !== view) setView(choice);
    if (key && !on[key]) switchListView(key, filter, on);
    shown?.close();
  };
  const id = shown === first ? 'simple_intro' : shown === deep ? 'deep_inbox' : 'smart_suggest';
  const dialog = shown ? <SimpleIntroDialog kind={KIND_OF[id]} look={introLook()} phone={input.phone} sections={input.sections} names={filter.names} onMain={onMain} onClose={shown.close} /> : null;
  return { busy: [first, deep, smart].some((r) => busy(r.stage)), dialog };
}
