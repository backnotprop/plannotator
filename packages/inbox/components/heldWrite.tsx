import { createContext, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { heldWords, InboxApiError, InboxHeldError, type MachineView, type OutboxView } from '../api';
import { outboxLine, outboxPending, outboxReadAskedAt } from '../machines';
import { OutboxStateLine } from './HeldWrites';

export type HeldMachine = Pick<MachineView, 'name' | 'state'> | null;

/**
 * What a write held for a linked computer is settled against: the window's outbox (`entries`, every entry by key),
 * what the thread itself already shows of it (`shown`: its "Not delivered … · Dismiss" lines), the computer the
 * thread lives on, and the thread. A thread pane gives it to everything drawn in it (HeldScopeContext).
 */
export type HeldScope = { entries: ReadonlyMap<string, OutboxView> | undefined; shown: readonly OutboxView[]; machine: HeldMachine; thread: string | null };
export const HeldScopeContext = createContext<HeldScope | null>(null);
const NONE: readonly OutboxView[] = [];

/**
 * A write held for a linked computer ("Sending to Laptop: this applies once Laptop confirms."), drawn as the thread
 * draws its own held writes (OutboxStateLine). Its words follow that computer as it is now, as the icon does
 * (heldWords): "Waiting for Laptop…" once it went away meanwhile. `text`: the 202's words, when no computer is known.
 * `at`: the thread's foot line (above its buttons, below them, or under full screen's composer); elsewhere none.
 */
export function HeldLine({ text, machine, at }: { text: string; machine: HeldMachine; at?: 'above' | 'below' | 'card' }) {
  return <OutboxStateLine line={{ tone: 'waiting', text: machine ? heldWords(machine) : text }} machine={machine} foot={at} />;
}

/** What to do once a held write settled: it landed (`delivered`, with the other computer's answer when known), or not. */
export type HeldThen = { delivered?: (answer: unknown) => void; lost?: () => void };

/**
 * A line that a write's failure sets (`setLine`), for a write that may be held for a linked computer. `say` sets it
 * from the failure; a held one is remembered by its outbox key, beside its words, so the line reads as a status
 * while it is those words. The outbox settles it: taken there, the line goes (and `then.delivered` runs); refused
 * there or never sent, the line goes too when the thread shows that write's own "Not delivered … · Dismiss"
 * (`shown`), and otherwise the outbox's own words for it take its place, as an error (and `then.lost` runs).
 * Gone from the outbox counts only in a whole read of it asked after the write: it waits there from before the 202.
 * One thread at a time: another thread drops it, and a held write of the last one answered late never shows here.
 * `own`: the scope, where no thread pane gives it (or the thread pane itself).
 */
export function useHeldWrite(setLine: Dispatch<SetStateAction<string | null>>, own: Partial<HeldScope> = {}) {
  const context = useContext(HeldScopeContext);
  const entries = own.entries ?? context?.entries;
  const shown = own.shown ?? context?.shown ?? NONE;
  const machine = own.machine !== undefined ? own.machine : (context?.machine ?? null);
  const thread = own.thread !== undefined ? own.thread : (context?.thread ?? null);
  const [held, setHeld] = useState<{ for: string; key: string; at: number; machine: HeldMachine; then: HeldThen } | null>(null);
  const now = useRef({ thread, shown });
  now.current = { thread, shown };
  const last = useRef({ held, setLine });
  last.current = { held, setLine };
  // Another thread: the last one's held write is not this one's, and its words leave the line (a line kept per
  // thread, as Send now's, would otherwise come back to them red).
  useEffect(() => {
    const was = last.current.held;
    if (!was) return;
    setHeld(null);
    last.current.setLine((current) => (current === was.for ? null : current));
  }, [thread]);
  useEffect(() => {
    if (!held || !entries) return;
    const entry = entries.get(held.key);
    if (entry && outboxPending(entry)) return;
    if (!entry && (outboxReadAskedAt(entries) ?? -Infinity) <= held.at) return;
    const landed = !entry || entry.state === 'delivered';
    const failed = landed ? null : outboxLine(entry, machine ?? held.machine);
    const after = failed && !now.current.shown.some((one) => one.key === held.key) ? failed.text : null;
    setLine((current) => (current === held.for ? after : current));
    setHeld(null);
    if (landed) held.then.delivered?.(entry?.answer);
    else held.then.lost?.();
  }, [entries, held, machine, setLine]);
  /** The line from a write's failure; true when it was held (on its way, not failed). */
  const say = (cause: unknown, fallback: string, then: HeldThen = {}): boolean => {
    if (cause instanceof InboxHeldError) {
      // Answered after the pane moved to another thread: that thread's write, not this one's.
      if (now.current.thread !== thread) return true;
      setHeld({ for: cause.message, key: cause.outbox.key, at: performance.now(), machine: cause.machine, then });
    }
    setLine(cause instanceof InboxApiError ? cause.message : fallback);
    return cause instanceof InboxHeldError;
  };
  const isHeld = (line: string | null) => line !== null && held?.for === line;
  const shownMachine = machine ?? held?.machine ?? null;
  /** A polite region, always there (only its words change), so a screen reader says the status when it comes. */
  const live = (line: string | null, foot = false) => <div className="ib-sr" role="status" data-held-live="" data-foot-held-live={foot ? '' : undefined}>{isHeld(line) ? line : null}</div>;
  /**
   * `line` as the place draws it: the held status (in a `wrap` box, where the place puts its line), or `error(line)`,
   * its own red line; with its polite region.
   */
  const view = (line: string | null, error: (text: string) => ReactNode, wrap?: string) => {
    const status = line !== null && isHeld(line) ? <HeldLine text={line} machine={shownMachine} /> : null;
    return (
      <>
        {live(line)}
        {line === null ? null : status === null ? error(line) : wrap ? <div className={wrap} data-held-line="">{status}</div> : status}
      </>
    );
  };
  const scope = useMemo<HeldScope>(() => ({ entries, shown, machine, thread }), [entries, shown, machine, thread]);
  return { say, isHeld, live, view, scope, waiting: held !== null, machine: shownMachine };
}
