/**
 * The reply box's recipient control from plain data (`ReplyBoxRecipients`): the list in, who gets the reply out
 * (`onChange(to)`). A row picked alone sends to it and closes the list; a tick adds or removes a row, up to
 * `maxRecipients`; with 1 there are no ticks and the list picks one. The control is ReplyRecipientControl.tsx: a
 * phone's is the host's part in the box's row, a computer's the chip leading the words. With `many` (and more than one
 * to pick), a tap on a row ticks it in or out by the host's rules and the list stays open (`RecipientPicks`).
 *
 * One row, chosen, and nothing else to pick (no "Tag another agent", no Remove, no Rename…): the chip is only words, with no
 * chevron and no list. A row that starts an agent is never such a one: picked again, it is taken off. The Inbox never
 * passes such a list (its threads with one agent have no control).
 */
import type { RecipientRow, ReplyBoxRecipients, SessionLabels } from '../types';
import { RECIPIENTS_MAX, toggleRecipient } from './recipientRules';
import { ReplyRecipientControl, type RecipientParts } from './ReplyRecipientControl';
import { renameOffers } from './useRowRename';
import type { RecipientWords } from './words';

const NO_LABELS: SessionLabels = {};
const NO_FOLDER = () => '';

/** Nothing to pick but what is chosen: one row, it is the one chosen, and the list would offer nothing more. */
function onlyRecipient({ rows, chosen, onTagAnother, onRemove, rename }: Pick<ReplyBoxRecipients, 'rows' | 'chosen' | 'onTagAnother' | 'onRemove' | 'rename'>): RecipientRow | null {
  const row = rows.length === 1 ? rows[0]! : null;
  if (!row || chosen.length !== 1 || chosen[0]!.session !== row.session) return null;
  if (row.start || onTagAnother || (onRemove && row.removable) || renameOffers(rename, row)) return null;
  return row;
}

export function ReplyBoxRecipientControl({ phone, recipients, parts, words }: { phone: boolean; recipients: ReplyBoxRecipients; parts?: RecipientParts; words?: Partial<RecipientWords> }) {
  const { rows, chosen, open, onOpen, onChange, maxRecipients, toggle, onTagAnother, onRemove, rename, labels = NO_LABELS, folderOf = NO_FOLDER, section = null, handOff } = recipients;
  const max = maxRecipients ?? RECIPIENTS_MAX;
  const alone = (id: string) => rows.find((row) => row.session === id)?.alone !== false;
  return (
    <ReplyRecipientControl
      phone={phone}
      parts={parts}
      plain={onlyRecipient(recipients) !== null}
      words={words}
      rows={rows}
      chosen={chosen}
      open={open}
      onOpen={onOpen}
      onOnly={(row) => {
        onChange([row.session]);
        onOpen(false);
      }}
      onToggle={max <= 1 ? undefined : (row) => onChange(toggle ? toggle(row) : toggleRecipient(chosen.map((one) => one.session), row.session, max, alone))}
      onTagAnother={onTagAnother}
      onRemove={onRemove}
      rename={rename}
      section={section}
      labels={labels}
      folderOf={folderOf}
      max={max}
      many={max > 1 ? recipients.many : undefined}
      handOff={handOff}
    />
  );
}
