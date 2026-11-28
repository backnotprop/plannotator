import { offeredWithTyped } from '../thread/draftTakes';

/**
 * A held comment that its computer refused gives its words back to the box it left (`refused`), which holds `now`:
 * as they were in an empty box; words typed since are kept, after them, as a restored reply draft keeps them.
 */
export const wordsBack = (refused: string, now: string): string => offeredWithTyped(refused, '', now).text;
