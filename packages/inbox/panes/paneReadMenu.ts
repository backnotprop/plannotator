import { createContext } from 'react';

/** Whether the pane's row offers Mark read. Other hosts supply their own decision. */
export const PaneCanMarkRead = createContext<boolean | null>(null);
