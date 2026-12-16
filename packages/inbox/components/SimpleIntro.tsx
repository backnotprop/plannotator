/**
 * Simple list's two one-time dialogs (simpleIntro.ts): "You're on Simple list" and "A lot of threads?", in the view
 * choice's frame (`.ib-lvc`, ListViewIntro.tsx) with its pictures of the views (the fixed demo, viewChoiceDemo.ts).
 * Two layouts while the owner chooses (`introPictures`): pictures of the views beside the words, or words alone with the
 * views named. No keyboard shortcut; Escape and a click outside change nothing.
 */
import { useMemo } from 'react';
import { inboxApi } from '../api';
import { Icon } from '../icons';
import { EXPERIMENTAL_MARK, type ListView } from '../listView';
import { LIST_VIEWS, switchListView, useViewsOn, type ListViewKey } from '../listViewSwitch';
import { useLineReveal, REVEAL_TIMES, type LineRevealInput } from '../reveal';
import { deepInboxWanted, introPictures, openThreadCount, simpleIntroWanted } from '../simpleIntro';
import type { InboxListSection } from '@plannotator/core/inbox-types';
import type { ListFilterSource } from './ListFilter';
import { Thumb } from './ListViewIntro';
import { Modal } from './Updates';
import { viewChoiceDemo } from './viewChoiceDemo';

/** The words (the owner's intent, 2026-12-16): plain and short. */
export const SIMPLE_INTRO_WORDS = {
  title: 'You’re on Simple list',
  lead: 'Every thread in one list, newest first, like email.',
  groups: 'There’s also an experimental way to group what needs you on top. It can get a little chaotic.',
  note: 'You can switch any time in the ⋮ menu.',
  simple: 'Simple list',
  simpleLine: 'Every thread, newest first, like email.',
  smart: 'Smart groups',
  smartLine: 'Puts what needs you on top. It can get a little chaotic.',
  inUse: 'In use',
  stay: 'Keep Simple list',
  try: 'Try Smart groups',
} as const;

export const DEEP_INBOX_WORDS = {
  title: 'A lot of threads?',
  lead: 'If it’s getting overwhelming, try Simple list with one of these views.',
  leadOnSimple: 'If it’s getting overwhelming, try one of these views.',
  simpleLine: 'Every thread, newest first, like email.',
  views: { recent: 'Threads you acted in, newest first.', notSeen: 'Only what you haven’t looked at yet.', sent: 'Threads you wrote in, by your last message.' } as Record<ListViewKey, string>,
  note: 'They’re under the filter, any time.',
  useSimple: 'Use Simple list',
  notNow: 'Not now',
} as const;

/** "You're on Simple list": stay (the main way on) or try the groups. */
export function SimpleIntroDialog({ phone, pictures, onStay, onTry, onClose }: { phone: boolean; pictures: boolean; onStay: () => void; onTry: () => void; onClose: () => void }) {
  const w = SIMPLE_INTRO_WORDS;
  const demo = useMemo(() => viewChoiceDemo(), []);
  return (
    <Modal labelledBy="ib-sli-title" describedBy="ib-sli-note" testId="simple-intro" onClose={onClose} ownKeys initialFocus="#ib-sli-title" className={`ib-lvc ib-sli${pictures ? '' : ' ib-sli-words'}${phone ? ' ib-lvc-phone' : ''}`}>
      <div className="ib-lvc-head">
        <h2 id="ib-sli-title" tabIndex={-1}>{w.title}</h2>
        {pictures ? (
          <p id="ib-sli-note">{w.note}</p>
        ) : (
          <>
            <p id="ib-sli-note">{w.lead} {w.groups}</p>
            <p>{w.note}</p>
          </>
        )}
      </div>
      {pictures ? (
        <div className="ib-lvc-choices ib-sli-two" role="group" aria-labelledby="ib-sli-title">
          {(['simple', 'smart'] as const).map((key) => (
            <div key={key} className="ib-lvc-col">
              <Thumb choice={key} demo={demo} />
              <span className="ib-lvc-name" id={`ib-sli-${key}`}>
                {key === 'simple' ? w.simple : w.smart}
                <span className={`ib-lvc-tag${key === 'simple' ? ' ib-lvc-inuse' : ''}`}>{key === 'simple' ? w.inUse : EXPERIMENTAL_MARK}</span>
              </span>
              <span className="ib-lvc-line">{key === 'simple' ? w.simpleLine : w.smartLine}</span>
              <button type="button" className={`ib-btn ib-lvc-pick${key === 'simple' ? ' ib-pri' : ''}`} onClick={key === 'simple' ? onStay : onTry} data-simple-intro={key === 'simple' ? 'stay' : 'try'}>
                {key === 'simple' ? w.stay : w.try}
              </button>
            </div>
          ))}
        </div>
      ) : (
        <div className="ib-sli-foot">
          <button type="button" className="ib-btn" onClick={onTry} data-simple-intro="try">{w.try}</button>
          <button type="button" className="ib-btn ib-pri" onClick={onStay} data-simple-intro="stay">{w.stay}</button>
        </div>
      )}
    </Modal>
  );
}

/**
 * "A lot of threads?": Simple list with Recent activity, Not seen or Last sent. Each button does what it names at once:
 * Use Simple list, or a view (on another view, Simple list with it). Someone on Simple list hears only of the views.
 */
