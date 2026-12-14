/**
 * Each change an agent made to the person's rules with `add_rule` (core `InboxRuleAdded`), under the message it shows
 * on, one row each with Undo: "Added to your rules" and the rule's line (a replacement shows the line it replaced,
 * struck through, when opened), or "Removed from your rules" and the line taken out. The look of a question card's
 * "Don't ask again" (DontAsk.tsx, dontAsk.css). Undo puts the rules back as they were, on the machine that owns the
 * message.
 */
import { useState } from 'react';
import type { InboxMessageWire, InboxRuleAdded } from '@plannotator/core/inbox-types';
import { post } from '../api';
import { messageUrl } from '../inboxUrl';

function RuleRow({ messageId, row, live }: { messageId: string; row: InboxRuleAdded; live: boolean }) {
  const [undone, setUndone] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  if (undone) return null;
  const removed = row.text === '';
  // Its change no longer stands (the line replaced or taken out since, or the removed line back): no Undo, and a line
  // no longer in the rules is struck through.
  const gone = row.gone === true;
  const undo = async () => {
    setBusy(true);
    setError(null);
    try {
      await post(messageUrl(messageId, '/rule-added'), { undo: true, id: row.id });
      setUndone(true);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Not saved.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mt-1.5" data-rule-added="">
      <span className="ib-da-added">
        {removed ? 'Removed from your rules' : 'Added to your rules'}
        {live && !gone && (
          <>
            {' ·'}
            <button type="button" className="ib-da-b ib-da-undo" disabled={busy} onClick={() => void undo()}>
              Undo
            </button>
          </>
        )}
      </span>
      <button type="button" className="ib-da-rule" aria-expanded={open} data-open={open || undefined} data-gone={(gone && !removed) || undefined} onClick={() => setOpen(!open)}>
        {removed ? row.was : row.text}
        {open && !removed && row.was !== null && <del className="ib-da-was">{row.was}</del>}
      </button>
      {error && (
        <p className="ib-da-err" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

export function RuleAdded({ message, live }: { message: InboxMessageWire; live: boolean }) {
  const rows = (message.rule_added ?? []).filter((row) => !row.undone_at);
  if (rows.length === 0) return null;
  return (
    <>
      {rows.map((row) => (
        <RuleRow key={row.id} messageId={message.id} row={row} live={live} />
      ))}
    </>
  );
}
