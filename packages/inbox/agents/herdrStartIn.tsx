/**
 * Settings → Agents' "Start new agents in": the Herdr choice (beside Rex, T3 Code and Orca, as Orca was added). Herdr
 * is offered while it is on this computer (`herdr_here`) or while it is the choice; its sentence is Rex's with Herdr's
 * name (a Herdr space in place of a Rex session), and its states to act on are Orca's kinds: not open, not on this
 * computer, too old.
 */
import type { ReactNode } from 'react';
import { INBOX_HERDR_MISSING_SETTINGS, INBOX_HERDR_NOT_HERE_SETTINGS, INBOX_HERDR_TOO_OLD } from '@plannotator/core/inbox-launch-choice';
import type { InboxLaunchSettings } from '../api';

const ALL = ['claude-code', 'pi', 'codex', 'opencode'];
const listWords = (names: readonly string[]) => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

export function herdrStartIn(settings: InboxLaunchSettings | null | undefined, label: (id: string) => string) {
  const inHerdr = settings?.start_in === 'herdr';
  const ids = settings?.herdr_agents ?? [];
  const names = ids.map(label);
  const others = ALL.filter((id) => !ids.includes(id)).map(label);
  const offersHerdr = names.length > 0 && (!!settings?.herdr_here || inHerdr);
  const herdrSentence: ReactNode = (
    <span className="block" data-launch-start-in-herdr="">
      In Herdr, each new agent runs in its own tab of a Herdr space for its project, and keeps running there after the Inbox closes. {listWords(names)} can start in Herdr
      {others.length > 0 ? `; ${listWords(others)} always ${others.length === 1 ? 'starts' : 'start'} in the background.` : '.'}
    </span>
  );
  const herdrStates: { text: ReactNode; data: Record<`data-${string}`, string> }[] = !inHerdr
    ? []
    : settings?.herdr_here === false
      ? [{ text: INBOX_HERDR_MISSING_SETTINGS, data: { 'data-launch-herdr-missing': '' } }]
      : [
          ...(settings?.herdr_open === false ? [{ text: INBOX_HERDR_NOT_HERE_SETTINGS, data: { 'data-launch-herdr-away': '' } }] : []),
          ...(settings?.herdr_old ? [{ text: INBOX_HERDR_TOO_OLD, data: { 'data-launch-herdr-old': '' } }] : []),
        ];
  return { inHerdr, offersHerdr, herdrSentence, herdrStates };
}
