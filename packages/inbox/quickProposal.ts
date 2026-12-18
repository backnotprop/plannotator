/** Proposal only (never merged): which quick "looks good" a build shows, from `<html data-quick="a|b|c">`. */
import { createContext, type ReactNode } from 'react';

export const quickMode = (): string => (typeof document === 'undefined' ? '' : document.documentElement.dataset.quick ?? '');

/** B: what the reply box's + menu leads with (Looks good and the saved emoji), or nothing. */
export const QuickPlusLead = createContext<ReactNode>(null);
