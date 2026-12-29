/**
 * The list's filter in its header (the owner, 2026-11-08: "it needs to be the classic filter icon and nothing else in
 * the header under any state. A number badge can show and the filter icon can change color. That's all I want."; the
 * rule is listFilter.ts).
 *
 * - The header holds the filter icon (three lines narrowing) alone, at every width. With picks it takes the accent
 *   colour and a small count in its corner (`CountBadge`, the PRs button's size): one per ticked pick (one of the list's
 *   views on, Not seen included: the colour alone). No tokens, no line over the list: what is picked is read in the menu.
 * - Resting the mouse on it opens a short list of the list's views (ViewPeekMenu.tsx); a click opens the menu.
 * - The menu (Base UI's: arrows, Home/End, type-ahead, Escape and Tab close, focus back to the funnel): first, alone,
 *   the row that opens Filter by typing (`TITLE_FILTER_LABEL`, the search mark, no count; it closes the menu and the
 *   field under the header takes focus: TitleFilter.tsx), then the list's three views, one choice (listViewSwitch.ts):
 *   Not seen (only the rows drawn bold; its count), Recent activity (the cursor mark, not Updated's clock; no count) and
 *   Last sent (no count); each ticked while on, a pick closes the menu and switches, the one on goes back to every
 *   thread; then Updated (Today, Last 7 days, Last 30 days, Custom range…), Agent (several; only
 *   with two agents or more), Swarm threads (one row, the Swarm mark; only while Swarm is on and a thread in the list
 *   has a swarm), Routine (Routine threads, Other threads; only while Routines are on and a routine's thread
 *   is in the list), Pull request (Open, Draft, Merged, Closed, Has a PR, No PR, several; only once a thread in the list has a PR), Tag (several, each
 *   with the `#` mark; only once a tag holds a thread in the list, never on a tag's own list), then Project last, since the
 *   sidebar already narrows by project (each project, several; only on the Inbox page and with two projects or
 *   more). Each row shows how many threads it would leave and a tick when picked, then "Clear filters". It stays open while picking. A phone draws it as the bottom
 *   sheet titled "Filter".
 * - Custom range… opens a small panel by the funnel: From, To, Apply; with a range set, Clear takes it off.
 * - Long lists: an Agent, Tag or Project section of more than 8 rows gets its own find field under its heading and a
 *   list of about seven rows that scrolls inside the menu, its picks above that scroll (ListFilterSections.tsx, the
 *   rule listFilterSearch.ts). Typing narrows that section only. Nothing sits at the menu's top; a short section, and
 *   the menu's type-ahead, are as they always were. The menu keeps one width while a section has a field.
 * - Nothing matches: `ListFilterEmpty` in the list's body, "No threads match" and Clear filters.
 *
 * ⌘F / Ctrl+F in the list opens Filter by typing's field without the menu (shortcuts/findKey.ts).
 */
