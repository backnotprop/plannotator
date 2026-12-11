import type { WholeFilePlace } from '@plannotator/review-editor/utils/wholeFileKeepsPlace';

/**
 * Build-time stand-in. guides.show offers no Whole file switch, so the setting
 * never changes under a reader and there is no line to keep: no place is noted
 * and nothing is held. The real module keeps the reader's line in the app.
 */
export type { WholeFilePlace };
export const lineAtTop = (_root: HTMLElement, _page: HTMLElement, _id: string): WholeFilePlace | null => null;
export const keepPlace = (): (() => void) => () => {};
