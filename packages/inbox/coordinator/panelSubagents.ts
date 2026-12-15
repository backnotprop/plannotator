/**
 * A coordinator's subagents as workers of its Threads panel (docs/agent-guides/inbox-subagents.md): rows in the same
 * groups as its threads, counted there. The finished ones past the newest are read when Done is opened.
 */
import { useMemo, useState } from 'react';
import type { InboxCoordinator } from '../../shared/inbox/coordinator-types';
import { useThreadSubagents, type ThreadSubagents } from '../data/subagents';
import { subagentLines, type SubagentLine } from '../parts/SubagentRow';

export interface PanelSubagents {
  lines: SubagentLine[];
  /** Finished ones counted and not read yet. */
  more: number;
  held: ThreadSubagents | null;
  /** The one whose row is open. */
  setOpen: (id: string | null) => void;
  readEvery: () => void;
}

const NONE: SubagentLine[] = [];

/** `viewing`: the rows are on screen; else only how many there are is kept up. */
export function usePanelSubagents(coordinator: InboxCoordinator, viewing: boolean): PanelSubagents {
  const [open, setOpen] = useState<string | null>(null);
  const [every, setEvery] = useState(false);
  const held = useThreadSubagents(coordinator.thread_id, coordinator.machine ?? null, { rows: viewing, open: viewing ? open : null, every });
  const all = held?.subagents;
  const lines = useMemo(() => (all?.length ? subagentLines(all) : NONE), [all]);
  return { lines, more: held?.more_finished ?? 0, held, setOpen, readEvery: () => setEvery(true) };
}
