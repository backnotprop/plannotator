import { createContext, type ReactNode } from 'react';

// Prototype only. Compare both layouts with the same thread, controls and data.
export const WorkerHeader = createContext<{
  layout: 'tabs' | 'scroll';
  slot: HTMLDivElement | null;
  agent: ReactNode;
} | null>(null);
