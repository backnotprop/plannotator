export interface DiffSelection {
  filePath: string;
  lineStart: number;
  lineEnd: number;
  side: 'old' | 'new';
}

export interface DiffSelectionActions {
  onAsk?: (selection: DiffSelection, words: string) => void;
}