import { memo, useCallback, useEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { Menu } from '@base-ui/react/menu';
import { Popover } from '@base-ui/react/popover';
import { compareProjectNames } from '@plannotator/core/inbox-project-labels';
import { INBOX_RECENT_ACTIVITY_HOURS, type InboxListRow } from '@plannotator/core/inbox-types';
import { HostMark, Icon } from '../icons';
import { Tip } from './Tip';
import { RefMarkIcon } from '../board/RefMark';
import { TagIcon } from './InitiativePeek';
import { CountBadge } from './CountBadge';
import { SwarmGlyph } from '../swarm/SwarmBadge';
import { useSwarmSwitch } from '../swarm/swarmOn';
import { useThreadTags } from '../threadTags';
import { toggledTagPick, withLiveTagPicks } from '../listFilterTags';
import { routineIdsOf, useRoutineThreads } from '../listFilterRoutines';
import { useSentViewShown } from '../listSentView';
import { sectionIsLong } from '../listFilterSearch';
import { TITLE_FILTER_LABEL, filterRowsByTitle } from '../listTitleFilter';
import { openTitleFilter, useTitleFilterTextWhen } from '../listTitleFilterStore';
import { noteTravelFrom } from './titleFilterMotion';
import { monthDay } from '../format';
import { useShortcutScope } from '@plannotator/ui/shortcuts';
import { findKeyIs, useFindKeyPanes } from '../shortcuts/findKey';
import { inboxListShortcuts } from '../shortcuts/list.shortcuts';
import { FilterMenuRows, rowKeyToField, type FilterSection } from './ListFilterSections';
import { LIST_VIEWS, PRIORITY_LABEL, anyViewOn, priorityOffered, switchListView, useViewsOn, type ListViewKey, VIEW_CHIPS_LABEL, setViewChipsShown, useViewChipsShown } from '../listViewSwitch';
import { ViewPeekMenu } from './ViewPeekMenu';
import { focusVisible, useViewPeek } from './useViewPeek';
export { useTitleFilterList } from './TitleFilter';

const titleFieldNear = (el: Element | null) => el?.closest('.ib-listcol')?.querySelector<HTMLInputElement>('[data-title-filter-input]') ?? null;
/** Shows Filter by typing's field in the list `el` is in, and gives it the focus. */
function openTitleField(el: Element | null, place: string) {
  const list = el?.closest('.ib-listcol')?.querySelector<HTMLElement>('.ib-lbody');
  flushSync(() => openTitleFilter(list?.scrollTop ?? 0, place));
  titleFieldNear(el)?.focus({ preventScroll: true });
}
export { ListViewSaid } from './ListViewSaid';
export { ViewSwitchBar } from './ViewSwitchBar';
import {
  NO_LIST_FILTER,
  PULL_OPTIONS,
  ROUTINE_OPTIONS,
  UPDATED_OPTIONS,
  rowNotSeen,
  rowPullStates,
  type PullPick,
  type RoutinePick,
  agentHost,
  appliedFilter,
  countWhere,
  localDay,
  pickCount,
  rowAgentNames,
  toggled,
  type ListFilter,
} from '../listFilter';
import { menuCounts, type MenuCounts } from '../listFilterCounts';
import { useSuperOn } from '../super/superOn';
import { SuperEmpty, useLoneSuper } from '../super/SuperEmpty';

/** The header's icon: three lines narrowing (Lucide's `list-filter`, ISC; the owner's pick on #2921, 2026-11-08). */
export function FilterGlyph({ size }: { size: number }) {
  return (
    <svg className="ib-ic" viewBox="0 0 24 24" style={{ width: size, height: size }} aria-hidden="true" focusable="false">
      <path d="M3 6h18M7 12h10M10 18h4" />
    </svg>
  );
}

export interface ListFilterSource {
  /** The rows the list holds before the filter (its project, machine and away cuts applied): the menu's counts. */
  rows: readonly InboxListRow[];
  /** In the Done list, the rows outside it: what Not seen counts there. */
  elsewhere?: readonly InboxListRow[];
  /** A project's page (the sidebar's project): no Project group, and its picks step aside. */
  scoped: boolean;
  /** The window's project names by id. */
  names: ReadonlyMap<string, string>;
  filter: ListFilter;
  onChange: (next: ListFilter) => void;
  /** Something is in this list's Priority, the filter's picks aside: Priority is offered (listViewSwitch.ts `priorityOffered`). */
  inPriority?: boolean;
  /** Which list this is (the sidebar's view): Filter by typing's close puts back the scroll of this list only. */
  place?: string;
}

/** The same source, field by field: App hands a new object on every draw of the window. */
const sameSource = (a: ListFilterSource, b: ListFilterSource) => a.rows === b.rows && a.elsewhere === b.elsewhere && a.scoped === b.scoped && a.names === b.names && a.filter === b.filter && a.onChange === b.onChange && a.inPriority === b.inPriority && a.place === b.place;

function usePortal(anchor: RefObject<HTMLElement | null>) {
  const [portal, setPortal] = useState<HTMLElement | null>(null);
  useEffect(() => setPortal(anchor.current?.closest<HTMLElement>('.pn-inbox') ?? null), [anchor]);
  return portal;
}

const DAY_WORDS = { format: (d: Date) => monthDay(d) };
/** A range in words: "Oct 20 – Nov 1". */
export function rangeWords(range: { from: string; to: string }): string {
  const [a, b] = range.from <= range.to ? [range.from, range.to] : [range.to, range.from];
  const at = (day: string) => {
    const [y, m, d] = day.split('-').map(Number);
    return DAY_WORDS.format(new Date(y!, m! - 1, d!));
  };
  return a === b ? at(a) : `${at(a)} – ${at(b)}`;
}

/**
 * Memoized on the source's fields (`sameSource`): typing in Filter by typing's field redraws the list, and a draw of
 * the window that changes none of them hands an equal source, so the menu's counts are not worked out again. While the
 * menu is open they count what the typed words leave.
 */
export const ListFilterButton = memo(function ListFilterButton({ source, phone }: { source: ListFilterSource; phone: boolean }) {
  const { rows, scoped, names, onChange } = source;
  const [open, setOpen] = useState(false);
  // The rows the counts read: those the typed words leave. The choices offered stay those of every row, so narrowing
  // by title never takes away a group whose pick is on.
  const typed = useTitleFilterTextWhen(open);
  const counted = useMemo(() => filterRowsByTitle(rows, typed), [rows, typed]);
  // Tags (approval "inbox-thread-tags", step 2): the window's, read with the rows' own rule (`rowTags`).
  const host = useThreadTags();
  const tagScoped = !!host?.listed;
  // Routines: off, the Routine picks step aside; not read yet, they still count in the badge; the group shows once read.
  const routineThreads = useRoutineThreads();
  const isRoutine = routineThreads.state === 'ready' ? routineThreads.test : null;
  const routinesOn = routineThreads.state !== 'off';
  const liveTags = host?.tags ?? null;
  // Super threads: a saved pick steps aside until the switch reads on, then applies (no reload).
  const superOn = useSuperOn();
  const routineIds = routineIdsOf(routineThreads);
  const filter = useMemo(() => withLiveTagPicks(appliedFilter(source.filter, scoped, tagScoped, routinesOn, superOn, routineIds), liveTags), [source.filter, scoped, tagScoped, routinesOn, superOn, routineIds, liveTags]);
  // A row's tags as the Tag group reads them: its own and its project's (projectTags.ts).
  const tagsOf = host?.filterTags ?? host?.rowTags;
  const routineTest = isRoutine ?? undefined;
  const custom = filter.updated !== null && typeof filter.updated !== 'string' ? filter.updated : null;
  // The menu's counts (listFilterCounts.ts): one pass over the rows, and only while the menu is open (its rows are
  // drawn only then). Each open counts afresh, so Today and the last N days read the clock of that open.
  const fresh = useMemo(() => (open ? menuCounts(counted, filter, Date.now(), custom, tagsOf, routineTest) : null), [open, counted, filter, custom, tagsOf, routineTest]);
  // Closing, the menu still draws while it leaves: with the counts it had.
  const kept = useRef<MenuCounts | null>(null);
  if (fresh) kept.current = fresh;
  const counts = fresh ?? kept.current;
  const [rangeOpen, setRangeOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  // Filter by typing's row: the menu closes and the field takes focus. Drawn and focused inside the click, so a phone
  // raises its keyboard; the menu's close then gives focus to the field, not back to the funnel.
  const toField = useRef(false);
  const fieldOf = () => titleFieldNear(trigger.current);
  const openField = () => {
    toField.current = true;
    // The row flies to the field's place (titleFilterMotion.ts), from the menu or from a phone's sheet.
    const row = (portal ?? document).querySelector<HTMLElement>('[data-list-filter-menu] [data-list-filter-title]');
    noteTravelFrom(row);
    if (row) row.style.visibility = 'hidden';
    setOpen(false);
    openTitleField(trigger.current, source.place ?? '');
  };
  useFindKeyPanes();
  useShortcutScope({
    scope: inboxListShortcuts,
    handlers: {
      filter: {
        when: (event) => findKeyIs(event, trigger.current?.closest('.ib-listcol')),
        handle: () => openTitleField(trigger.current, source.place ?? ''),
      },
    },
  });
  const finalFocus = useCallback(() => {
    if (!toField.current) return true;
    toField.current = false;
    return fieldOf() ?? true;
  }, []);
  // The funnel sits outside the menu (a detached trigger), so the menu can gain or lose its search without the funnel
  // being drawn again.
  const [handle] = useState(() => Menu.createHandle());
  const portal = usePortal(trigger);
  // The badge's count: the picks, Not seen aside. Not seen is one of the list's views (listViewSwitch.ts), shown by the
  // bar above the list; a view on gives the funnel the accent colour alone. Clear filters still clears it (`picked`).
  const picked = pickCount(filter);
  const count = picked - (filter.notSeen ? 1 : 0);
  const views = useViewsOn(source);
  const chipsShown = useViewChipsShown();
  // As the menu opened: no row comes or goes under the pointer while it shows.
  const priorityRow = useRef({ open: false, offered: false });
  if (priorityRow.current.open !== open) priorityRow.current = { open, offered: open ? priorityOffered(source, views) : priorityRow.current.offered };
  // The funnel's hover list (ViewPeekMenu.tsx): a mouse on a desktop; never over the whole menu or its range panel.
  const peek = useViewPeek(!phone, open || rangeOpen);
  const switchTo = (key: ListViewKey) => () => switchListView(key, source, views);
  // Not seen's count, drawn by the menu's row and by the hover list: the menu's one pass while the menu is open; while
  // only the hover list is open (the menu closed, so no pass), counted for it alone.
  const peekUnseen = useMemo(() => (peek.open && !fresh ? countWhere(counted, filter, Date.now(), 'notSeen', rowNotSeen, tagsOf, routineTest) : null), [peek.open, fresh, counted, filter, tagsOf, routineTest]);
  const unseen = fresh?.notSeen ?? peekUnseen ?? counts?.notSeen ?? 0;

  // The projects offered: those in the list, then any picked one it no longer holds (so it can be unticked).
  const projects = useMemo(() => {
    const seen = new Map<string, string>();
    for (const row of rows) if (!seen.has(row.project.id)) seen.set(row.project.id, names.get(row.project.id) ?? row.project.name);
    for (const id of source.filter.projects) if (!seen.has(id)) seen.set(id, names.get(id) ?? 'Project');
    return [...seen].map(([id, name]) => ({ id, name })).sort((a, b) => compareProjectNames(a.name, b.name));
  }, [rows, names, source.filter.projects]);
  const agents = useMemo(() => {
    const seen = new Map<string, string | null>();
    for (const row of rows) for (const name of rowAgentNames(row)) if (!seen.has(name)) seen.set(name, agentHost(row, name));
    for (const name of source.filter.agents) if (!seen.has(name)) seen.set(name, null);
    return [...seen].map(([name, host]) => ({ name, host })).sort((a, b) => a.name.localeCompare(b.name));
  }, [rows, source.filter.agents]);

  // The tags offered: those holding a thread in the list, and any picked one (so it can be unticked); oldest first.
  const tags = useMemo(() => {
    if (!host || tagScoped) return [];
    const held = new Set(rows.flatMap((row) => (tagsOf ?? ((r: InboxListRow) => r.tags ?? []))(row)));
    return host.tags.filter((tag) => held.has(tag.id) || filter.tags.includes(tag.id));
  }, [host, tagScoped, rows, tagsOf, filter.tags]);

  const showProjects = !scoped && projects.length > 1;
  const showAgents = agents.length > 1;
  const set = (next: Partial<ListFilter>) => onChange({ ...source.filter, ...next });
  // The view on says so in the funnel's name, as its accent colour shows it ("Filter, Not seen on, 2 active").
  const viewOn = LIST_VIEWS.find((v) => views[v.key])?.label ?? (views.priority ? PRIORITY_LABEL : undefined);
  const said = [viewOn && `${viewOn} on`, count > 0 && `${count} active`].filter(Boolean);
  const name = ['Filter', ...said].join(', ');

  // Offered once a thread here has a PR, and while a pick of it is remembered (so it can be unticked).
  const pulls = source.filter.pulls.length > 0 || rows.some((row) => rowPullStates(row).length > 0);
  const swarmOn = useSwarmSwitch();
  const swarm = source.filter.swarm === true || (swarmOn && rows.some((row) => row.swarm === true));
  // Offered while Routines are on, once a routine's thread is in the list, and while a pick of it is remembered.
  const routines = isRoutine !== null && (source.filter.routines.length > 0 || rows.some((row) => isRoutine(row)));

  // The menu as data, in its order (the owner, 2026-11-08): what the sidebar cannot do first, Project last (the sidebar
  // has its own). Not seen first: what every row shows, bold or not. A long Agent, Tag or Project section
  // gets its own find field (`find`, ListFilterSections.tsx).
  const sections: FilterSection[] = [
    {
      // Filter by typing: alone, first; it opens something, as Custom range… does (no count, no tick).
      id: 'title',
      title: null,
      rows: [{ key: 'title', label: TITLE_FILTER_LABEL, on: false, count: null, onToggle: openField, mark: <Icon name="search" />, data: { 'data-list-filter-title': '' }, opens: TITLE_FILTER_LABEL.replace('…', '') }],
    },
    {
      id: 'notSeen',
      title: null,
      // The list's three views, one choice (listViewSwitch.ts): ticked while on; a pick closes the menu and turns that
      // one on and the others off, or, on the one already on, goes back to the whole list. Recent activity and Last
      // sent have no count (a view, not a pick: listRecentView.ts, listSentView.ts).
      rows: [
        { key: 'notSeen', label: 'Not seen', on: views.notSeen, count: unseen, closes: true, onToggle: switchTo('notSeen'), mark: <Icon name="envelope" />, data: { 'data-list-filter-not-seen': '' } },
        { key: 'recent', label: 'Recent activity', on: views.recent, count: null, closes: true, onToggle: switchTo('recent'), mark: <Icon name="clickHere" />, data: { 'data-list-filter-recent': '' } },
        { key: 'done', label: 'Done', on: views.done, count: null, closes: true, onToggle: switchTo('done'), mark: <Icon name="checkCircle" />, data: { 'data-list-filter-done': '' } },
        { key: 'sent', label: 'Last sent', on: views.sent, count: null, closes: true, onToggle: switchTo('sent'), mark: <Icon name="send" />, data: { 'data-list-filter-sent': '' } },
        ...(priorityRow.current.offered
          ? [{ key: 'priority', label: PRIORITY_LABEL, on: views.priority, count: null, closes: true, onToggle: switchTo('priority'), mark: <Icon name="toTop" />, data: { 'data-list-filter-priority': '' } }]
          : []),
      ],
    },
    {
      id: 'updated',
      title: 'Updated',
      rows: [
        ...UPDATED_OPTIONS.map((o) => ({
          key: o.value,
          label: o.label,
          on: filter.updated === o.value,
          count: counts?.updated.get(o.value) ?? 0,
          onToggle: () => set({ updated: filter.updated === o.value ? null : o.value }),
          mark: <Icon name="clock" />,
          data: { 'data-list-filter-updated': o.value },
        })),
        {
          key: 'range',
          label: custom ? rangeWords(custom) : 'Custom range…',
          on: custom !== null,
          count: custom ? (counts?.updated.get('range') ?? 0) : null,
          onToggle: () => {
            setOpen(false);
            requestAnimationFrame(() => setRangeOpen(true));
          },
          mark: <Icon name="clock" />,
          data: { 'data-list-filter-updated': 'range' },
          opens: 'Custom range',
        },
      ],
    },
    {
      id: 'agents',
      title: 'Agent',
      find: { words: 'Find an agent', none: (query) => `No agents match “${query}”` },
      rows: showAgents
        ? agents.map((a) => ({
            key: a.name,
            label: a.name,
            on: filter.agents.includes(a.name),
            count: counts?.agents.get(a.name) ?? 0,
            onToggle: () => set({ agents: toggled(source.filter.agents, a.name) }),
            mark: (
              <span className="ib-lflt-host" aria-hidden="true">
                <HostMark host={a.host} />
              </span>
            ),
            data: { 'data-list-filter-agent': a.name },
          }))
        : [],
    },
    {
      id: 'swarm',
      title: null,
      rows: swarm
        ? [{ key: 'swarm', label: 'Swarm threads', on: filter.swarm === true, count: counts?.swarm ?? 0, onToggle: () => set({ swarm: !source.filter.swarm }), mark: <SwarmGlyph size={16} />, data: { 'data-list-filter-swarm': '' } }]
        : [],
    },
    {
      id: 'routines',
      title: 'Routine',
      rows: routines
        ? ROUTINE_OPTIONS.map((o) => ({
            key: o.value,
            label: o.label,
            on: filter.routines.includes(o.value),
            count: counts?.routines[o.value] ?? 0,
            onToggle: () => set({ routines: toggled(source.filter.routines, o.value) as RoutinePick[] }),
            mark: <Icon name={o.value === 'routine' ? 'scheduled' : 'minus'} />,
            data: { 'data-list-filter-routine': o.value },
          }))
        : [],
    },
    {
      id: 'pulls',
      title: 'Pull request',
      rows: pulls
        ? PULL_OPTIONS.map((o) => ({
            key: o.value,
            label: o.label,
            on: filter.pulls.includes(o.value),
            count: counts?.pulls.get(o.value) ?? 0,
            onToggle: () => set({ pulls: toggled(source.filter.pulls, o.value) as PullPick[] }),
            mark: o.value === 'none' ? <Icon name="minus" /> : <RefMarkIcon kind="pr" state={o.value === 'any' ? 'unknown' : o.value} size={16} />,
            data: { 'data-list-filter-pull': o.value },
          }))
        : [],
    },
    {
      id: 'tags',
      title: 'Tag',
      find: { words: 'Find a tag', none: (query) => `No tags match “${query}”` },
      rows: tags.map((tag) => ({
        key: tag.id,
        label: tag.name,
        on: filter.tags.includes(tag.id),
        count: counts?.tags.get(tag.id) ?? 0,
        onToggle: () => set({ tags: toggledTagPick(source.filter.tags, tag, host?.tags ?? []) }),
        mark: <TagIcon className="ib-ic" />,
        data: { 'data-list-filter-tag': tag.id },
      })),
    },
    {
      id: 'projects',
      title: 'Project',
      find: { words: 'Find a project', none: (query) => `No projects match “${query}”` },
      rows: showProjects
        ? projects.map((p) => ({
            key: p.id,
            label: p.name,
            on: filter.projects.includes(p.id),
            count: counts?.projects.get(p.id) ?? 0,
            onToggle: () => set({ projects: toggled(source.filter.projects, p.id) }),
            mark: <Icon name="folder" />,
            data: { 'data-list-filter-project': p.id },
          }))
        : [],
    },
    {
      // The chips above the list (ViewSwitchBar.tsx): ticked while shown.
      id: 'chips',
      title: null,
      rows: [{ key: 'chips', label: VIEW_CHIPS_LABEL, on: chipsShown, count: null, onToggle: () => setViewChipsShown(!chipsShown), mark: <Icon name="eye" />, data: { 'data-list-filter-chips': '' } }],
    },
  ];

  // The sections drawn long (their own field and scroll); fixed while the menu is open, so a list that changes under
  // an open menu never swaps a section's look out from under the person.
  const longNow = sections
    .filter((s) => s.find && sectionIsLong(s.rows.length))
    .map((s) => s.id)
    .join(' ');
  const [longIds, setLongIds] = useState(longNow);
  if (!open && longIds !== longNow) setLongIds(longNow);
  const clear = picked > 0 ? () => onChange(clearedFrom(source.filter, scoped, tagScoped)) : null;

  return (
    <>
      {/* On a desktop a resting mouse opens the hover list, which names what a click opens ("More filters…"), so the
          tooltip is the keyboard's only: the two never show together. */}
      <Tip content={['Filter', ...said].join(' · ')} when={phone ? undefined : focusVisible}>
        <Menu.Trigger handle={handle} ref={trigger} className="ib-lflt" aria-label={name} data-set={count > 0 || views.sent || (!chipsShown && anyViewOn(views)) ? '' : undefined} data-list-filter="" {...peek.funnel}>
          <span className="ib-lflt-g ib-cnt-host">
            <FilterGlyph size={phone ? 20 : 16} />
            {count > 0 && <CountBadge count={count} data={{ 'data-list-filter-count': '' }} />}
          </span>
        </Menu.Trigger>
      </Tip>
      {!phone && <ViewPeekMenu source={source} anchor={trigger} portal={portal} peek={peek} unseen={unseen} onMore={() => setOpen(true)} />}
      <FilterMenu handle={handle} open={open} onOpenChange={setOpen} phone={phone} portal={portal} longIds={longIds} sections={sections} onClear={clear} finalFocus={finalFocus} />
      <RangePanel key={rangeOpen ? 'open' : 'shut'} open={rangeOpen} onOpenChange={setRangeOpen} anchor={trigger} portal={portal} phone={phone} start={custom} onApply={(range) => set({ updated: range })} onClear={() => set({ updated: null })} />
    </>
  );
}, (a, b) => a.phone === b.phone && sameSource(a.source, b.source));

/**
 * The menu itself. Its rows (ListFilterSections.tsx) are drawn only while it is open, and the words typed in a long
 * section's field live there, so typing redraws only the menu: the rows and their counts are worked out by
 * `ListFilterButton`, which typing does not redraw.
 */
function FilterMenu({
  handle,
  open,
  onOpenChange,
  phone,
  portal,
  longIds,
  sections,
  onClear,
  finalFocus,
}: {
  handle: ReturnType<typeof Menu.createHandle>;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  phone: boolean;
  portal: HTMLElement | null;
  /** The long sections' ids, space-separated (fixed while the menu is open). */
  longIds: string;
  sections: readonly FilterSection[];
  /** Clear filters; null: nothing is picked, no row. */
  onClear: (() => void) | null;
  /** Where focus goes as the menu closes: the funnel, or Filter by typing's field after its row. */
  finalFocus: () => true | HTMLElement;
}) {
  const long = useMemo(() => new Set(longIds.split(' ').filter(Boolean)), [longIds]);
  const fields = long.size > 0 ? '' : undefined;
  // A field has focus: the pointer only hovers rows then (Base UI's hover would move focus from the field to the row).
  const [typing, setTyping] = useState(false);
  if (!open && typing) setTyping(false);
  const popup = useRef<HTMLDivElement>(null);
  // Base UI puts focus on the popup's first tabbable element as it opens. After a click or a tap no row is tabbable
  // yet, so that was a long section's field (its line drawn as focused, the pointer's hover off, a phone's keyboard
  // rising): the popup itself takes focus instead, as in a menu with no field. Any other open (Enter, Space, ↓, which
  // Base UI may report as '') is Base UI's as always: its highlighted first row.
  const POINTER_OPENS = ['mouse', 'touch', 'pen'];
  const initialFocus = { initialFocus: (type: string) => (POINTER_OPENS.includes(type) ? (popup.current ?? true) : true) };

  return (
    <Menu.Root handle={handle} open={open} onOpenChange={onOpenChange} modal={phone} highlightItemOnHover={!typing}>
      <Menu.Portal container={portal ?? undefined}>
        {phone && <Menu.Backdrop className="ib-pm-scrim" />}
        <Menu.Positioner className="ib-pm-pos" side="bottom" align="end" sideOffset={6} data-phone={phone ? '' : undefined} data-list-filter-fields={fields}>
          <Menu.Popup
            ref={popup}
            // `initialFocus` is absent from Base UI 1.9.0's public types (MenuPopup still passes it on); if an upgrade
            // drops it, tests/e2e/inbox-filter-section-fields.spec.ts fails (a click open focusing a field).
            {...initialFocus}
            className="ib-pm ib-pc-menu ib-lflt-menu"
            aria-label="Filter"
            finalFocus={finalFocus}
            onKeyDown={rowKeyToField}
            data-list-filter-menu=""
            data-list-filter-fields={fields}
            data-list-filter-typing={typing ? '' : undefined}
          >
            <div className="ib-pm-title" aria-hidden="true">
              Filter
            </div>
            <FilterMenuRows sections={sections} long={long} onClear={onClear} phone={phone} onTyping={setTyping} />
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}

/**
 * Clear filters: every pick that applies here. On a project's page that is all but the Project picks, on a tag's
 * list all but the Tag picks: they stepped aside there and come back on Inbox.
 */
export function clearedFrom(filter: ListFilter, scoped: boolean, tagScoped = false): ListFilter {
  const kept = filter.priority || filter.done ? { ...NO_LIST_FILTER, ...(filter.done ? { done: true } : { priority: true }), viewIn: filter.viewIn } : NO_LIST_FILTER;
  if (!scoped && !tagScoped) return kept;
  return { ...kept, ...(scoped ? { projects: filter.projects } : {}), ...(tagScoped ? { tags: filter.tags } : {}) };
}

function RangePanel({
  open,
  onOpenChange,
  anchor,
  portal,
  phone,
  start,
  onApply,
  onClear,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  anchor: RefObject<HTMLButtonElement | null>;
  portal: HTMLElement | null;
  phone: boolean;
  start: { from: string; to: string } | null;
  onApply: (range: { from: string; to: string }) => void;
  onClear: () => void;
}) {
  const today = localDay(Date.now());
  const [from, setFrom] = useState(start?.from ?? localDay(Date.now() - 13 * 86_400_000));
  const [to, setTo] = useState(start?.to ?? today);
  const ok = !!from && !!to;
  return (
    <Popover.Root open={open} onOpenChange={onOpenChange} modal={phone}>
      <Popover.Portal container={portal ?? undefined}>
        {phone && <Popover.Backdrop className="ib-pm-scrim" />}
        <Popover.Positioner className="ib-tidy-pos" anchor={anchor} side="bottom" align="end" sideOffset={6} data-phone={phone ? '' : undefined}>
          <Popover.Popup className="ib-tidy ib-lflt-range" aria-label="Custom range" finalFocus={anchor} data-list-filter-range="">
            <form
              onSubmit={(event) => {
                event.preventDefault();
                if (!ok) return;
                onApply(from <= to ? { from, to } : { from: to, to: from });
                onOpenChange(false);
              }}
            >
              <div className="ib-lflt-range-h">Updated between</div>
              <div className="ib-lflt-range-days">
                <label>
                  <span>From</span>
                  <input type="date" value={from} max={to || today} onChange={(e) => setFrom(e.target.value)} required data-list-filter-from="" />
                </label>
                <label>
                  <span>To</span>
                  <input type="date" value={to} min={from || undefined} onChange={(e) => setTo(e.target.value)} required data-list-filter-to="" />
                </label>
              </div>
              <div className="ib-lflt-range-act">
                {start && (
                  <button
                    type="button"
                    className="ib-btn ib-ghost ib-lflt-range-clear"
                    onClick={() => {
                      onClear();
                      onOpenChange(false);
                    }}
                    data-list-filter-range-clear=""
                  >
                    Clear
                  </button>
                )}
                <button type="button" className="ib-btn ib-ghost" onClick={() => onOpenChange(false)}>
                  Cancel
                </button>
                <button type="submit" className="ib-btn ib-pri" disabled={!ok} data-list-filter-apply="">
                  Apply
                </button>
              </div>
            </form>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * Nothing the filter keeps: in the list's body, never the header. Clear filters puts focus back on the funnel. One
 * super thread picked alone (its sidebar row): its own empty state, with its Settings (super/SuperEmpty.tsx).
 */
export function ListFilterEmpty({ onClear }: { onClear: () => void }) {
  const lone = useLoneSuper();
  if (lone) return <SuperEmpty id={lone} />;
  return (
    <div className="ib-empty-list ib-lflt-empty" data-list-filter-empty="">
      <b>No threads match</b>
      <button
        type="button"
        className="ib-btn"
        onClick={(event) => {
          const column = event.currentTarget.closest('.ib-listcol');
          onClear();
          requestAnimationFrame(() => column?.querySelector<HTMLElement>('[data-list-filter]')?.focus());
        }}
        data-list-filter-empty-clear=""
      >
        Clear filters
      </button>
    </div>
  );
}

/** Priority with nothing in it. */
export function PriorityViewEmpty() {
  return (
    <div className="ib-empty-list" data-priority-view-empty="">
      Nothing in Priority. Add a thread from its menu.
    </div>
  );
}

export function DoneViewEmpty() {
  return (
    <div className="ib-empty-list" data-done-view-empty="">
      Nothing in Done. Threads come here when you move them, or once their pull requests are merged or closed.
    </div>
  );
}

/** Recent activity's view (listRecentView.ts) or Last sent's (listSentView.ts) with no thread to show: one line in the list's own empty style. */
export function RecentViewEmpty() {
  const sent = useSentViewShown();
  return sent ? (
    <div className="ib-empty-list" data-sent-view-empty="">
      Nothing sent yet.
    </div>
  ) : (
    <div className="ib-empty-list" data-recent-view-empty="">
      Nothing you acted in during the last {INBOX_RECENT_ACTIVITY_HOURS} hours.
    </div>
  );
}
