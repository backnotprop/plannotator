/**
 * What an existing super thread's Save sends (SuperDialog.tsx). The new-thread dialog's input (NewSuperRows.tsx
 * `superInputOfDraft`), with two differences:
 *
 * - The reader goes only when it changed. The server checks a running session is live whenever `reader` comes, so a
 *   rename (or new Bring me words) on a super thread whose session has ended would be refused; left out, the server
 *   keeps the reader it has.
 * - A model or effort set back to the default goes as "", which the server reads as clearing the saved one.
 *
 * An app's trigger keeps what the dialog does not show (`config`, `filters`, `poll_seconds`): `draft.appTrigger`.
 */
import type { InboxSuperTrigger } from '@plannotator/core/inbox-types';
import type { ReaderPick } from './curateApi';
import { superInputOfDraft, type SuperDraft } from './NewSuperRows';
import type { SuperInput } from './superStore';

const folderKey = (pick: ReaderPick): string => (pick.kind === 'new' ? JSON.stringify(pick.folder ?? null) : '');

/** The same reader, field by field (key order and absent-vs-undefined do not count). */
export function samePick(a: ReaderPick | null, b: ReaderPick | null): boolean {
  if (!a || !b) return a === b;
  if (a.kind === 'session') return b.kind === 'session' && a.host === b.host && a.session === b.session;
  if (b.kind === 'session') return false;
  return a.agent === b.agent && (a.model ?? '') === (b.model ?? '') && (a.effort ?? '') === (b.effort ?? '') && (a.start_in ?? '') === (b.start_in ?? '') && folderKey(a) === folderKey(b);
}

export function settingsInputOf(draft: SuperDraft, saved: ReaderPick | null, had: readonly InboxSuperTrigger[] = []): Partial<SuperInput> {
  const drafted = superInputOfDraft(draft, true);
  // A trigger the dialog does not show (a record with several, made through the API) goes back as saved; a watch stands alone.
  const shown = had.find((t) => t.kind === 'composio') ?? had.find((t) => t.kind === 'github');
  const unshown = draft.watch ? [] : had.filter((t) => t !== shown && t.kind !== 'watch');
  const input = unshown.length ? { ...drafted, triggers: [...drafted.triggers, ...unshown] } : drafted;
  if (input.reach !== 'needs_me' || !samePick(draft.reader, saved)) return input;
  const { reader: _reader, agent: _agent, model: _model, effort: _effort, start_in: _startIn, folder: _folder, ...kept } = input;
  return kept;
}
