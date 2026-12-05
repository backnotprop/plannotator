/**
 * The list first: the window's warm-ups wait until the first list read has landed (or failed).
 *
 * On a slow link everything the page asks for shares the one link. At load the window used to start, beside the list
 * read, work the first screen does not draw: the review reader's chunk and the search and post chunks
 * (WarmWindowParts), the highlighter and its diff code (WarmCodeHighlight), Decision mode's read of every open
 * decision (`GET /api/inbox/decisions`, about 0.5 MB for a list of about 1,000 threads) and Tidy's plan. On a slow
 * connection they slowed the list itself: holding them until after the first list measured the first row ~5 s sooner
 * cold and ~1.3 s sooner on a warm reload, and the first thread opened sooner too.
 *
 * Only warm-ups wait. Anything a person opens loads at once as before: a guided review's reader (ReaderPart), ⌘K, a
 * thread's code (threadDrawReady.ts) and a thread's "Decide these N" (useDecideSitting's watch) ask for what they
 * need themselves. Outside InboxApp (no gate) nothing waits.
 */
import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { WarmCodeHighlight } from './components/WarmCodeHighlight';
import { WarmWindowParts } from './lazyParts';

interface FirstListGate {
  shown: () => boolean;
  open: () => void;
  subscribe: (listener: () => void) => () => void;
}

function createGate(shown = false): FirstListGate {
  const listeners = new Set<() => void>();
  return {
    shown: () => shown,
    open: () => {
      if (shown) return;
      shown = true;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

const FirstListGateContext = createContext<FirstListGate>(createGate(true));

const useShown = (gate: FirstListGate) => useSyncExternalStore(gate.subscribe, gate.shown, gate.shown);

/** The window's gate, and the warm-ups that wait on it. WarmCodeHighlight mounts at once: it keeps the themes a read draws in. */
export function WindowWarmups({ children }: { children: ReactNode }) {
  const [gate] = useState(() => createGate());
  const shown = useShown(gate);
  return (
    <FirstListGateContext.Provider value={gate}>
      <WarmCodeHighlight warm={shown} />
      {shown && <WarmWindowParts />}
      {children}
    </FirstListGateContext.Provider>
  );
}

/** Opens the window's gate once the first list read was tried (`tried`: landed or failed); true from then on. */
export function useFirstListShown(tried: Promise<unknown>): boolean {
  const gate = useContext(FirstListGateContext);
  useEffect(() => {
    void tried.then(gate.open);
  }, [gate, tried]);
  return useShown(gate);
}
