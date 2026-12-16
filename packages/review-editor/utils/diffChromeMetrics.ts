export const REVIEW_HEADER_HEIGHT = 40;
export const COMPACT_REVIEW_HEADER_HEIGHT = 52;
export const FILE_HEADER_HEIGHT = 32;
/** A phone's file header is as slim as a desktop's; its controls' hit areas are its full height and at least 44 px wide (theme.css). */
export const COMPACT_FILE_HEADER_HEIGHT = 32;
export const HUNK_SEPARATOR_HEIGHT = 20;
export const MAX_LINE_DIFF_LENGTH = 10_000;
export const EXPAND_COLOUR_WAIT_MS = 80;
export const COMPACT_HUNK_SEPARATOR_HEIGHT = 24;

export function firstCodeLineOffset(compact: boolean): number {
  return compact
    ? COMPACT_REVIEW_HEADER_HEIGHT + COMPACT_FILE_HEADER_HEIGHT + COMPACT_HUNK_SEPARATOR_HEIGHT
    : REVIEW_HEADER_HEIGHT + FILE_HEADER_HEIGHT + HUNK_SEPARATOR_HEIGHT;
}
