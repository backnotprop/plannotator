import { createContext, useContext, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import type { InboxAnnotationRecord } from '@plannotator/core/inbox-types';
import { heldWords, idsIn, InboxApiError, InboxHeldError, type MachineView, type OutboxView } from '../api';
import { rememberMachine } from '../inboxUrl';
import { outboxLine, outboxPending, outboxReadAskedAt } from '../machines';
import { OutboxStateLine } from './HeldWrites';
import { useWindowOutbox } from '../windowOutbox';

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

/** A held comment's save: listed from the other computer's answer once it took it (`listed`); `lost`: it did not. */
export const commentThen = (listed: (record: InboxAnnotationRecord) => void, lost?: () => void): HeldThen => ({
  delivered: (answer) => {
    const record = (answer as { annotation?: InboxAnnotationRecord } | null)?.annotation;
    if (record) listed(record);
  },
  lost,
});

type Held = { for: string; key: string; at: number; machine: HeldMachine; then: HeldThen };

/** A write's failure, unless it is held for a linked computer (on its way: as good as sent where the thread says the rest). */
export const heldIsSent = (cause: unknown): undefined => {
  if (!(cause instanceof InboxHeldError)) throw cause;
};

/**
 * A line that a write's failure sets (`setLine`), for a write that may be held for a linked computer. `say` sets it
 * from the failure; a held one is remembered by its outbox key, beside its words, so the line reads as a status
 * while it is those words. The outbox settles it: taken there, the line goes (and `then.delivered` runs); refused
 * there or never sent, the line goes too when the thread shows that write's own "Not delivered … · Dismiss"
 * (`shown`), and otherwise the outbox's own words for it take its place, as an error (and `then.lost` runs).
 * Each held write is followed until it settles: one refused is said though a later one landed; the status goes
 * once none is on its way. Gone from the outbox counts only in a whole read of it asked after the write: it waits
 * there from before the 202.
 * One thread at a time: another thread drops it, and a held write of the last one answered late never shows here.
 * `own`: the scope, where no thread pane gives it (or the thread pane itself). With neither, the window's outbox.
 */
export function useHeldWrite(setLine: Dispatch<SetStateAction<string | null>>, own: Partial<HeldScope> = {}) {
  const context = useContext(HeldScopeContext);
  const windowEntries = useWindowOutbox();
  const entries = own.entries ?? context?.entries ?? windowEntries;
  const shown = own.shown ?? context?.shown ?? NONE;
  const machine = own.machine !== undefined ? own.machine : (context?.machine ?? null);
  const thread = own.thread !== undefined ? own.thread : (context?.thread ?? null);
  const [helds, setHelds] = useState<readonly Held[]>([]);
  const now = useRef({ thread, shown });
  now.current = { thread, shown };
  /** How many held writes did not land (refused there, or never sent), since the pane opened. */
  const refusals = useRef(0);
  const last = useRef({ helds, setLine });
  last.current = { helds, setLine };
  // Another thread: the last one's held writes are not this one's, and their words leave the line (a line kept per
  // thread, as Send now's, would otherwise come back to them red).
  useEffect(() => {
    const was = last.current.helds;
    if (was.length === 0) return;
    setHelds([]);
    last.current.setLine((current) => (was.some((one) => one.for === current) ? null : current));
  }, [thread]);
  useEffect(() => {
    if (helds.length === 0 || !entries) return;
    const asked = outboxReadAskedAt(entries) ?? -Infinity;
    const done = helds.filter((one) => {
      const entry = entries.get(one.key);
      return entry ? !outboxPending(entry) : asked > one.at;
    });
    if (done.length === 0) return;
    const open = helds.filter((one) => !done.includes(one));
    let said: string | null = null;
    for (const one of done) {
      const entry = entries.get(one.key);
      const landed = !entry || entry.state === 'delivered';
      const failed = landed ? null : outboxLine(entry, machine ?? one.machine);
      if (failed && !now.current.shown.some((seen) => seen.key === one.key)) said = failed.text;
    }
    // A refusal takes the status's place; a landing ends it once nothing else is on its way (the line says
    // something else meanwhile, a refusal or a real error: that stays).
    setLine((current) => (!helds.some((one) => one.for === current) ? current : (said ?? (open.length === 0 ? null : open.some((one) => one.for === current) ? current : open[open.length - 1]!.for))));
    setHelds(open);
    for (const one of done) {
      const entry = entries.get(one.key);
      if (!entry || entry.state === 'delivered') {
        // Its answer's ids are that computer's, as a write answered at once (api.ts post).
        if (entry) rememberMachine(idsIn(entry.answer), entry.machine);
        one.then.delivered?.(entry?.answer);
      } else {
        refusals.current += 1;
        one.then.lost?.();
      }
    }
  }, [entries, helds, machine, setLine]);
  /** The line from a write's failure; true when it was held (on its way, not failed). */
  const say = (cause: unknown, fallback: string, then: HeldThen = {}): boolean => {
    if (cause instanceof InboxHeldError) {
      // Answered after the pane moved to another thread: that thread's write, not this one's.
      if (now.current.thread !== thread) return true;
      const next: Held = { for: cause.message, key: cause.outbox.key, at: performance.now(), machine: cause.machine, then };
      setHelds((list) => [...list.filter((one) => one.key !== next.key), next]);
    }
    setLine(cause instanceof InboxApiError ? cause.message : fallback);
    return cause instanceof InboxHeldError;
  };
  const isHeld = (line: string | null) => !!line && helds.some((one) => one.for === line);
  const shownMachine = machine ?? helds[helds.length - 1]?.machine ?? null;
  /** A polite region, always there (only its words change), so a screen reader says the status when it comes, as drawn. */
  const live = (line: string | null, foot = false) => <div className="ib-sr" role="status" data-held-live="" data-foot-held-live={foot ? '' : undefined}>{isHeld(line) ? (shownMachine ? heldWords(shownMachine) : line) : null}</div>;
  /**
   * `line` as the place draws it: the held status (in a `wrap` box, where the place puts its line), or `error(line)`,
   * its own red line; with its polite region.
   */
  const view = (line: string | null, error: (text: string) => ReactNode, wrap?: string) => {
    const status = isHeld(line) ? <HeldLine text={line!} machine={shownMachine} /> : null;
    return (
      <>
        {live(line)}
        {!line ? null : status === null ? error(line) : wrap ? <div className={wrap} data-held-line="">{status}</div> : status}
      </>
    );
  };
  const scope = useMemo<HeldScope>(() => ({ entries, shown, machine, thread }), [entries, shown, machine, thread]);
  /** `line`: the latest one's words, while any is on its way (as `say` set them). */
  return { say, isHeld, live, view, scope, waiting: helds.length > 0, machine: shownMachine, refusals, line: helds[helds.length - 1]?.for ?? null };
}
