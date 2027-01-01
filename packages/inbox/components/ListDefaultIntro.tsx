/**
 * The dialog about the list's default (`list_default` in shared/inbox/reveals.ts; the owner, 2026-12-29: "a new dialogue
 * that says this is the new default, explains how it works, this is the dialogue every user will get, but it should also
 * give every user the option to reuse smart groups"). Simple list and Smart groups side by side, each the person's own
 * threads in their look and theme. Under Simple list, what each tab keeps: pointing at one shows it in the picture, and
 * at rest the picture goes through them once. Escape and a click outside change nothing.
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import type { InboxListGroupId, InboxListRow, InboxListSection, InboxRankedThread } from '@plannotator/core/inbox-types';
import { formatCount } from '../format';
import { RowMarksScope } from '../letterMarks';
import { introFills, introGroups, introRows, type IntroTab } from '../listDefaultIntro';
import { RECENT_ACTIVITY_HOURS } from '../listFilterRecent';
import { listLookClasses, useListLook, type ListLook } from '../listLook';
import type { ListView } from '../listView';
import { LIST_VIEWS, PRIORITY_LABEL } from '../listViewSwitch';
import type { PriorityInfo } from '../priorityView/model';
import { soonMayClaim, useLineReveal, type LineRevealInput } from '../reveal';
import { prefersReducedMotion } from '../settle';
import { pageHeading } from './CodeReviewOffer';
import { GroupBand } from './GroupBand';
import { ListRow } from './InboxList';
import { Modal } from './Updates';
import '../listDefaultIntro.css';

type Choice = 'list' | 'smart';
const NAMES: Record<Choice, string> = { list: 'Simple list', smart: 'Smart groups' };
const shortOf = (key: IntroTab) => (key === 'all' ? 'All' : key === 'priority' ? PRIORITY_LABEL : LIST_VIEWS.find((view) => view.key === key)!.short);

const TAB_WORDS: Record<Exclude<IntroTab, 'all'>, string> = {
  priority: 'What you or your agents put first',
  recent: `What you did in the last ${RECENT_ACTIVITY_HOURS} hours`,
  notSeen: 'News you haven’t opened',
  done: 'Finished threads',
};
const GROUP_WORDS = [
  ['Waiting on you', 'An agent needs your answer'],
  ['New', 'News since you looked'],
  ['Sent', 'You answered, the agent is on it'],
  ['Quiet', 'Everything else, folded'],
] as const;

const TABS: readonly IntroTab[] = ['all', 'priority', 'recent', 'notSeen', 'done'];
const TOUR_START_MS = 1_600;
const TOUR_STEP_MS = 1_800;
const noop = () => {};

/** One of the person's own rows in a dialog's picture, in their look. */
export function PictureRow({ row, drawn, info, names, look, shape }: { row: InboxListRow; drawn: InboxListGroupId; info?: PriorityInfo; names: ReadonlyMap<string, string>; look: ListLook; shape: 'phone' | 'narrow' | 'wide' }) {
  return (
    <ListRow
      row={row}
      info={info}
      project={names.get(row.project.id) ?? row.project.name}
      away={false}
      drawn={drawn}
      shape={shape}
      filtered={look.hideProject}
      selected={false}
      lit={false}
      onOpen={noop}
      day=""
      menu={false}
      pinned={false}
      pill={look.highlight}
      compact={look.compact}
      noPreview={look.hidePreview}
      relative={look.relativeTime}
      titleFirst={look.titleFirst}
      pictured={look.projectPicture}
    />
  );
}

interface DialogProps {
  phone: boolean;
  view: ListView;
  sections: readonly InboxListSection[];
  /** The rows of `sections` the whole Inbox's list draws. */
  whole: (sections: readonly InboxListSection[]) => InboxListSection[];
  ranking?: readonly InboxRankedThread[];
  names: ReadonlyMap<string, string>;
  onPick: (view: Choice) => void;
  onClose: () => void;
}

