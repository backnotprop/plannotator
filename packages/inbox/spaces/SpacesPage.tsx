/**
 * The Spaces page (`#spaces`, `#spaces=<pln_id>`): this computer's spaces, and one space as hosted Spaces draws it, its
 * state on the left and its tabs on the right (Overview, Thread), from the shared parts in
 * @plannotator/ui/components/space. A chunk of its own (SpacesRoute.tsx loads it while the window is idle). It needs
 * no Inbox thread: a space made from one links back to it ("Open thread").
 */
import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';
import { KindIcon, kindTone, type SpaceKind } from '@plannotator/ui/components/space/marks';
import { SpaceState } from '@plannotator/ui/components/space/SpaceState';
import { SpaceTabs, spaceTabPanelProps } from '@plannotator/ui/components/space/SpaceTabs';
import { SpaceOverview } from '@plannotator/ui/components/space/SpaceOverview';
import { SpaceThread, type SpaceComposer, type SpaceThreadFilter, type SpaceThreadGroup } from '@plannotator/ui/components/space/SpaceThread';
import { SpaceThreadIcon } from '@plannotator/ui/components/space/fileMarks';
import type { PlanState, Recorded } from '@plannotator/shared/inbox/spaces/fold';
import { Icon } from '../icons';
import { SidebarTrigger } from '../shell/sidebar';
import { newUuid } from '../uuid';
import { onSpacesHeard } from './spaceEvents';
import { ActorFace } from './spaceMarks';
import { SpaceQuestionCard, type AskedQuestion } from './spaceQuestion';
import { createSpaceStore, type SpaceEntry } from './spaceStore';
import { spacesApi, type SpaceRow } from './spacesApi';
import { clock, nameOf, overviewView, partsOf, stateView, threadDecisions } from './spaceView';

const store = createSpaceStore((id, since) => spacesApi.read(id, since));
let rows: SpaceRow[] | null = null;
let rowsError = false;
const rowWatchers = new Set<() => void>();
const readRows = () =>
  spacesApi.list().then(
    (list) => {
      rows = list;
      rowsError = false;
    },
    () => {
      rowsError = rows === null;
    },
  ).finally(() => {
    for (const watcher of rowWatchers) watcher();
  });
onSpacesHeard((heard) => {
  store.heard(heard);
  if (rowWatchers.size > 0) void readRows();
});

function useRows(): { rows: SpaceRow[] | null; error: boolean } {
  const subscribe = useCallback((watcher: () => void) => {
    rowWatchers.add(watcher);
    void readRows();
    return () => void rowWatchers.delete(watcher);
  }, []);
  useSyncExternalStore(subscribe, () => rows);
  return { rows, error: rowsError };
}

