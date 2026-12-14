// Refresh timing follows T3 Code, Orca and infinitary-apps: each Claude read starts a `claude` process per account, so 15 min, not 5.
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { InboxCodexAccount, InboxOpenCodeUsage } from '@plannotator/core/inbox-types';
import { inboxApi } from './api';
import { readOpenCodeUsage } from './codexAccount';
import { useAccounts, type AccountsView } from './useAccounts';
import { overviewGroups, runningAgents, type OverviewGroup, type Timed } from './accountsOverview';
import { useInboxAgents } from './agentsList';

export const EVERY_MS = 15 * 60_000;
export const BACK_AFTER_MS = 5 * 60_000;
const CLOCK_MS = 30_000;

export interface Overview {
  groups: OverviewGroup[];
  busy: boolean;
  newest: number | null;
  now: number;
  refresh: (fresh?: boolean) => void;
}

const OverviewContext = createContext<Overview | null>(null);

const inFront = () => document.visibilityState === 'visible' && document.hasFocus();

export function OverviewProvider({ children }: { children: ReactNode }) {
  const { view, machines, read, reading } = useAccounts();
  const agents = useInboxAgents();
  const [claude, setClaude] = useState<Timed<AccountsView> | null>(null);
  const [machinesAt, setMachinesAt] = useState(() => Date.now());
  const [codex, setCodex] = useState<Timed<InboxCodexAccount> | null>(null);
  const [opencode, setOpenCode] = useState<Timed<InboxOpenCodeUsage> | null>(null);
  const [others, setOthers] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const lastRead = useRef(0);

  useEffect(() => {
    if (view) setClaude({ read: view, at: Date.now() });
  }, [view]);
  useEffect(() => setMachinesAt(Date.now()), [machines]);

  const refresh = useCallback((fresh = false) => {
    lastRead.current = Date.now();
    void read({ fresh });
    setOthers((n) => n + 2);
    const done = () => setOthers((n) => n - 1);
    inboxApi
      .codexAccount()
      .then((answer) => setCodex({ read: answer.account, at: Date.now() }))
      .catch(() => {})
      .finally(done);
    readOpenCodeUsage()
      .then((answer) => setOpenCode({ read: answer.usage, at: Date.now() }))
      .catch(() => {})
      .finally(done);
  }, [read]);

  useEffect(() => {
    // The page, opened with the window, has read already (a child's effect runs first).
    if (lastRead.current === 0) refresh();
    const tick = setInterval(() => {
      setNow(Date.now());
      if (inFront() && Date.now() - lastRead.current >= EVERY_MS) refresh();
    }, CLOCK_MS);
    const back = () => {
      if (inFront() && Date.now() - lastRead.current >= BACK_AFTER_MS) refresh();
    };
    window.addEventListener('focus', back);
    document.addEventListener('visibilitychange', back);
    return () => {
      clearInterval(tick);
      window.removeEventListener('focus', back);
      document.removeEventListener('visibilitychange', back);
    };
  }, [refresh]);

  const value = useMemo<Overview>(() => {
    const groups = overviewGroups({ claude, machines, machinesAt, codex, opencode, running: runningAgents(agents), now });
    const readAts = groups.flatMap((group) => group.rows.map((row) => row.readAt)).filter((at): at is number => at !== null);
    return { groups, busy: reading || others > 0, newest: readAts.length > 0 ? Math.max(...readAts) : null, now, refresh };
  }, [claude, machines, machinesAt, codex, opencode, agents, now, reading, others, refresh]);

  return <OverviewContext.Provider value={value}>{children}</OverviewContext.Provider>;
}

export function useOverview(): Overview {
  const overview = useContext(OverviewContext);
  if (!overview) throw new Error('useOverview needs an OverviewProvider');
  return overview;
}
