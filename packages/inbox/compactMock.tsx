// MOCK ONLY (scratch/compact-action): pictures of a "Compact context" action. No wiring: the state comes from
// `window.__compactMock`, set by the picture script. Absent: nothing draws, the app is unchanged.
import { Menu } from '@base-ui/react/menu';
import type { ReactNode } from 'react';
import { Icon } from './icons';

export type CompactMockState = 'idle' | 'working' | 'waiting' | 'compacting' | 'done' | 'failed';
export interface CompactMock {
  state: CompactMockState;
  pct: number;
  agent: string;
  /** The agent the reply goes to can compact: the "/" list has the row. */
  can?: boolean;
  /** Several agents in the thread: the row opens a list, one per agent that can compact. */
  agents?: { name: string; pct: number }[];
}

export function compactMock(): CompactMock | null {
  return ((globalThis as { __compactMock?: CompactMock }).__compactMock ?? null) as CompactMock | null;
}

/** The thread ⋯ row: "Compact context" with what it is now on the right ("87% used"). */
export function CompactMenuItems({ sidebar = false }: { sidebar?: boolean }) {
  const mock = compactMock();
  if (!mock) return null;
  const pct = mock.state === 'done' ? 17 : mock.pct;
  const busy = mock.state === 'waiting' || mock.state === 'compacting';
  return (
    <>
      <Menu.Item className="ib-pmi" label="Compact context" disabled={busy} data-compact-item="">
        <Icon name="fold" size={15} />
        Compact context
        <span className="ib-zsub" style={{ color: 'var(--muted-foreground)' }}>
          {mock.state === 'waiting' ? 'After this turn' : mock.state === 'compacting' ? 'Compacting…' : `${pct}% used`}
        </span>
      </Menu.Item>
      {!sidebar && <Menu.Separator className="ib-pm-sep" />}
    </>
  );
}

/** The line under the latest message, where the run line and the delivery line stand. */
export function CompactLine() {
  const mock = compactMock();
  if (!mock || mock.state === 'idle' || mock.state === 'working') return null;
  const name = mock.agent;
  let icon: 'spin' | 'clock' | 'check' | 'warn' = 'spin';
  let text: ReactNode = null;
  let acts: ReactNode = null;
  if (mock.state === 'waiting') {
    icon = 'clock';
    text = <>Compacts when {name} finishes this turn</>;
    acts = (
      <button type="button" className="ib-run-btn">
        Cancel
      </button>
    );
  } else if (mock.state === 'compacting') {
    text = <>Compacting {name}'s context…</>;
  } else if (mock.state === 'done') {
    icon = 'check';
    text = <>Compacted (182k → 31k)</>;
  } else {
    icon = 'warn';
    text = (
      <>
        <b>Couldn't compact.</b> {name} said: “Not enough messages to compact.”
      </>
    );
  }
  return (
    <div className="ib-run" data-compact-line={mock.state} tabIndex={-1}>
      <span className="ib-run-main">
        {icon === 'spin' ? (
          <span className="ib-run-spin" aria-hidden="true" />
        ) : icon === 'warn' ? (
          <Icon name="warn" size={14} />
        ) : (
          <span style={{ display: 'inline-flex', marginTop: 1, color: 'var(--muted-foreground)' }}>
            <Icon name={icon === 'check' ? 'checkCircle' : 'clock'} size={14} />
          </span>
        )}
        <span className="ib-run-text" role="status">
          {text}
        </span>
      </span>
      {acts && <span className="ib-run-acts">{acts}</span>}
    </div>
  );
}

/** The reply box's "/" row, after /ship: only when the agent the reply goes to can compact. */
export function compactCommandRows(change: (words: string) => void, focusEnd?: () => void) {
  const mock = compactMock();
  if (!mock?.can) return [];
  return [{ name: 'compact', description: `Compact ${mock.agent}'s context, ${mock.pct}% used`, run: (left: string) => (change(`/compact ${left.trim()}`), focusEnd?.()) }];
}
