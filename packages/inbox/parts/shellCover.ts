import type { RefObject } from 'react';
import { useCoveredMarks } from '../agents/motion';

/** The shell's marks pause under a guide or a full-screen phone sheet; desktop backdrops leave the sidebar visible. */
export function useShellCover(root: RefObject<HTMLElement | null>, guide: boolean, phoneSheet: boolean) {
  useCoveredMarks(root, guide || phoneSheet, ':scope > .ib-shell');
}
