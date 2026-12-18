import { useCallback, useEffect, useRef } from 'react';
import type { InboxMessageWire } from '@plannotator/core/inbox-types';
import { formatCount, plural } from '../format';
import { Icon } from '../icons';
import { earlierRunsLabel } from '../scheduled/thread';
import { countUsage } from '../usageApi';
import { FOLD_STEP, stillHidden, type FoldState } from './helpers';

export type EarlierPress = 'row' | 'show' | 'all';

/**
 * Usage totals `inbox.earlier.*` (@plannotator/core/usage-metrics): does the person open a thread's earlier messages?
 * A showing: the pane shows a thread (`counted`: not parked, not the coordinator chat) with earlier messages folded,
 * hidden or not loaded. A press: the person's click on a folded row, Show earlier or Show all, or Expand all. A message
 * a link, a jump or a search opens is never a press. An add per press; nothing per row or on scroll.
 */
export function useEarlierUsage(threadId: string, counted: boolean, folded: boolean): (press: EarlierPress) => void {
  const look = useRef({ counted, folded, looked: false });
  const now = useRef({ counted, folded });
  now.current = { counted, folded };
  useEffect(() => {
    look.current = { ...now.current, looked: false };
    if (counted && look.current.folded) countUsage('inbox.earlier.opens');
  }, [threadId, counted]);
  return useCallback((press: EarlierPress) => {
    const at = look.current;
    if (!at.counted) return;
    if (press !== 'all') countUsage(press === 'row' ? 'inbox.earlier.row_opened' : 'inbox.earlier.show_pressed');
    if (!at.folded || at.looked) return;
    at.looked = true;
    countUsage('inbox.earlier.opens_looked_back');
  }, []);
}

/**
 * The middle fold: "↑ Show 20 earlier · N hidden" and a quiet "Show all" (only while more than a step is
 * left). The step is the fold's head, so Shift+J / Shift+K reach it as they reach a message's; Tab reaches
 * Show all. Each is a 44 px target on a phone. No key of its own.
 */
export function EarlierMessages({ run, fold, messages, stepRun, press, stepsOnly = false }: {
  run: number;
  fold: FoldState;
  messages: readonly InboxMessageWire[];
  stepRun: (run: number, all: boolean) => void;
  press: (press: EarlierPress) => void;
  /** A coordinator chat: all of a long history at once freezes the window. */
  stepsOnly?: boolean;
}) {
  const step = (all: boolean) => {
    press('show');
    stepRun(run, all);
  };
  const rest = stillHidden(fold.hidden[run]!, fold.shown[run]);
  const total = rest.length + (run === 0 ? fold.omitted ?? 0 : 0);
  const n = Math.min(FOLD_STEP, total), runs = earlierRunsLabel(rest, messages);
  return (
    <div className="ib-mfold ib-mfold-steps" data-middle-fold="" role="group" aria-label={`${plural(total, 'earlier message')} folded`}>
      <div className="ib-mfold-row">
        <button type="button" className="ib-mfold-b ib-mfold-step" data-fold-head="" data-fold-step="" onClick={() => step(false)} aria-label={`Show ${plural(n, 'earlier message')}`}>
          <span>
            <Icon name="arrowUp" size={14} />
            <span className="ib-mfold-n">{runs?.[0] ?? `Show ${formatCount(n)} earlier`}</span>{runs && <span className="ib-mfold-range">{runs[1]}</span>}
            {n < total && <span className="ib-mfold-when"> · {formatCount(total)} hidden</span>}
          </span>
        </button>
        {n < total && !stepsOnly && (
          <button type="button" className="ib-mfold-all" onClick={() => step(true)} aria-label={`Show all ${plural(total, 'earlier message')}`} data-fold-all="">
            Show all
          </button>
        )}
      </div>
    </div>
  );
}
