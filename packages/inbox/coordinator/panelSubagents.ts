/**
 * A coordinator's subagents as workers of its Threads panel (docs/agent-guides/inbox-subagents.md): rows in the same
 * groups as its threads, counted there. An older failed worker belongs in Stuck even when Done is folded.
 */
import { useMemo, useState } from 'react';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { useThreadSubagents, type ThreadSubagents } from '../data/subagents';
import { subagentLines, type SubagentLine } from '../parts/SubagentRow';

export interface PanelSubagents {
  lines: SubagentLine[];
  held: ThreadSubagents | null;
  /** The one whose row is open. */
  setOpen: (id: string | null) => void;
}

const NONE: SubagentLine[] = [];

/** `viewing`: the rows are on screen; else only how many there are is kept up. */
export function usePanelSubagents(coordinator: InboxCoordinator, viewing: boolean): PanelSubagents {
  const [open, setOpen] = useState<string | null>(null);
  const held = useThreadSubagents(coordinator.thread_id, coordinator.machine ?? null, { rows: viewing, open: viewing ? open : null, every: true });
  const all = held?.subagents;
  const lines = useMemo(() => (all?.length ? subagentLines(all) : NONE), [all]);
  return { lines, held, setOpen };
}
