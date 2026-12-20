import { createContext } from 'react';

/** A mounted worker keeps its state behind other tabs. Only the visible thread receives a controls slot. */
export const WorkerHeader = createContext<{
  tight: boolean;
  slot: HTMLDivElement | null;
} | null>(null);
