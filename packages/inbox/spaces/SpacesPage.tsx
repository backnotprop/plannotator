/**
 * The Spaces page (`/spaces`, `/spaces/<pln_id>`): the spaces of this computer and of the linked ones, and one space
 * as hosted Spaces draws it, its state on the left and its tabs on the right (Overview, Thread), from the shared parts
 * in @plannotator/ui/components/space. A chunk of its own (SpacesRoute.tsx loads it while the window is idle), with
 * those parts' stylesheet. It needs no Inbox thread: a space made from one links back to it ("Open thread").
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { KindIcon, kindTone, type SpaceKind } from '@plannotator/ui/components/space/marks';
import { SpaceState } from '@plannotator/ui/components/space/SpaceState';
import { SpaceTabs, spaceTabPanelProps } from '@plannotator/ui/components/space/SpaceTabs';
import { SpaceOverview } from '@plannotator/ui/components/space/SpaceOverview';
import { SpaceThread, type SpaceComposer, type SpaceThreadFilter } from '@plannotator/ui/components/space/SpaceThread';
import { SpaceThreadIcon } from '@plannotator/ui/components/space/fileMarks';
import css from '@plannotator/ui/components/space/space.css?inline';
import type { PlanState } from '@plannotator/shared/inbox/spaces/fold';
import { Icon } from '../icons';
import { PhoneSidebarTrigger } from '../shell/sidebar';
import { listedRows, store, useRows, useSpace } from './spaceData';
import { SpaceQuestionCard, type AskedQuestion } from './spaceQuestion';
import type { SpaceEntry } from './spaceStore';
import { spacesApi } from './spacesApi';
import { SpaceFrame } from './spacesFrame';
import { threadGroups } from './spaceThreadGroups';
import { overviewView, stateView, threadDecisions } from './spaceView';

export { prepare } from './spaceData';

if (typeof document !== 'undefined' && !document.getElementById('ib-spc-styles')) {
  const style = document.createElement('style');
  style.id = 'ib-spc-styles';
  style.textContent = css;
  document.head.appendChild(style);
}

const TABS_KEY = 'plannotator-inbox-space-tabs';
type TabMemo = { active: 'overview' | 'thread'; filter: SpaceThreadFilter };
const tabsOf = (id: string): TabMemo => {
  try {
    const kept = (JSON.parse(sessionStorage.getItem(TABS_KEY) ?? '{}') as Record<string, TabMemo>)[id];
    if (kept) return kept;
  } catch {}
  return { active: 'overview', filter: 'all' };
};
const keepTabs = (id: string, memo: TabMemo) => {
  try {
    const all = JSON.parse(sessionStorage.getItem(TABS_KEY) ?? '{}') as Record<string, TabMemo>;
    delete all[id];
    const kept = Object.entries({ ...all, [id]: memo }).slice(-20);
    sessionStorage.setItem(TABS_KEY, JSON.stringify(Object.fromEntries(kept)));
  } catch {}
};

const draftWatchers = new Map<string, Set<() => void>>();
const draftKey = (id: string) => `plannotator-inbox-space-draft-${id}`;
// The unsent words survive leaving the tab and a reload (localStorage: this browser's own, never sent anywhere).
const draftStore = (id: string): SpaceComposer['draft'] => ({
  get: () => {
    try {
      return localStorage.getItem(draftKey(id)) ?? undefined;
    } catch {
      return undefined;
    }
  },
  set: (text) => {
    try {
      if (text) localStorage.setItem(draftKey(id), text);
      else localStorage.removeItem(draftKey(id));
    } catch {}
    for (const watcher of draftWatchers.get(id) ?? []) watcher();
  },
  subscribe: (watcher) => {
    const set = draftWatchers.get(id) ?? new Set();
    draftWatchers.set(id, set);
    set.add(watcher);
    return () => void set.delete(watcher);
  },
});

/** Parts drawn in the thread at first, and more with each "earlier". */
const SHOWN = 150;
/** The space opened from the list: its pane takes focus when it draws. */
let focusOnOpen: string | null = null;

function Thread({ id, entry, filter, onFilter }: { id: string; entry: SpaceEntry & { state: PlanState }; filter: SpaceThreadFilter; onFilter: (filter: SpaceThreadFilter) => void }) {
  const [shown, setShown] = useState(SHOWN);
  const { state, events, damaged, earlier } = entry;
  const groupsOf = useMemo(() => threadGroups(), []);
  // An open question is answered in its card (spaceQuestion.tsx), as the person's `question.answered`; not in a damaged space.
  const cardOf = useMemo(
    () => (damaged ? undefined : (question: AskedQuestion) => <SpaceQuestionCard key={question.questionId} question={question} onAnswer={(event) => spacesApi.post(id, event).then(() => void store.pull(id))} />),
    [id, damaged],
  );
  const { groups, more } = useMemo(() => groupsOf(events, state, filter === 'questions', cardOf, shown), [groupsOf, events, state, filter, cardOf, shown]);
  const decisions = useMemo(() => threadDecisions(state), [state]);
  const composer = useMemo<SpaceComposer | undefined>(
    () =>
      damaged
        ? undefined
        : {
            draft: draftStore(id),
            onSend: (text) =>
              spacesApi.post(id, { type: 'message.posted', text }).then(
                () => void store.pull(id),
                (cause: unknown) => (cause instanceof Error ? cause.message : 'Not sent.'),
              ),
          },
    [id, damaged],
  );
  const loadEarlier = async () => {
    if (!more) await store.loadEarlier(id);
    setShown((n) => n + SHOWN);
  };
  return (
    <SpaceThread
      filter={filter}
      onFilter={onFilter}
      counts={{ questions: Object.keys(state.questions).length, decisions: decisions.length }}
      groups={groups}
      decisions={decisions}
      earlier={more || earlier > 0 ? { key: `${shown}:${earlier}`, onLoad: loadEarlier } : undefined}
      composer={composer}
      onOpenFile={() => {}}
      onOpenAttachment={() => {}}
    />
  );
}

