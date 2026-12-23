/** What the pane keeps per file until it closes: the version chosen, where it was read to, and the image's size. */
export interface FileMemory {
  version?: 'current' | 'sent';
  scroll?: { top: number; left: number };
  fit?: 'fit' | 'actual';
}

/** A comment record's key: its path, and for a sent version the first 12 characters of that version. */
export const recordKey = (path: string, version: string) => (version === 'current' ? path : `${path}#${version.slice(0, 12)}`);
