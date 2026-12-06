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
import { useMemo, type ReactNode } from 'react';
import type { InboxListGroupId, InboxListRow, InboxListSection } from '@plannotator/core/inbox-types';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { liveCount } from '../components/rowParts';
import type { PhoneRowMount } from '../components/phoneRowMount';
import { useAgentFolds } from '../agentsView/folds';
import { useCoordinators } from './coordinatorStore';
import { listFold, type FoldItem } from './listFold';
import { CoordinatorFoldRow, type FoldShape } from './CoordinatorFoldRow';

const NONE: readonly InboxCoordinator[] = [];

/** A coordinator's key among the Agents view's folds (never an agent's: agents' keys are a machine and an id). */
export const coordinatorFoldKey = (coordinator: Pick<InboxCoordinator, 'id'>) => `\u0001coordinator\u0000${coordinator.id}`;

export interface ListFoldView {
  /** The groups as the list draws them (the same array when nothing folds). */
  sections: readonly InboxListSection[];
  /** The group holds a coordinator's row (drawn even with no thread of its own). */
  hosts: (id: InboxListGroupId) => boolean;
  /** The group's count. */
  count: (section: InboxListSection) => number;
  /** The group's rows, a coordinator's row among them. */
  rows: (section: InboxListSection, mount: PhoneRowMount, renderRow: (row: InboxListRow, drawn: InboxListGroupId) => ReactNode, shape: FoldShape, relative: boolean, pinColumn: boolean) => ReactNode;
}

const itemId = (item: FoldItem) => (item.group ? `co:${item.group.coordinator.id}` : item.row.thread_id);

export function useListFold(sections: readonly InboxListSection[], active: boolean, remember: boolean): ListFoldView {
  const coordinators = useCoordinators();
  const live = active && coordinators.on ? coordinators.live : NONE;
  const folds = useAgentFolds(remember && live.length > 0);
  const model = useMemo(() => (live.length > 0 ? listFold(sections, live, (c) => folds.open(coordinatorFoldKey(c), false)) : null), [sections, live, folds]);
  return useMemo<ListFoldView>(
    () => ({
      sections: model?.sections ?? sections,
      hosts: (id) => model?.items.get(id)?.some((item) => !!item.group) === true,
      count: (section) => model?.counts.get(section.id) ?? liveCount(section.threads),
      rows: (section, mount, renderRow, shape, relative, pinColumn) => {
        const items = model?.items.get(section.id);
        if (!items) return mount.rows(section.id, section.threads, (row) => row.thread_id, (row) => renderRow(row, section.id));
        return mount.rows(section.id, items, itemId, (item) =>
          item.group ? (
            <CoordinatorFoldRow key={itemId(item)} group={item.group} shape={shape} relative={relative} pinColumn={pinColumn} onToggle={() => folds.toggle(coordinatorFoldKey(item.group.coordinator), false)} />
          ) : (
            // A thread under a coordinator's row keeps its own group for its actions (Mark read reads it).
            renderRow(item.row, item.row.section === section.id ? section.id : item.row.section)
          ),
        );
      },
    }),
    [model, sections, folds],
  );
}
