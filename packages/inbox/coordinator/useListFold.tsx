/**
 * The Inbox list's coordinator rows (listFold.ts), wired for InboxList.tsx: with the `coordinator` switch on and a
 * coordinator holding threads the list shows, in the grouped view with no words typed in Filter by typing, each
 * coordinator's threads fold into its one row. Anything else (the switch off, no coordinator, List, Agents, a typed
 * filter, a search) draws the list exactly as it is: the same groups, the same rows.
 *
 * Folded or unfolded is this browser's own choice per coordinator, kept as the Agents view keeps its agents
 * (agentsView/folds.ts: the same cookie, the newest choices kept), folded until the person unfolds it; the tour keeps
 * nothing.
 */
import { useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxListGroupId, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { liveCount } from '../components/rowParts';
import type { PhoneRowMount } from '../components/phoneRowMount';
import { showBroughtIn } from '../held';
import { useAgentFolds } from '../agentsView/folds';
import { coordinatorsNow, useCoordinatorsOn } from './coordinatorStore';
import { heldThreads, listFold, waitsOnAnswer, type FoldItem } from './listFold';
import { CoordinatorFoldRow, foldRunId, type FoldLook } from './CoordinatorFoldRow';

const NONE: readonly InboxCoordinator[] = [];
const NO_IDS: ReadonlySet<string> = new Set();

/** A coordinator's key among the Agents view's folds (never an agent's: agents' keys are a machine and an id). */
export const coordinatorFoldKey = (coordinator: Pick<InboxCoordinator, 'id'>) => `\u0001coordinator\u0000${coordinator.id}`;

export interface ListFoldView {
  /** The groups as the list draws them (the same array when nothing folds). */
  sections: readonly InboxListSection[];
  /** The groups as they are before folding: every thread the list shows (the ⋮'s Mark all as read takes them all). */
  all: readonly InboxListSection[];
  /** The groups with only their own threads drawn (listFold.ts `bands`): what a band's actions and its box take. */
  bands: readonly InboxListSection[];
  band: (section: InboxListSection) => InboxListSection;
  /** The group holds a coordinator's row (drawn even with no thread of its own). */
  hosts: (id: InboxListGroupId) => boolean;
  /** The group's count. */
  count: (section: InboxListSection) => number;
  /** A thread's row as the list draws it. */
  rowOf: (threadId: string) => InboxListRow | undefined;
  /** The group a drawn thread's actions read: its own, also under a coordinator's row in another group. */
  sectionOf: (threadId: string) => InboxListGroupId | null;
  /** "N new · Show" was pressed: the next rows unfold, for this view, a folded row that holds a thread it brings. */
  show: () => void;
  /** The group's rows, a coordinator's row among them. */
  rows: (section: InboxListSection, mount: PhoneRowMount, renderRow: (row: InboxListRow, drawn: InboxListGroupId) => ReactNode, look: FoldLook) => ReactNode;
}

const itemId = (item: FoldItem) => (item.group ? foldRunId(item.group.coordinator) : item.row.thread_id);

export interface ListFoldOptions {
  /** The grouped view with no words typed in Filter by typing. */
  active: boolean;
  /** Folds are kept for the next load (not the tour). */
  remember: boolean;
  /** The thread open now: a folded row holding it carries the open look, and J K step from it (phoneRowMount.tsx). */
  selected: string | null;
}

/**
 * The list `sections` (the rows it shows, already filtered) with each coordinator's threads folded. The coordinators
 * are taken when the list's rows change (a Show, a refresh), and when the switch's record is first read: never on a
 * coordinator's own event, so rows do not appear or vanish under the pointer while the rest of the list holds still
 * behind "N new · Show" (held.ts), and the list is not drawn again on each such event.
 */
export function useListFold(sections: readonly InboxListSection[], { active, remember, selected }: ListFoldOptions): ListFoldView {
  const on = useCoordinatorsOn();
  const taken = useRef<{ sections: readonly InboxListSection[]; on: boolean; active: boolean; live: readonly InboxCoordinator[] } | null>(null);
  if (taken.current?.sections !== sections || taken.current.on !== on || taken.current.active !== active) taken.current = { sections, on, active, live: active && on ? coordinatorsNow().live : NONE };
  const live = taken.current.live;
  const folds = useAgentFolds(remember && live.length > 0);
  // Show unfolds, for this view only (no choice kept), a folded row it brought a thread into, so Show never seems to
  // do nothing; a press folds it again.
  const showFrom = useRef<readonly InboxListSection[] | null>(null);
  const [shown, setShown] = useState<ReadonlySet<string>>(NO_IDS);
  let opened = shown;
  if (showFrom.current && showFrom.current !== sections) {
    const into = foldsShowOpens(showFrom.current, sections, live);
    showFrom.current = null;
    if (into.some((id) => !shown.has(id))) setShown((opened = new Set([...shown, ...into])));
  }
  const model = useMemo(() => (live.length > 0 ? listFold(sections, live, (c) => opened.has(c.id) || folds.open(coordinatorFoldKey(c), false)) : null), [sections, live, folds, opened]);
  return useMemo<ListFoldView>(() => {
    const toggle = (c: InboxCoordinator) => {
      const kept = folds.open(coordinatorFoldKey(c), false);
      if (opened.has(c.id)) setShown((was) => new Set([...was].filter((id) => id !== c.id)));
      if (!opened.has(c.id) || kept) folds.toggle(coordinatorFoldKey(c), false);
    };
    const drawn = model?.sections ?? sections;
    const bands = model?.bands ?? sections;
    const inList = (id: string) => drawn.find((section) => section.threads.some((row) => row.thread_id === id));
    return {
      sections: drawn,
      all: sections,
      hosts: (id) => model?.items.get(id)?.some((item) => !!item.group) === true,
      count: (section) => model?.counts.get(section.id) ?? liveCount(section.threads),
      band: (section) => bands.find((band) => band.id === section.id) ?? section,
      bands,
      rowOf: (id) => inList(id)?.threads.find((row) => row.thread_id === id),
      // A thread under a coordinator's row keeps its own group for its actions (Mark read, Re-ask, a pick's rules read it).
      sectionOf: (id) => {
        const at = inList(id)?.id ?? null;
        return at && model?.items.has(at) && model.own.has(id) ? model.own.get(id)! : at;
      },
      show: () => void (showFrom.current = sections),
      rows: (section, mount, renderRow, look) => {
        const items = model?.items.get(section.id);
        if (!items) return mount.rows(section.id, section.threads, (row) => row.thread_id, (row) => renderRow(row, section.id));
        return mount.rows(section.id, items, itemId, (item) =>
          item.group ? (
            <CoordinatorFoldRow key={itemId(item)} group={item.group} {...look} selected={selected} onToggle={() => toggle(item.group.coordinator)} />
          ) : (
            renderRow(item.row, model!.own.get(item.row.thread_id) ?? section.id)
          ),
        );
      },
    };
  }, [model, sections, folds, opened, selected]);
}

/** The coordinators whose folded row holds, out of sight, a thread Show brings in (held.ts `showBroughtIn`). */
function foldsShowOpens(before: readonly InboxListSection[], after: readonly InboxListSection[], live: readonly InboxCoordinator[]): string[] {
  if (live.length === 0) return [];
  const brought = showBroughtIn(before, after);
  const held = heldThreads(live);
  const out = new Set<string>();
  for (const section of after) for (const row of section.threads) if (brought.has(row.thread_id) && held.has(row.thread_id) && !waitsOnAnswer(row)) out.add(held.get(row.thread_id)!.id);
  return [...out];
}