function Space({ id, entry, onOpenThread }: { id: string; entry: SpaceEntry & { state: PlanState }; onOpenThread: (threadId: string) => void }) {
  const [tabs, setTabs] = useState(() => tabsOf(id));
  const { state } = entry;
  const pane = useRef<HTMLElement>(null);
  useEffect(() => {
    if (focusOnOpen !== id) return;
    focusOnOpen = null;
    pane.current?.focus({ preventScroll: true });
  }, [id]);
  const show = (memo: TabMemo) => {
    setTabs(memo);
    keepTabs(id, memo);
  };
  const damaged = entry.damaged !== null;
  // A damaged log takes no writes (`space_damaged`): the state's own warning note says so, and the composer and cards go.
  const view = useMemo(() => ({ ...stateView(state, new Date()), ...(damaged ? { statusNote: { text: 'This space’s record is damaged, so it takes no changes', warn: true } } : {}) }), [state, damaged]);
  const overview = useMemo(() => overviewView(state, new Date()), [state]);
  return (
    <div className="ib-spc" data-space-page={id}>
      <section ref={pane} tabIndex={-1} className="ib-spc-state" aria-label={state.title || 'Untitled'}>
        <div className="ib-phead ib-spc-head">
          <PhoneSidebarTrigger />
          {entry.origin && (
            <button type="button" className="ib-spc-open" onClick={() => onOpenThread(entry.origin!)} data-space-thread="">
              Open thread
              <Icon name="arrowUpRight" />
            </button>
          )}
        </div>
        <div className="ib-spc-scroll">
          <SpaceState space={view} />
        </div>
      </section>
      <section className="ib-spc-side">
        <div className="ib-phead ib-spc-head ib-spc-tabs">
          <SpaceTabs
            idPrefix={`space-${id}`}
            tabs={[
              { key: 'overview', label: 'Overview' },
              { key: 'thread', label: 'Thread', icon: <SpaceThreadIcon />, closable: true },
            ].filter((tab) => tab.key === 'overview' || tabs.active === 'thread')}
            active={tabs.active}
            onOpen={(key) => show({ ...tabs, active: key === 'thread' ? 'thread' : 'overview' })}
            onClose={() => show({ ...tabs, active: 'overview' })}
          />
        </div>
        {tabs.active === 'overview' ? (
          <div {...spaceTabPanelProps(`space-${id}`, 'overview')} className="ib-spc-body ib-spc-scroll">
            <SpaceOverview overview={overview} onOpenThread={(filter) => show({ active: 'thread', filter })} onOpenFile={() => {}} onOpenArtifact={() => {}} />
          </div>
        ) : (
          <div {...spaceTabPanelProps(`space-${id}`, 'thread')} className="ib-spc-body ib-spc-thread">
            <Thread id={id} entry={entry} filter={tabs.filter} onFilter={(filter) => show({ ...tabs, filter })} />
          </div>
        )}
      </section>
    </div>
  );
}

function SpacesList({ open, onOpen }: { open: string | null; onOpen: (id: string) => void }) {
  const { rows: list, error } = useRows();
  return (
    <>
      <div className="ib-spc-list" aria-busy={list === null && !error ? true : undefined}>
        <div className="ib-lhead ib-spc-head">
          <PhoneSidebarTrigger />
          <h1>Spaces</h1>
        </div>
        {error && <p className="ib-spc-quiet">Spaces could not be read.</p>}
        <ul className="ib-spc-rows">
          {(list ?? []).map((row) => (
            <li key={row.id}>
              <button
                type="button"
                className={`ib-spc-row${row.id === open ? ' ib-on' : ''}`}
                aria-current={row.id === open ? 'page' : undefined}
                onClick={() => {
                  focusOnOpen = row.id;
                  onOpen(row.id);
                }}
              >
                <KindIcon kind={row.kind as SpaceKind} tone={kindTone({ stage: row.stage, needsYou: row.stage === 'waiting', agents: 0 })} />
                <span className="ib-spc-title">{row.title || 'Untitled'}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="ib-spc-none">Nothing open</div>
    </>
  );
}

export default function SpacesPage({ id, onOpen, onOpenThread }: { id: string | null; onOpen: (id: string) => void; onOpenThread: (threadId: string) => void }) {
  return id ? <SpaceOrList id={id} onOpen={onOpen} onOpenThread={onOpenThread} /> : <SpacesList open={null} onOpen={onOpen} />;
}

function SpaceOrList({ id, onOpen, onOpenThread }: { id: string; onOpen: (id: string) => void; onOpenThread: (threadId: string) => void }) {
  const entry = useSpace(id);
  if (entry?.state) return <Space key={id} id={id} entry={entry as SpaceEntry & { state: PlanState }} onOpenThread={onOpenThread} />;
  // Not read yet: the list stays (opened from it, the row marked) until the space can draw, then swaps in one frame;
  // with no list drawn yet (a reload at /spaces/<id>), the space's own frame and its heads.
  if (entry?.error || listedRows() !== null) return <SpacesList open={id} onOpen={onOpen} />;
  return <SpaceFrame />;
}