function useSpace(id: string): SpaceEntry | undefined {
  const subscribe = useCallback((watcher: () => void) => store.watch(id, watcher), [id]);
  return useSyncExternalStore(subscribe, () => store.get(id));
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

const PAGE = 150;

/** One author's run of events, within 10 minutes; a day label where the day changes. */
function groupsOf(events: readonly Recorded[], state: PlanState, questionsOnly: boolean, cardOf?: (q: AskedQuestion) => ReactNode): SpaceThreadGroup[] {
  const now = new Date();
  const groups: SpaceThreadGroup[] = [];
  let last: { by: string; at: number; day: string } | null = null;
  for (const recorded of events) {
    const parts = partsOf(recorded, state, cardOf).filter((part) => !questionsOnly || part.kind === 'question');
    if (parts.length === 0) continue;
    const at = new Date(recorded.at);
    const dayWord = at.toDateString() === now.toDateString() ? 'Today' : at.toLocaleDateString([], { month: 'short', day: 'numeric' });
    const head = groups[groups.length - 1];
    if (head && last && last.by === recorded.by.id && last.day === dayWord && at.getTime() - last.at < 600_000) {
      groups[groups.length - 1] = { ...head, parts: [...head.parts, ...parts], seqs: `${head.seqs} ${recorded.seq}` };
    } else {
      const name = nameOf(recorded.by);
      groups.push({ key: String(recorded.seq), avatar: <ActorFace actor={recorded.by} name={name} />, name, time: clock(recorded.at), at: recorded.at, day: last?.day === dayWord ? undefined : dayWord, seqs: String(recorded.seq), parts });
    }
    last = { by: recorded.by.id, at: at.getTime(), day: dayWord };
  }
  return groups;
}

function Space({ id, entry, onOpenThread }: { id: string; entry: SpaceEntry & { state: PlanState }; onOpenThread: (threadId: string) => void }) {
  const [tabs, setTabs] = useState(() => tabsOf(id));
  const [shown, setShown] = useState(PAGE);
  const { state, events } = entry;
  const show = (memo: TabMemo) => {
    setTabs(memo);
    keepTabs(id, memo);
  };
  const view = useMemo(() => stateView(state, new Date()), [state]);
  const overview = useMemo(() => overviewView(state, new Date()), [state]);
  const decisions = useMemo(() => threadDecisions(state), [state]);
  // An open question is answered in its card (spaceQuestion.tsx), as the person's `question.answered`; not in a damaged space.
  const cardOf = useMemo(
    () =>
      entry.damaged
        ? undefined
        : (question: AskedQuestion) => <SpaceQuestionCard key={question.questionId} question={question} onAnswer={(event) => spacesApi.post(id, event, newUuid()).then(() => void store.pull(id))} />,
    [id, entry.damaged],
  );
  const allGroups = useMemo(() => groupsOf(events, state, tabs.filter === 'questions', cardOf), [events, state, tabs.filter, cardOf]);
  const groups = allGroups.length > shown ? allGroups.slice(-shown) : allGroups;
  const questions = Object.keys(state.questions).length;
  const composer = useMemo<SpaceComposer | undefined>(
    () =>
      entry.damaged
        ? undefined
        : {
            draft: draftStore(id),
            onSend: (text) =>
              spacesApi.post(id, { type: 'message.posted', text }, newUuid()).then(
                () => void store.pull(id),
                (cause: unknown) => (cause instanceof Error ? cause.message : 'Not sent.'),
              ),
          },
    [id, entry.damaged],
  );
  return (
    <div className="ib-spc" data-space-page={id}>
      <section className="ib-spc-state" aria-label={state.title || 'Untitled'}>
        <div className="ib-spc-head">
          <SidebarTrigger />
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
        <div className="ib-spc-head ib-spc-tabs">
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
        <div {...spaceTabPanelProps(`space-${id}`, 'overview')} hidden={tabs.active !== 'overview'} className="ib-spc-body ib-spc-scroll">
          <SpaceOverview overview={overview} onOpenThread={(filter) => show({ active: 'thread', filter })} onOpenFile={() => {}} onOpenArtifact={() => {}} />
        </div>
        <div {...spaceTabPanelProps(`space-${id}`, 'thread')} hidden={tabs.active !== 'thread'} className="ib-spc-body ib-spc-thread">
          <SpaceThread
            filter={tabs.filter}
            onFilter={(filter) => show({ ...tabs, filter })}
            counts={{ questions, decisions: decisions.length }}
            groups={groups}
            decisions={decisions}
            earlier={allGroups.length > shown ? { key: shown, onLoad: async () => setShown((n) => n + PAGE) } : undefined}
            composer={composer}
            onOpenFile={() => {}}
            onOpenAttachment={() => {}}
          />
        </div>
      </section>
    </div>
  );
}

function SpacesList({ open, onOpen }: { open: string | null; onOpen: (id: string) => void }) {
  const { rows: list, error } = useRows();
  return (
    <>
      <div className="ib-spc-list" aria-busy={list === null && !error ? true : undefined}>
        <div className="ib-spc-head">
          <SidebarTrigger />
          <h1 className="ib-spc-h">Spaces</h1>
        </div>
        {error && <p className="ib-spc-quiet">Spaces could not be read.</p>}
        <ul className="ib-spc-rows">
          {(list ?? []).map((row) => (
            <li key={row.id}>
              <button type="button" className={`ib-spc-row${row.id === open ? ' ib-on' : ''}`} aria-current={row.id === open ? 'page' : undefined} onClick={() => onOpen(row.id)}>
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
  // with no list drawn yet (a reload at /spaces/<id>), the panes' ground.
  if (entry?.error || rows !== null) return <SpacesList open={id} onOpen={onOpen} />;
  return <div className="ib-spc" aria-busy="true" data-space-page={id} />;
}