export function ListDefaultIntro({ phone, view, sections: live, whole, ranking, names, onPick, onClose }: DialogProps) {
  // The threads as the dialog opened, so nothing moves in the pictures while it is read.
  const [sections] = useState(() => whole(live));
  const [now] = useState(() => Date.now());
  const [look] = useListLook();
  const [pick, setPick] = useState<Choice>(view === 'smart' ? 'smart' : 'list');
  const [tab, setTab] = useState<IntroTab>('all');
  const rows = useMemo(() => introRows(sections, tab, ranking, now), [sections, tab, ranking, now]);
  const groups = useMemo(() => introGroups(sections), [sections]);

  const touched = useRef(false);
  const show = (next: IntroTab) => {
    touched.current = true;
    setTab(next);
  };
  useEffect(() => {
    if (prefersReducedMotion()) return;
    const stops: IntroTab[] = [...TABS.filter((key) => key !== 'all' && introRows(sections, key, ranking, now).length > 0), 'all'];
    const timers = stops.map((key, i) => setTimeout(() => !touched.current && setTab(key), TOUR_START_MS + i * TOUR_STEP_MS));
    return () => timers.forEach(clearTimeout);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, as it opens.
  }, []);

  const drawRow = (row: InboxListRow, drawn: InboxListGroupId, info?: PriorityInfo) => <PictureRow key={row.thread_id} {...{ row, drawn, info, names, look }} shape={phone ? 'phone' : 'narrow'} />;
  const picture = (which: Choice) => (
    <div className="ib-ld-pic" aria-hidden="true" data-list-default-picture={which === 'list' ? tab : 'smart'}>
      <div className="ib-ld-frame" inert>
        <RowMarksScope look={look}>
          <section className={`ib-listcol${phone ? '' : ' ib-narrow'} ib-ld-list${look.hideProject ? ' ib-noproj' : ''}${listLookClasses(look)}`}>
            {which === 'list' && (
              <div className="ib-rview ib-vsw">
                <div className="ib-vsw-set">
                  {TABS.map((key) => (
                    <span key={key} className="ib-vsw-b" data-on={key === tab ? '' : undefined}>{shortOf(key)}</span>
                  ))}
                </div>
              </div>
            )}
            <div className="ib-lbody" key={which === 'list' ? tab : 'smart'}>
              {which === 'list' ? (
                <div className="ib-group">{rows.map((item) => drawRow(item.row, item.drawn, item.info))}</div>
              ) : (
                groups.map((group) => (
                  <div className="ib-group" key={group.id} data-section-id={group.id}>
                    <GroupBand open={group.rows.length > 0} onToggle={noop}>
                      {group.label} <span className="ib-n">{formatCount(group.count)}</span>
                    </GroupBand>
                    {group.rows.map((row) => drawRow(row, group.id))}
                  </div>
                ))
              )}
            </div>
          </section>
        </RowMarksScope>
      </div>
    </div>
  );

  // One tab stop, the arrow keys moving the pick, as a radio group's do.
  const choices = useRef<HTMLDivElement>(null);
  const arrow = (event: KeyboardEvent) => {
    if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp'].includes(event.key)) return;
    event.preventDefault();
    const next = pick === 'list' ? 'smart' : 'list';
    setPick(next);
    choices.current?.querySelector<HTMLElement>(`[data-list-default-pick="${next}"]`)?.focus();
  };
  const hover = (key: IntroTab) => (event: PointerEvent) => event.pointerType === 'mouse' && show(key);
  const tabWords = (
    <div className="ib-ld-how" data-of="list" onPointerLeave={hover('all')}>
      {TABS.map((key) =>
        key === 'all' ? null : (
          <button key={key} type="button" className="ib-ld-line" aria-pressed={tab === key} onPointerEnter={hover(key)} onFocus={() => show(key)} onBlur={() => show('all')} onClick={() => show(key)} data-list-default-tab={key}>
            <span>{shortOf(key)}</span>
            <span>{TAB_WORDS[key]}</span>
          </button>
        ),
      )}
    </div>
  );
  const groupWords = (
    <div className="ib-ld-how" data-of="smart">
      {GROUP_WORDS.map(([name, words]) => (
        <div key={name} className="ib-ld-line">
          <span>{name}</span>
          <span>{words}</span>
        </div>
      ))}
    </div>
  );
  return (
    <Modal labelledBy="ib-ld-title" describedBy="ib-ld-words" testId="list-default" onClose={onClose} ownKeys initialFocus="#ib-ld-title" fallbackFocus={pageHeading} className={`ib-ld${phone ? ' ib-ld-phone' : ''}`}>
      <div className="ib-ld-head">
        <h2 id="ib-ld-title" tabIndex={-1}>Your list has a new default</h2>
        <p id="ib-ld-words">Every thread in one list, newest first, with tabs to narrow it down. Smart groups is still here if you like it better. Switch any time in the list’s ⋮ menu.</p>
      </div>
      <div className="ib-ld-picks" role="radiogroup" aria-labelledby="ib-ld-title" ref={choices} onKeyDown={arrow}>
        {(['list', 'smart'] as const).map((which) => (
          <div key={which} className="ib-ld-pick" data-on={pick === which ? '' : undefined}>
            {picture(which)}
            <button type="button" role="radio" aria-checked={pick === which} tabIndex={pick === which ? 0 : -1} className="ib-ld-name" onClick={() => setPick(which)} data-list-default-pick={which}>
              <span className="ib-ld-dot" aria-hidden="true" />
              {NAMES[which]}
              {which === 'list' && <span className="ib-ld-now">New default</span>}
            </button>
          </div>
        ))}
      </div>
      <div className="ib-ld-hows">
        {(!phone || pick === 'list') && tabWords}
        {(!phone || pick === 'smart') && groupWords}
      </div>
      <div className="ib-ld-foot">
        {view === 'agents' && <button type="button" className="ib-btn" onClick={onClose} data-list-default="close">Keep Agents</button>}
        <button type="button" className="ib-btn ib-pri" onClick={() => onPick(pick)} data-list-default="main">{`${view === pick ? 'Keep' : 'Use'} ${NAMES[pick]}`}</button>
      </div>
    </Modal>
  );
}

export type RevealAt = Pick<LineRevealInput, 'blocked' | 'rows' | 'toast' | 'thread' | 'clear' | 'place' | 'heldBack'>;

interface RevealInput extends RevealAt, Omit<DialogProps, 'onPick' | 'onClose'> {
  /** The line has it next on this load. */
  due: boolean;
  listLoaded: boolean;
  firstRun: boolean;
  setView: (view: ListView) => void;
}

/** Registered with the line (reveal.ts `useLineReveal`), at the "themes" dialog's moment: 15 s into the page. */
export function useListDefaultIntro({ due, listLoaded, firstRun, setView, phone, view, sections, whole, ranking, names, ...at }: RevealInput) {
  const reveal = useLineReveal({ id: 'list_default', due, ...at, leaveCounts: () => false, atOnce: true, mayClaim: (pageAge) => soonMayClaim({ listLoaded, firstRun }, pageAge) && introFills(whole(sections)), holds: () => true });
  const onPick = (next: Choice) => {
    if (next !== view) setView(next);
    reveal.close();
  };
  return { stage: reveal.stage, dialog: reveal.stage === 'open' ? <ListDefaultIntro {...{ phone, view, sections, whole, ranking, names, onPick }} onClose={reveal.close} /> : null };
}
