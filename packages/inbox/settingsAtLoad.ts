import { inboxApi, type SettingsModel } from './api';
import { waitForReviewAnalysis } from './reviewAnalysis';
import { settingsKept } from './data/settingsTurn';
import { holdFirstRows } from './firstRows';

let atLoad: Promise<SettingsModel> | null = null;

export function readSettingsAtLoad(): void {
  holdFirstRows();
  atLoad = inboxApi.settings();
  atLoad.catch(() => {});
  // Readers wait for its "Semantic changes" switch (reviewAnalysis.ts).
  waitForReviewAnalysis(atLoad);
}

export function settingsReadAtLoad(): boolean {
  return atLoad !== null;
}

export function takeSettingsAtLoad(): Promise<SettingsModel> | null {
  const answer = atLoad;
  atLoad = null;
  return answer;
}

export function sameSettings(a: SettingsModel, b: SettingsModel): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/**
 * A settings read's answer as the window takes it (`refreshSettings`): the window's own value for each key a save or
 * frame overlapped while the answer could not be read again in time (data/settingsTurn.ts), and the same object back
 * when nothing differs.
 */
export function settingsTaken(current: SettingsModel | null, next: SettingsModel): SettingsModel | null {
  const kept = settingsKept(current, next);
  return current && sameSettings(current, kept) ? current : kept;
}

export { settingsHolds } from './data/settingsTurn';
export { useFirstRows } from './firstRows';
