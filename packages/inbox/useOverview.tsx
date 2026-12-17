// Usage reads follow Orca and T3 Code (the person, 2026-12-14): every 15 minutes while the Inbox is in front, on
// coming back after 5 minutes, and after an agent's turn fails (App.tsx `onFailedTurn`). The first waits for the
// window's first list and an idle moment: nothing is read at window start.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAccounts, type AccountsView } from './useAccounts';
import { overviewGroups, piRuns, runningAgents, type OverviewGroup, type Timed } from './accountsOverview';
import { useInboxAgents } from './agentsList';
import { firstListDrawn } from './perfMarks';
import { selfMachineId } from './inboxUrl';
import { readLinkedUsage, readUsage, useUsageReads } from './usageReads';

export const EVERY_MS = 15 * 60_000;
export const BACK_AFTER_MS = 5 * 60_000;
/** A list that never draws (its read failed) holds the first read back no longer than this. */
const FIRST_READ_LATEST_MS = 10_000;
const CLOCK_MS = 30_000;

export interface Overview {
  groups: OverviewGroup[];
  busy: boolean;
  newest: number | null;
  now: number;
  refresh: (fresh?: boolean) => void;
  /** Several accounts was turned on or off: read again, after any read already out, which may have been answered before it. */
  switched: () => void;
  /** Whether this computer's last answer was read with Several accounts on; null before the first answer. */
  claudeOn: boolean | null;
  /** A view that needs the reads now (the Accounts page, opened first) reads once if the window has not yet. */
  readIfNone: () => void;
}

const OverviewContext = createContext<Overview | null>(null);

const inFront = () => document.visibilityState === 'visible' && document.hasFocus();

function whenIdle(run: () => void) {
  if (typeof requestIdleCallback === 'function') requestIdleCallback(run, { timeout: 2000 });
  else setTimeout(run, 200);
}

export function OverviewProvider({ children }: { children: ReactNode }) {
  const { view, machines, read, asked, reading } = useAccounts();
  const { codex, codexAdded, opencode, antigravity, linked } = useUsageReads();
  const agents = useInboxAgents();
  const [claude, setClaude] = useState<Timed<AccountsView> | null>(null);
  const [machinesAt, setMachinesAt] = useState(() => Date.now());
  const [others, setOthers] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const lastRead = useRef(0);

  useEffect(() => {
    if (view) setClaude({ read: view, at: Date.now() });
  }, [view]);
  useEffect(() => setMachinesAt(Date.now()), [machines]);
  // The linked machines are known once the accounts read has listed them, so the first read of theirs waits for that.
  const named = useRef<{ id: string; name: string }[]>([]);
  named.current = machines.map(({ id, name }) => ({ id, name }));
  const ids = machines.map(({ id }) => id).join();
  useEffect(() => void readLinkedUsage(named.current), [ids]);

  const readAll = useCallback(
    (fresh: boolean, claudeToo: boolean, anew = false) => {
      lastRead.current = Date.now();
      if (claudeToo) void read({ fresh, anew });
      setOthers((n) => n + 1);
      void Promise.all([readUsage(), readLinkedUsage(named.current)]).finally(() => setOthers((n) => n - 1));
    },
    [read],
  );
  const refresh = useCallback((fresh = false) => readAll(fresh, true), [readAll]);
  const switched = useCallback(() => readAll(false, true, true), [readAll]);
  // Settings → Accounts reads Claude itself when it opens: a window that has asked already does not ask again.
  const readIfNone = useCallback(() => {
    if (lastRead.current === 0) readAll(false, !asked());
  }, [readAll, asked]);

  useEffect(() => {
    let stopped = false;
    void Promise.race([firstListDrawn, new Promise((done) => setTimeout(done, FIRST_READ_LATEST_MS))]).then(() =>
      whenIdle(() => {
        if (!stopped) readIfNone();
      }),
    );
    const due = (after: number) => lastRead.current !== 0 && inFront() && Date.now() - lastRead.current >= after;
    const tick = setInterval(() => {
      setNow(Date.now());
      if (due(EVERY_MS)) refresh();
    }, CLOCK_MS);
    const back = () => {
      if (due(BACK_AFTER_MS)) refresh();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      stopped = true;
      clearInterval(tick);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [refresh, readIfNone]);

  const claudeOn = view ? view.state !== 'off' : null;
  const value = useMemo<Overview>(() => {
    const groups = overviewGroups({ claude, machines, machinesAt, codex, codexAdded, opencode, antigravity, linked, pi: piRuns(agents, selfMachineId()), running: runningAgents(agents, selfMachineId()), now });
    const readAts = groups.flatMap((group) => group.rows.map((row) => row.readAt)).filter((at): at is number => at !== null);
    return { groups, busy: reading || others > 0, newest: readAts.length > 0 ? Math.max(...readAts) : null, now, refresh, switched, claudeOn, readIfNone };
  }, [claude, machines, machinesAt, codex, codexAdded, opencode, antigravity, linked, agents, now, reading, others, refresh, switched, claudeOn, readIfNone]);

  return <OverviewContext.Provider value={value}>{children}</OverviewContext.Provider>;
}

/** Null where nothing reads usage: Settings is drawn on its own too. */
export const useOverviewIfAny = (): Overview | null => useContext(OverviewContext);

export function useOverview(): Overview {
  const overview = useContext(OverviewContext);
  if (!overview) throw new Error('useOverview needs an OverviewProvider');
  return overview;
}