export function DeepInboxDialog({ phone, pictures, onSimple, current, onView, onClose }: { phone: boolean; pictures: boolean; current: ListView; onSimple: () => void; onView: (key: ListViewKey) => void; onClose: () => void }) {
  const w = DEEP_INBOX_WORDS;
  const onSimpleNow = current === 'list';
  const demo = useMemo(() => viewChoiceDemo(), []);
  const lead = onSimpleNow ? w.leadOnSimple : w.lead;
  const views = (
    <div className="ib-dpi-views" role="group" aria-labelledby="ib-dpi-title">
      {LIST_VIEWS.map((v) => (
        <button key={v.key} type="button" className="ib-dpi-view" onClick={() => onView(v.key)} data-deep-inbox-view={v.key}>
          <Icon name={v.icon} />
          <span className="ib-dpi-vname">{v.label}</span>
          <span className="ib-dpi-vline">{w.views[v.key]}</span>
        </button>
      ))}
    </div>
  );
  return (
    <Modal labelledBy="ib-dpi-title" describedBy="ib-dpi-lead" testId="deep-inbox" onClose={onClose} ownKeys initialFocus="#ib-dpi-title" className={`ib-lvc ib-dpi${pictures ? '' : ' ib-sli-words'}${onSimpleNow ? ' ib-dpi-simple' : ''}${phone ? ' ib-lvc-phone' : ''}`}>
      <div className="ib-lvc-head">
        <h2 id="ib-dpi-title" tabIndex={-1}>{w.title}</h2>
        <p id="ib-dpi-lead">{pictures ? lead : <WordsLead lead={lead} onView={onView} />}</p>
      </div>
      {pictures ? (
        <div className="ib-lvc-choices ib-dpi-well">
          {!onSimpleNow && (
            <div className="ib-lvc-col">
              <Thumb choice="simple" demo={demo} />
              <span className="ib-lvc-name">{SIMPLE_INTRO_WORDS.simple}</span>
              <span className="ib-lvc-line">{w.simpleLine}</span>
              <button type="button" className="ib-btn ib-lvc-pick ib-pri" onClick={onSimple} data-deep-inbox-simple="">{w.useSimple}</button>
            </div>
          )}
          {views}
        </div>
      ) : (
        <div className="ib-sli-foot">
          <button type="button" className="ib-btn" onClick={onClose} data-deep-inbox-close="">{w.notNow}</button>
          {!onSimpleNow && <button type="button" className="ib-btn ib-pri" onClick={onSimple} data-deep-inbox-simple="">{w.useSimple}</button>}
        </div>
      )}
    </Modal>
  );
}

/** Words alone: the lead, then the views named, each name a button that turns it on. */
function WordsLead({ lead, onView }: { lead: string; onView: (key: ListViewKey) => void }) {
  return (
    <>
      {lead}
      <span className="ib-dpi-named">
        {LIST_VIEWS.map((v) => (
          <span key={v.key} className="ib-dpi-nrow">
            <button type="button" className="ib-dpi-link" onClick={() => onView(v.key)} data-deep-inbox-view={v.key}>{v.label}</button>
            <span className="ib-dpi-vline">{DEEP_INBOX_WORDS.views[v.key]}</span>
          </span>
        ))}
      </span>
    </>
  );
}

type RevealAt = Pick<LineRevealInput, 'blocked' | 'rows' | 'toast' | 'thread' | 'clear' | 'place' | 'heldBack'>;

/**
 * Both dialogs, registered with the line (reveal.ts `useLineReveal`): armed from `reveal.next` or `reveal.ahead`, back
 * on the list from a thread or the page idle with no thread open, 60 s into the page, the list loaded and not the
 * first-run screen. "You're on Simple list" goes first; "A lot of threads?" waits while it is due here.
 */
export function useSimpleIntros(input: { latch: { next: string | null; ahead: readonly string[] } | null; at: RevealAt; idle: boolean; firstRun: boolean; phone: boolean; view: ListView; setView: (view: ListView) => void; sections: readonly InboxListSection[]; filter: ListFilterSource }) {
  const { latch, at, firstRun, view, setView, filter } = input;
  const due = (id: string) => latch?.next === id || (latch?.ahead.includes(id) ?? false);
  const open = useMemo(() => openThreadCount(input.sections), [input.sections]);
  const on = useViewsOn(filter);
  const listOnly = { ...at, clear: at.clear && at.thread === null, idle: input.idle, idleCounts: (thread: string | null) => thread === null, leaveCounts: (_v: unknown, _n: number, _r: unknown, next: string | null) => next === null };
  const ready = (pageAge: number) => latch !== null && !firstRun && pageAge >= REVEAL_TIMES.pageAgeMs;
  const simpleDue = due('simple_intro') && simpleIntroWanted();
  const simple = useLineReveal({ id: 'simple_intro', due: simpleDue, ...listOnly, mayClaim: (age) => ready(age) && simpleIntroWanted(), holds: () => simpleIntroWanted() });
  const simpleBusy = simple.stage === 'open' || simple.stage === 'claimed';
  const deep = useLineReveal({ id: 'deep_inbox', due: due('deep_inbox'), ...listOnly, blocked: at.blocked || simpleDue || simpleBusy, mayClaim: (age) => ready(age) && deepInboxWanted(open), holds: () => deepInboxWanted(open) });
  const pictures = introPictures();
  const pickView = (key: ListViewKey) => {
    if (view !== 'list') setView('list');
    if (!on[key]) switchListView(key, filter, on);
    deep.close();
  };
  const dialog =
    simple.stage === 'open' ? (
      <SimpleIntroDialog phone={input.phone} pictures={pictures} onStay={() => { setView('list'); simple.close(); }} onTry={() => { setView('grouped'); simple.close(); }} onClose={simple.close} />
    ) : deep.stage === 'open' ? (
      <DeepInboxDialog phone={input.phone} pictures={pictures} current={view} onSimple={() => { setView('list'); deep.close(); }} onView={pickView} onClose={() => { void inboxApi.revealNotNow('deep_inbox'); deep.close(); }} />
    ) : null;
  return { busy: simpleBusy || deep.stage === 'open' || deep.stage === 'claimed', dialog };
}
