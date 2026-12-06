import { hashString } from '../utils/hashString';

/**
 * A file's "Show in the diff" switch, one per file for the whole review: turned off in All changes,
 * the file is off in its own tab too, and the other way round. Only what the person chose is kept;
 * a late result offered off (the late-result rule) is each view's own and is not a choice.
 *
 * Keyed by path and patch, so a file whose diff changes (another base, a new push) starts again.
 * App makes a new set whenever "Show moved & renamed code" is switched, which turns every file
 * back to that setting.
 */
export interface SemanticChoices {
  get(key: string): boolean | undefined;
  set(key: string, on: boolean): void;
  subscribe(listener: (key: string, on: boolean) => void): () => void;
}

export function semanticChoiceKey(path: string, patch: string): string {
  return `${path}#${hashString(patch)}`;
}

export function createSemanticChoices(): SemanticChoices {
  const choices = new Map<string, boolean>();
  const listeners = new Set<(key: string, on: boolean) => void>();
  return {
    get: (key) => choices.get(key),
    set(key, on) {
      if (choices.get(key) === on) return;
      choices.set(key, on);
      for (const listener of [...listeners]) listener(key, on);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}
